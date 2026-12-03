import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { keyMatches } from "@/app/lib/creem";
import { getSecrets, type LandingSecrets } from "@/app/lib/landing-store";

export const FOUNDER_COOKIE = "founder_key";

export function appOrigin(req: NextRequest): string {
  return process.env.APP_URL?.replace(/\/$/, "") ?? req.nextUrl.origin;
}

/** The store's secrets, only if this browser opened the founder link. */
export async function founderSecrets(id: string): Promise<LandingSecrets | null> {
  const key = (await cookies()).get(FOUNDER_COOKIE)?.value;
  const secrets = await getSecrets(id);
  return key && secrets && keyMatches(key, secrets.founderKeyHash) ? secrets : null;
}
