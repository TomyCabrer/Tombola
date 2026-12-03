import type { NextRequest } from "next/server";

export const LOGIN_COOKIE = "lovable_login";

/** Connecting Lovable is for the person at this computer, not for visitors. */
export function isLocal(req: NextRequest): boolean {
  return /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(req.headers.get("host") ?? "");
}

export function lovableCallbackUrl(req: NextRequest): string {
  return process.env.LOVABLE_CALLBACK_URL ?? new URL("/lovable/callback", req.nextUrl.origin).toString();
}
