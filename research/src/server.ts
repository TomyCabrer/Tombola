import Anthropic from "@anthropic-ai/sdk";
import { createServer, type Server } from "node:http";
import { Readable } from "node:stream";
import { ZodError } from "zod";
import { RunCache, eventsFromResult, runKey, type SavedRun } from "./cache";
import type { DecideRequest, ResearchError, ResearchMessage, ResearchRequest } from "./client";
import { loadConfig } from "./config";
import { EmptyIdeaError, MarketReportSchema, NotConfirmedError } from "./contracts";
import { decide, toBuildDecision } from "./decision";
import { comparableReport, prepareProfile, runBlockB, type BlockBOptions, type BlockBResult } from "./index";
import { sendToBlockC } from "./handoff";
import { IntakePlanError, readKeenableInput } from "./intake";
import { LlmOutputError, LlmRefusalError } from "./llm";
import { ProgressTracker } from "./progress";
import type { ResearchEvent } from "./session";
import { AssessmentSchema } from "./verdict";

/**
 * Block B over HTTP, for the interface and the other blocks.
 *
 *   POST /research   confirmed profile in; progress as it happens, then the result
 *   POST /decide     the rules again on a saved fact sheet, after the founder changed a number
 *   GET  /health     what the server is set up with
 *
 * `createHandler` is a plain Request -> Response function, so it also runs
 * inside any framework that speaks the web standard. `listen` puts it on a
 * Node server. Message shapes are in `client.ts`.
 */

export interface HandlerOptions {
  /** The run itself. Tests pass a stand-in. */
  run?: (profile: unknown, options: BlockBOptions) => Promise<BlockBResult>;
  /** Saved runs to answer from and add to. null: research every time. */
  cache?: RunCache | null;
  /**
   * Browser origins allowed to call. A request without an Origin header (another server, curl) is always
   * let through: this guards against a web page the user happens to have open spending the API key.
   */
  allowedOrigins?: string[];
  /** When set, every call but /health must send `Authorization: Bearer <token>`. */
  token?: string;
  /** How long the replay of a saved run takes, unless the request says. */
  replayMs?: number;
  /** New runs allowed at the same time. Each one costs about a dollar. */
  maxConcurrentRuns?: number;
  maxBodyBytes?: number;
  /**
   * Block C's endpoint. When set, a run that ends on "build" is handed to it before the result is sent,
   * and the result says where the landing page is. Unset: the caller hands the result on itself.
   */
  blockCUrl?: string;
  /** For the hand-off. Tests pass a stand-in. */
  fetch?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}

export const DEFAULT_ALLOWED_ORIGINS = ["http://localhost:3000", "http://127.0.0.1:3000"];

/** One run and everyone listening to it. A request for an idea already being researched joins the run instead of starting another. */
class Flight {
  private readonly messages: ResearchMessage[] = [];
  private readonly listeners = new Set<(message: ResearchMessage) => void>();

  publish(message: ResearchMessage): void {
    this.messages.push(message);
    for (const listener of [...this.listeners]) listener(message);
    if (message.type !== "event") this.listeners.clear();
  }

  /** Calls `listener` with everything so far, then with what follows. Returns how to stop. */
  subscribe(listener: (message: ResearchMessage) => void): () => void {
    for (const message of [...this.messages]) listener(message);
    if (this.messages.at(-1)?.type === "event" || this.messages.length === 0) this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Resolves with the result or the error the run ends on. */
  ended(): Promise<Exclude<ResearchMessage, { type: "event" }>> {
    return new Promise((resolve) => {
      this.subscribe((message) => {
        if (message.type !== "event") resolve(message);
      });
    });
  }
}

function describe(error: unknown): { status: number; error: ResearchError } {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof NotConfirmedError) return { status: 409, error: { code: "not_confirmed", message } };
  if (error instanceof EmptyIdeaError) return { status: 422, error: { code: "empty_idea", message } };
  if (error instanceof IntakePlanError) return { status: 422, error: { code: "invalid_research_input", message } };
  if (error instanceof ZodError) {
    const issues = error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; ");
    return { status: 422, error: { code: "invalid_profile", message: `The request does not match the contract: ${issues}` } };
  }
  if (error instanceof Anthropic.AuthenticationError || /authentication method|api[_ ]?key/i.test(message)) {
    return { status: 502, error: { code: "llm_credentials", message: "Anthropic rejected the credentials. Set ANTHROPIC_API_KEY where block B's server runs." } };
  }
  if (error instanceof Anthropic.RateLimitError) {
    return { status: 503, error: { code: "llm_rate_limit", message: "Anthropic rate limit reached after retries. Wait and run again." } };
  }
  if (error instanceof Anthropic.APIError) {
    return { status: 502, error: { code: "llm", message: `Anthropic API error ${error.status ?? ""}: ${message}`.replace("  ", " ") } };
  }
  if (error instanceof LlmRefusalError || error instanceof LlmOutputError) return { status: 502, error: { code: "llm", message } };
  return { status: 500, error: { code: "internal", message } };
}

export function createHandler(options: HandlerOptions = {}): (request: Request) => Promise<Response> {
  const run = options.run ?? runBlockB;
  const cache = options.cache ?? null;
  const allowed = options.allowedOrigins ?? DEFAULT_ALLOWED_ORIGINS;
  const replayMs = options.replayMs ?? 4000;
  const maxRuns = options.maxConcurrentRuns ?? 2;
  const maxBody = options.maxBodyBytes ?? 8_000_000;
  const env = options.env ?? process.env;
  const inFlight = new Map<string, Flight>();

  /** Ends a run on its result. A "build" verdict is handed to block C first, when that is set up. */
  const conclude = async (flight: Flight, tracker: ProgressTracker, result: BlockBResult, saved?: SavedRun): Promise<void> => {
    const emit = (event: ResearchEvent) => flight.publish({ type: "event", event, progress: tracker.apply(event) });
    tracker.finish(result.decision, result.trace.keenable);
    let handoff: Extract<ResearchMessage, { type: "result" }>["handoff"];
    if (options.blockCUrl && result.decision.decision === "build") {
      emit({ type: "handoff", state: "started" });
      try {
        const landing = await sendToBlockC(result, { url: options.blockCUrl, ...(options.fetch ? { fetch: options.fetch } : {}) });
        if (landing) {
          handoff = landing;
          emit({ type: "handoff", state: "done", detail: landing.landing_url });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        handoff = { error: message };
        emit({ type: "handoff", state: "failed", detail: message });
      }
    }
    flight.publish({
      type: "result",
      result,
      progress: tracker.view(),
      cached: saved !== undefined,
      ...(saved ? { cached_from: saved.from } : {}),
      ...(handoff ? { handoff } : {}),
    });
  };

  const live = (key: string, profile: unknown, runOptions: BlockBOptions): Flight => {
    const flight = new Flight();
    const tracker = new ProgressTracker();
    inFlight.set(key, flight);
    run(profile, { ...runOptions, onEvent: (event) => flight.publish({ type: "event", event, progress: tracker.apply(event) }) })
      .then((result) => {
        cache?.put(key, result);
        return conclude(flight, tracker, result);
      })
      .catch((error: unknown) => {
        const { error: described } = describe(error);
        flight.publish({ type: "error", error: described, progress: tracker.fail(described.message) });
      })
      .finally(() => inFlight.delete(key));
    return flight;
  };

  const replay = (saved: SavedRun, overMs: number): Flight => {
    const flight = new Flight();
    const tracker = new ProgressTracker();
    const events = eventsFromResult(saved.result);
    const finish = () => void conclude(flight, tracker, saved.result, saved);
    if (overMs <= 0) {
      for (const event of events) flight.publish({ type: "event", event, progress: tracker.apply(event) });
      finish();
      return flight;
    }
    const gap = overMs / (events.length + 1);
    let at = 0;
    const tick = () => {
      const event = events[at++];
      if (!event) return finish();
      flight.publish({ type: "event", event, progress: tracker.apply(event) });
      setTimeout(tick, gap);
    };
    setTimeout(tick, gap);
    return flight;
  };

  const research = async (request: Request, respond: (status: number, body: unknown) => Response, headers: Record<string, string>): Promise<Response> => {
    const body = (await readJson(request, maxBody)) as ResearchRequest;
    if (typeof body !== "object" || body === null || body.profile === undefined) {
      return respond(400, { error: { code: "invalid_request", message: "Send a JSON object with a `profile`." } });
    }
    const runOptions: BlockBOptions = {};
    if (body.previous?.report) {
      runOptions.previous = {
        report: MarketReportSchema.parse(body.previous.report),
        ...(typeof body.previous.decision?.round === "number" ? { decision: { round: body.previous.decision.round } } : {}),
      };
    }
    if (typeof body.round === "number") runOptions.round = body.round;
    if (body.research_input !== undefined) runOptions.researchInput = body.research_input;

    // Checked before anything is spent: a profile that cannot be run is answered at once.
    const profile = prepareProfile(body.profile, runOptions);
    const intake = body.research_input === undefined ? undefined : readKeenableInput(body.research_input);
    const key = runKey(profile, intake?.plan_id ?? null, runOptions.previous ? comparableReport(runOptions.previous.report) : undefined);
    const wantsStream = body.stream !== false && new URL(request.url).searchParams.get("stream") !== "0";

    const saved = body.fresh === true ? undefined : cache?.get(key);
    // An idea already being researched is joined, not researched a second time.
    let flight = inFlight.get(key);
    if (!flight) {
      if (saved) {
        // A caller that waits for one answer has no use for a paced replay.
        flight = replay(saved, !wantsStream ? 0 : typeof body.replay_ms === "number" ? Math.max(0, Math.min(body.replay_ms, 120_000)) : replayMs);
      } else if (inFlight.size >= maxRuns) {
        return respond(429, { error: { code: "busy", message: `${inFlight.size} runs are in progress, which is the most this server takes at once. Try again in a few minutes.` } });
      } else {
        flight = live(key, body.profile, runOptions);
      }
    }

    if (!wantsStream) {
      const last = await flight.ended();
      if (last.type === "error") return respond(describeStatus(last.error.code), { error: last.error });
      const { type: _, progress: __, ...outcome } = last;
      return respond(200, outcome);
    }
    return new Response(streamOf(flight), {
      status: 200,
      headers: { ...headers, "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" },
    });
  };

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const origin = request.headers.get("origin");
    const originAllowed = origin !== null && (allowed.includes("*") || allowed.includes(origin));
    const headers: Record<string, string> = originAllowed
      ? {
          "access-control-allow-origin": origin,
          "access-control-allow-methods": "GET, POST, OPTIONS",
          "access-control-allow-headers": "content-type, authorization, accept",
          vary: "origin",
        }
      : {};
    const respond = (status: number, body: unknown): Response =>
      new Response(JSON.stringify(body), { status, headers: { ...headers, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

    if (origin !== null && !originAllowed) {
      return respond(403, { error: { code: "origin_not_allowed", message: `Calls from ${origin} are not allowed. Add it to RESEARCH_ALLOWED_ORIGINS where block B's server runs.` } });
    }
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });

    const path = url.pathname.replace(/\/+$/, "") || "/";
    try {
      if (request.method === "GET" && (path === "/health" || path === "/")) {
        return respond(200, {
          ok: true,
          service: "founder-copilot block B",
          model: loadConfig(undefined, env).model,
          anthropic_key: Boolean(env.ANTHROPIC_API_KEY),
          keenable_key: Boolean(env.KEENABLE_API_KEY),
          saved_runs: cache?.size ?? 0,
          running: inFlight.size,
          hands_build_verdicts_to: options.blockCUrl ?? null,
        });
      }
      if (options.token && request.headers.get("authorization") !== `Bearer ${options.token}`) {
        return respond(401, { error: { code: "unauthorized", message: "Send the server's token as `Authorization: Bearer <token>`." } });
      }
      if (request.method === "POST" && path === "/research") return await research(request, respond, headers);
      if (request.method === "POST" && path === "/decide") {
        const body = (await readJson(request, maxBody)) as DecideRequest;
        const profile = prepareProfile(body?.profile, typeof body?.round === "number" ? { round: body.round } : {});
        const report = MarketReportSchema.parse(body.report);
        const assessment = AssessmentSchema.parse(body.assessment);
        return respond(200, { decision: toBuildDecision(decide(profile, report, assessment, loadConfig(undefined, env))) });
      }
      return respond(404, { error: { code: "not_found", message: "Block B answers POST /research, POST /decide and GET /health." } });
    } catch (error) {
      if (error instanceof BadRequest) return respond(error.status, { error: { code: "invalid_request", message: error.message } });
      const { status, error: described } = describe(error);
      return respond(status, { error: described });
    }
  };
}

/** The HTTP status of an error a run ended on. */
function describeStatus(code: string): number {
  return code === "llm_rate_limit" ? 503 : code.startsWith("llm") ? 502 : 500;
}

class BadRequest extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

async function readJson(request: Request, maxBytes: number): Promise<unknown> {
  if (Number(request.headers.get("content-length") ?? 0) > maxBytes) throw new BadRequest("The request body is too large.", 413);
  const text = await request.text();
  if (text.length > maxBytes) throw new BadRequest("The request body is too large.", 413);
  try {
    return JSON.parse(text);
  } catch {
    throw new BadRequest("The request body is not valid JSON.");
  }
}

/** One JSON message per line. The stream closes after the result or the error. A reader that leaves does not stop the run. */
function streamOf(flight: Flight): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let stop = () => {};
  return new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      stop = flight.subscribe((message) => {
        if (closed) return;
        controller.enqueue(encoder.encode(`${JSON.stringify(message)}\n`));
        if (message.type !== "event") {
          closed = true;
          controller.close();
        }
      });
      if (closed) stop();
    },
    cancel() {
      stop();
    },
  });
}

/** Serves `handler` on a Node HTTP server. */
export function listen(handler: (request: Request) => Promise<Response>, at: { port: number; host: string }): Server {
  const server = createServer((req, res) => {
    void (async () => {
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers)) {
        if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
      }
      const hasBody = req.method !== "GET" && req.method !== "HEAD";
      const request = new Request(`http://${req.headers.host ?? "localhost"}${req.url ?? "/"}`, {
        method: req.method ?? "GET",
        headers,
        ...(hasBody ? { body: Readable.toWeb(req) as ReadableStream<Uint8Array>, duplex: "half" } : {}),
      } as RequestInit);
      const response = await handler(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (!response.body) return void res.end();
      const body = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]);
      res.on("close", () => body.destroy());
      body.pipe(res);
    })().catch((error: unknown) => {
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { code: "internal", message: error instanceof Error ? error.message : String(error) } }));
    });
  });
  return server.listen(at.port, at.host);
}
