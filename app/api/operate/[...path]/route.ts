import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";

function operateBaseUrl(): string {
  return (process.env.OPERATE_URL ?? "http://127.0.0.1:8788").replace(/\/$/, "");
}

/**
 * Same-origin local-development proxy for the standalone Operate backend.
 *
 * The backend is deliberately a separate process. This route only forwards the
 * small headers/body surface it needs, and can inject OPERATE_SERVER_TOKEN as a bearer token on
 * the server side without exposing that token to browser code. Production does
 * not expose Operate by default because its endpoints can change prices and
 * spend LLM/search budget; set TOMBOLA_OPERATE_PROXY=on only for a trusted demo.
 */
function proxyEnabled(): boolean {
  const setting = process.env.TOMBOLA_OPERATE_PROXY;
  if (setting === "on") return true;
  if (setting === "off") return false;
  return process.env.NODE_ENV !== "production";
}

async function proxy(req: NextRequest, path: string[]): Promise<Response> {
  if (!proxyEnabled()) return new Response("Not found", { status: 404 });
  if (path.some((part) => !part || part === "." || part === "..")) {
    return NextResponse.json({ error: { code: "bad_path", message: "Invalid Operate path" } }, { status: 400 });
  }

  const target = `${operateBaseUrl()}/${path.map(encodeURIComponent).join("/")}${req.nextUrl.search}`;
  const headers = new Headers();
  const accept = req.headers.get("accept");
  const contentType = req.headers.get("content-type");
  headers.set("accept", accept ?? "application/json");
  if (contentType) headers.set("content-type", contentType);
  if (process.env.OPERATE_SERVER_TOKEN) headers.set("authorization", `Bearer ${process.env.OPERATE_SERVER_TOKEN}`);

  try {
    const upstream = await fetch(target, {
      method: req.method,
      headers,
      ...(req.method === "GET" || req.method === "HEAD" ? {} : { body: await req.arrayBuffer() }),
      redirect: "manual",
      signal: AbortSignal.timeout(30_000),
    });
    const responseHeaders = new Headers();
    const type = upstream.headers.get("content-type");
    if (type) responseHeaders.set("content-type", type);
    responseHeaders.set("cache-control", "no-store");
    return new NextResponse(upstream.body, { status: upstream.status, headers: responseHeaders });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json(
      { error: { code: "operate_unavailable", message: `Operate backend is unavailable: ${message}` } },
      { status: 503 },
    );
  }
}

async function route(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }): Promise<Response> {
  return proxy(req, (await params).path);
}

export const GET = route;
export const POST = route;
export const PATCH = route;
export const PUT = route;
export const DELETE = route;
