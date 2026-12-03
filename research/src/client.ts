import type { BuildDecision, MarketReport } from "./contracts";
import type { BlockCHandoff } from "./handoff";
import type { BlockBResult } from "./index";
import type { ProgressView } from "./progress";
import type { ResearchEvent } from "./session";
import type { Assessment } from "./verdict";

/**
 * What goes over HTTP between an interface and block B's server (`server.ts`),
 * and a small client for it. Nothing here needs Node, so a browser bundle or a
 * Next.js route can import this file; every other import is a type.
 */

/** Body of `POST /research`. */
export interface ResearchRequest {
  /** The confirmed profile: the flat shape of README §5 or block A's `idea-profile/v1`. */
  profile: unknown;
  /** Block A's `keenable-input/v1` bundle for this profile, when its planner made one. */
  research_input?: unknown;
  /** The earlier round's result, for round 2 and 3. `report` is enough; with `decision` the round is counted for you. */
  previous?: { report: MarketReport; decision?: { round: number } };
  /** The founder round, for a profile that does not state one and a request without `previous.decision`. */
  round?: number;
  /** true: research again even when this exact idea has a saved run. */
  fresh?: boolean;
  /** false: answer with one JSON object when the run is over instead of streaming progress. */
  stream?: boolean;
  /** How long the replay of a saved run takes, in milliseconds. */
  replay_ms?: number;
}

/** One line of the `application/x-ndjson` answer of `POST /research`. The last line is a result or an error. */
export type ResearchMessage =
  | { type: "event"; event: ResearchEvent; progress: ProgressView }
  | {
      type: "result";
      result: BlockBResult;
      progress: ProgressView;
      /** true when this is a saved run played back, not a new one. */
      cached: boolean;
      cached_from?: string;
      /**
       * Set when the server hands "build" verdicts to block C: where the landing page is, or why it could not be made.
       * Absent for every other verdict and when no hand-off is set up.
       */
      handoff?: BlockCHandoff | { error: string };
    }
  | { type: "error"; error: ResearchError; progress?: ProgressView };

export interface ResearchError {
  /**
   * not_confirmed, empty_idea, invalid_profile, invalid_research_input, invalid_request: the request cannot be run as it is.
   * busy: too many runs at once. llm_credentials, llm_rate_limit, llm, internal: the run failed.
   */
  code: string;
  message: string;
}

/** Body of `POST /decide`: the rules run again on a saved fact sheet. No research and no model call. */
export interface DecideRequest {
  /** The profile with the founder's change, such as a new price or revenue goal. */
  profile: unknown;
  report: MarketReport;
  /** `trace.assessment` of the saved result. */
  assessment: Assessment;
  round?: number;
}

/** What a finished run resolves with: the last message of the stream without its progress. */
export type ResearchOutcome = Omit<Extract<ResearchMessage, { type: "result" }>, "type" | "progress">;

export class ResearchRequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "ResearchRequestError";
  }
}

async function failure(response: Response): Promise<ResearchRequestError> {
  try {
    const body = (await response.json()) as { error?: ResearchError };
    if (body.error) return new ResearchRequestError(body.error.code, body.error.message, response.status);
  } catch {
    // Not JSON: fall through to the status line.
  }
  return new ResearchRequestError("http", `Block B answered ${response.status} ${response.statusText}`.trim(), response.status);
}

/**
 * Runs block B through its server and resolves with the result.
 * `onProgress` is called as the run moves on, with a view a chat UI can show as it is.
 *
 * @param url The server's `/research` endpoint, or a route of your own that forwards to it.
 */
export async function requestResearch(
  url: string,
  request: ResearchRequest,
  onProgress?: (progress: ProgressView, event?: ResearchEvent) => void,
  init: { signal?: AbortSignal; headers?: Record<string, string> } = {},
): Promise<ResearchOutcome> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/x-ndjson", ...init.headers },
    body: JSON.stringify({ ...request, stream: true }),
    ...(init.signal ? { signal: init.signal } : {}),
  });
  if (!response.ok || !response.body) throw await failure(response);

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  const handle = (line: string): ResearchOutcome | undefined => {
    if (!line.trim()) return undefined;
    const message = JSON.parse(line) as ResearchMessage;
    if (message.type === "event") {
      onProgress?.(message.progress, message.event);
      return undefined;
    }
    if (message.type === "error") throw new ResearchRequestError(message.error.code, message.error.message);
    onProgress?.(message.progress);
    const { type: _, progress: __, ...outcome } = message;
    return outcome;
  };

  for (;;) {
    const { done, value } = await reader.read();
    buffered += decoder.decode(value, { stream: !done });
    const lines = buffered.split("\n");
    buffered = done ? "" : (lines.pop() ?? "");
    for (const line of lines) {
      const finished = handle(line);
      if (finished) return finished;
    }
    if (done) break;
  }
  throw new ResearchRequestError("incomplete", "The connection to block B closed before the run finished.");
}

/** Runs the decision rules again through the server, after the founder changed a number. */
export async function requestDecision(url: string, request: DecideRequest, init: { headers?: Record<string, string> } = {}): Promise<BuildDecision> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...init.headers },
    body: JSON.stringify(request),
  });
  if (!response.ok) throw await failure(response);
  return ((await response.json()) as { decision: BuildDecision }).decision;
}

export { DEFAULT_BLOCK_C_URL, HandoffError, sendToBlockC, toBlockCPayload, type BlockCHandoff, type BlockCPayload } from "./handoff";
