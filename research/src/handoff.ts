import type { BuildDecision, IdeaProfile, MarketReport } from "./contracts";

/**
 * The hand-off to block C. When the verdict is "build", block C takes
 * `{ profile, report, decision }` on `POST /api/generate-landing`, writes the
 * landing page and pricing, creates the Creem sandbox store and answers with
 * the id of the page, served at `/l/<id>` (PROGRESS.md on block C's branch).
 */

export const DEFAULT_BLOCK_C_URL = "http://localhost:3000/api/generate-landing";

/** What block C reads: `BlockBPayload` in its `app/types.ts`. */
export interface BlockCPayload {
  profile: IdeaProfile;
  report: MarketReport;
  decision: BuildDecision;
}

/** Block C's answer, as far as block B passes it on. The whole answer is kept in `response`. */
export interface BlockCHandoff {
  /** Id of the generated landing page. */
  id: string;
  /** Where the founder sees it. */
  landing_url: string;
  /** Where the founder claims the Creem sandbox store, when block C returned it. */
  claim_url: string | null;
  response: unknown;
}

export class HandoffError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HandoffError";
  }
}

export function toBlockCPayload(result: BlockCPayload): BlockCPayload {
  return { profile: result.profile, report: result.report, decision: result.decision };
}

/**
 * Sends a "build" result to block C and resolves with where the landing page is.
 * Resolves with null, sending nothing, for any other verdict: those go back to the founder.
 */
export async function sendToBlockC(
  result: BlockCPayload,
  options: { url?: string; fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<BlockCHandoff | null> {
  if (result.decision.decision !== "build") return null;
  const url = options.url ?? DEFAULT_BLOCK_C_URL;
  const send = options.fetch ?? fetch;

  let response: Response;
  try {
    response = await send(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(toBlockCPayload(result)),
      // Block C writes the page with a local model and creates the store before it answers.
      signal: AbortSignal.timeout(options.timeoutMs ?? 300_000),
    });
  } catch (error) {
    throw new HandoffError(`Block C could not be reached at ${url}: ${error instanceof Error ? error.message : String(error)}`);
  }

  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  const fields = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  if (!response.ok) {
    const reason = typeof fields.error === "string" ? fields.error : text.slice(0, 300) || response.statusText;
    throw new HandoffError(`Block C answered ${response.status}: ${reason}`);
  }
  if (typeof fields.id !== "string" || !fields.id) throw new HandoffError("Block C answered without the id of a landing page.");

  const creem = typeof fields.creem === "object" && fields.creem !== null ? (fields.creem as Record<string, unknown>) : {};
  return {
    id: fields.id,
    landing_url: new URL(`/l/${encodeURIComponent(fields.id)}`, url).href,
    claim_url: typeof creem.claim_url === "string" ? creem.claim_url : null,
    response: body,
  };
}
