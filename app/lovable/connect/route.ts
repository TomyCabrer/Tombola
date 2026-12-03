import { NextResponse, type NextRequest } from "next/server";
import { isLocal, lovableCallbackUrl, LOGIN_COOKIE } from "@/app/lib/local";
import { startLogin } from "@/app/lib/lovable-mcp";

/** Sends the person running this app to log in to Lovable. */
export async function GET(req: NextRequest) {
  if (!isLocal(req)) return new Response("Not found", { status: 404 });
  try {
    const { url, state } = await startLogin(lovableCallbackUrl(req));
    const res = NextResponse.redirect(url, { headers: { "Cache-Control": "no-store" } });
    // Ties the login to this browser, so nobody can slip in their own Lovable account.
    res.cookies.set(LOGIN_COOKIE, state, { httpOnly: true, sameSite: "lax", path: "/lovable", maxAge: 600 });
    return res;
  } catch (err) {
    console.error("Lovable login could not start:", err instanceof Error ? err.message : err);
    return new Response("Lovable login could not start. See the server log.", { status: 502 });
  }
}
