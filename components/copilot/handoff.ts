/**
 * The copilot's handoff to Block C: a completed research result becomes a
 * landing page, Creem test-mode checkout links and a founder dashboard.
 *
 * Shared by the in-thread proposal (BuildProposal, via CopilotApp) and the
 * /demo developer harness, so the Block B payload is shaped in one place.
 *
 * Nothing here runs on its own. Generating creates Creem resources and may
 * call Claude, so it only ever starts from the founder's explicit click.
 */

import type { BlockBPayload, GenerateLandingResponse, LandingMode } from "@/app/types";

/** Which step failed: the session is gone, the research isn't there, or generation failed. */
export type HandoffFailure = "session" | "research" | "generate";

export class HandoffError extends Error {
  constructor(
    message: string,
    readonly kind: HandoffFailure,
    readonly status?: number,
  ) {
    super(message);
    this.name = "HandoffError";
  }
}

const JSON_HEADERS = { "content-type": "application/json" };

async function readJson(res: Response): Promise<unknown> {
  return res.json().catch(() => null);
}

/** The completed research result of a copilot session (copilot-research-result/v1), as the server stores it. */
export async function fetchResearchResult(sessionId: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch("/api/copilot", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ action: "research-result", sessionId }),
    });
  } catch {
    throw new HandoffError("Couldn't reach the copilot. Check the app is still running, then try again.", "research");
  }
  const body = (await readJson(res)) as { error?: { message?: string } } | null;
  if (!res.ok) {
    const message = body?.error?.message ?? `HTTP ${res.status}`;
    if (/session was not found|expired/i.test(message)) {
      throw new HandoffError(
        "This session is no longer on the server, most likely because it restarted. Start a new idea to run the interview and research again.",
        "session",
        res.status,
      );
    }
    throw new HandoffError(`The research result isn't available (${message}).`, "research", res.status);
  }
  return body;
}

/** Pulls the Block B payload (profile, report, decision, trace) out of a research result. */
export function blockBPayloadOf(researchResult: unknown): BlockBPayload {
  const outer = researchResult as { result?: unknown } | null;
  const result = (outer?.result ?? outer) as Partial<BlockBPayload> | null;
  if (!result?.profile || !result.decision) {
    throw new HandoffError("The research result doesn't contain a profile and a build decision yet.", "research");
  }
  return { profile: result.profile, report: result.report, decision: result.decision, trace: result.trace };
}

/** Generates the landing page, the Creem test store and checkout, and the founder dashboard. Takes 1–3 minutes. */
export async function generateLanding(payload: BlockBPayload, mode: LandingMode = "new"): Promise<GenerateLandingResponse> {
  let res: Response;
  try {
    res = await fetch("/api/generate-landing", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ ...payload, mode }),
    });
  } catch {
    throw new HandoffError("Lost the connection while generating. Check the app is still running, then try again.", "generate");
  }
  const body = (await readJson(res)) as (Partial<GenerateLandingResponse> & { error?: string }) | null;
  if (!res.ok || typeof body?.founder_url !== "string") {
    throw new HandoffError(body?.error ?? `Generation failed (HTTP ${res.status}).`, "generate", res.status);
  }
  return body as GenerateLandingResponse;
}

/**
 * The founder dashboard link as a path on this app (its host is ignored), so
 * the redirect can never leave it. The link carries the founder key: pass it
 * straight to the redirect, never to the page or a log.
 */
export function founderPath(founderUrl: string): string {
  const url = new URL(founderUrl, window.location.origin);
  if (!url.pathname.startsWith("/founder/")) {
    throw new HandoffError("The founder dashboard link came back in an unexpected shape.", "generate");
  }
  return url.pathname + url.search;
}

/** Saves data as a pretty-printed JSON download. */
export function downloadJson(data: unknown, filename: string): void {
  const blob = new Blob([JSON.stringify(data, null, 2) + "\n"], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
