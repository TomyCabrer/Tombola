import type { NextRequest } from "next/server";
import { appOrigin, founderSecrets } from "@/app/lib/founder";
import { publishBuild, refreshBuild, startBuild } from "@/app/lib/lovable-build";

type Context = { params: Promise<{ id: string }> };

const NO_STORE = { headers: { "Cache-Control": "no-store" } };

export async function GET(_req: NextRequest, { params }: Context) {
  const { id } = await params;
  if (!(await founderSecrets(id))) return new Response("Not found", { status: 404 });
  return Response.json(await refreshBuild(id), NO_STORE);
}

export async function POST(req: NextRequest, { params }: Context) {
  const { id } = await params;
  if (req.headers.get("origin") !== appOrigin(req)) return new Response("Forbidden", { status: 403 });
  if (!(await founderSecrets(id))) return new Response("Not found", { status: 404 });
  const { action } = (await req.json().catch(() => ({}))) as { action?: string };
  try {
    if (action === "start") return Response.json(await startBuild(id), NO_STORE);
    if (action === "retry") return Response.json(await startBuild(id, true), NO_STORE);
    if (action === "publish") return Response.json(await publishBuild(id), NO_STORE);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    console.error("Lovable action failed:", error);
    return Response.json({ error }, { status: 502 });
  }
  return new Response("Unknown action", { status: 400 });
}
