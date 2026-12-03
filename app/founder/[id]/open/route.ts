import { NextResponse, type NextRequest } from "next/server";
import { keyMatches } from "@/app/lib/creem";
import { appOrigin, FOUNDER_COOKIE } from "@/app/lib/founder";
import { getSecrets } from "@/app/lib/landing-store";

/** Trades the founder link's key for a cookie and drops it from the address bar. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const key = req.nextUrl.searchParams.get("key");
  const secrets = await getSecrets(id);
  if (!key || !secrets || !keyMatches(key, secrets.founderKeyHash)) return new Response("Not found", { status: 404 });
  const origin = appOrigin(req);
  const res = NextResponse.redirect(`${origin}/founder/${id}`, {
    headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
  res.cookies.set(FOUNDER_COOKIE, key, {
    httpOnly: true,
    sameSite: "lax",
    secure: origin.startsWith("https://"),
    path: `/founder/${id}`,
    maxAge: 60 * 60 * 24 * 30,
  });
  return res;
}
