import type { NextRequest } from "next/server";
import { isLocal, lovableCallbackUrl, LOGIN_COOKIE } from "@/app/lib/local";
import { finishLogin } from "@/app/lib/lovable-mcp";

export async function GET(req: NextRequest) {
  if (!isLocal(req)) return new Response("Not found", { status: 404 });
  const code = req.nextUrl.searchParams.get("code");
  const state = req.nextUrl.searchParams.get("state");
  if (!code || !state || req.cookies.get(LOGIN_COOKIE)?.value !== state) {
    return new Response("Lovable login was refused or did not start here.", { status: 400 });
  }
  try {
    await finishLogin(code, state, lovableCallbackUrl(req));
    return new Response("Lovable is connected. You can close this tab.", { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("Lovable login failed:", err instanceof Error ? err.message : err);
    return new Response("Lovable login failed. See the server log.", { status: 502 });
  }
}
