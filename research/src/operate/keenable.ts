import { DEFAULT_BASE_URL, Keenable, KeenableAPIError, KeenableAuthError, KeenableInsufficientCreditsError, KeenableRateLimitError } from "keenable";
import type { SearchHit } from "../session";
import { PRICE_PAGE_MONITOR_SCHEMA, PRICE_PAGE_PROMPT, PRICE_PAGE_SCHEMA } from "./pricepage";

/**
 * Keenable for the Operate step: live typed reads of pricing pages, search,
 * and Time Machine (past copies of pages, over plain HTTP: the SDK has none).
 *
 * Nothing here throws on a refusal. A feature that is switched off for the
 * organisation, a missing key or a rate limit comes back as `{ ok: false }`
 * with a reason, so one missing feature never stops a check. This is kept
 * apart from block B's `ResearchSession`, which ends its run on a 403.
 */

export type Attempt<T> =
  | { ok: true; value: T }
  | { ok: false; reason: "no_key" | "gated" | "unsupported" | "auth" | "rate_limit" | "no_credits" | "error"; message: string };

export interface PageReading {
  url: string;
  ok: boolean;
  /** The plans as Keenable's typed read gave them; checked against `content` before anything is recorded. */
  plans: unknown;
  /** The page's own text. */
  content: string;
  error: string | null;
  /** The page is not there any more (404, 410, no such host). */
  gone: boolean;
}

export interface PastCopy {
  url: string;
  status: "ok" | "not_captured" | "no_content" | "failed";
  acquired_at: string | null;
  content: string;
}

/** One run of a Keenable page monitor, as the scout needs it. */
export interface MonitorRunView {
  run_id: string;
  status: string;
  ended_at: string | null;
  /** The first reading of the page: nothing to compare with yet. */
  baseline: boolean;
  /** The page's text changed since the run before. */
  changed: boolean;
  /** Keenable's sentence on what changed, and the new entries or figures it picked out. */
  summary: string | null;
  items: string[];
}

/** A page a Keenable search monitor found. */
export interface MonitorHit {
  id: string;
  url: string;
  title: string;
  summary: string | null;
  /** 1 to 5 for the monitor's topic. */
  importance: number | null;
  published_at: string | null;
}

export interface MonitorOptions {
  /** The same key twice within a day returns the monitor the first call made. */
  key: string;
  name: string;
  everyMinutes: number;
  metadata: Record<string, string>;
}

/** Keenable Monitors: standing jobs on the Keenable account that keep watching between our own checks. */
export interface MonitorsLike {
  ensurePage(url: string, options: MonitorOptions): Promise<Attempt<{ id: string }>>;
  ensureSearch(query: string, options: MonitorOptions): Promise<Attempt<{ id: string }>>;
  /** The monitor's latest runs, newest first. */
  runs(monitorId: string, limit?: number): Promise<Attempt<MonitorRunView[]>>;
  /** What a search monitor found, newest first. */
  results(monitorId: string, minImportance?: number): Promise<Attempt<MonitorHit[]>>;
  /** Pauses, resumes or deletes monitors. Returns how many it reached. */
  set(ids: string[], action: "pause" | "resume" | "delete"): Promise<Attempt<number>>;
}

/** The part of Keenable the Operate step uses. Demo mode and the tests pass a stand-in. */
export interface WatchLike {
  /** Absent when the stand-in has none. */
  monitors?: MonitorsLike;
  /** Called once when a check of the competitors starts. Only stand-ins use it. */
  beginCheck?(): void;
  /** Reads pricing pages live and returns each one's plans as typed JSON, next to the page's text. */
  readPrices(urls: string[]): Promise<PageReading[]>;
  search(query: string, options?: { site?: string; publishedAfter?: string; maxResults?: number }): Promise<Attempt<SearchHit[]>>;
  /** When Time Machine holds a copy of the page, newest first. */
  versions(url: string, from: Date, to: Date): Promise<Attempt<string[]>>;
  /** The page as it was at `asOf`. */
  pageAt(url: string, asOf: string): Promise<Attempt<PastCopy>>;
  /** A search of the web as it stood at `asOf`. */
  searchAt(query: string, asOf: string, options?: { maxResults?: number }): Promise<Attempt<SearchHit[]>>;
}

/** Minutes as the interval a monitor's schedule takes: "10m" to "90d". */
export function interval(minutes: number): string {
  const whole = Math.max(10, Math.min(Math.round(minutes), 90 * 1440));
  if (whole % 1440 === 0) return `${whole / 1440}d`;
  if (whole % 60 === 0) return `${whole / 60}h`;
  return `${whole}m`;
}

const GONE = /\b(404|410)\b|not[ _]found|no such host|dns|enotfound|gone/i;

export function failureOf(error: unknown): Extract<Attempt<never>, { ok: false }> {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof KeenableInsufficientCreditsError) return { ok: false, reason: "no_credits", message };
  if (error instanceof KeenableRateLimitError) return { ok: false, reason: "rate_limit", message };
  if (error instanceof KeenableAuthError) return { ok: false, reason: error.code === "missing_api_key" ? "no_key" : "auth", message };
  if (error instanceof KeenableAPIError && /not_supported|not_enabled/.test(error.code ?? "")) return { ok: false, reason: "unsupported", message };
  return { ok: false, reason: "error", message };
}

export class KeenableWatch implements WatchLike {
  private readonly client: Keenable;
  private readonly apiKey: string | undefined;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: { env?: NodeJS.ProcessEnv; fetch?: typeof fetch; client?: Keenable } = {}) {
    const env = options.env ?? process.env;
    this.apiKey = env.KEENABLE_API_KEY || undefined;
    this.baseUrl = (env.KEENABLE_API_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.fetchImpl = options.fetch ?? fetch;
    this.client = options.client ?? new Keenable(env.KEENABLE_APP_TITLE ? { clientSource: env.KEENABLE_APP_TITLE } : {});
  }

  async readPrices(urls: string[]): Promise<PageReading[]> {
    const readings: PageReading[] = [];
    // The keyless endpoint takes 10 URLs a call.
    for (let at = 0; at < urls.length; at += 10) {
      const batch = urls.slice(at, at + 10);
      try {
        const response = await this.client.fetch(batch, { schema: PRICE_PAGE_SCHEMA, prompt: PRICE_PAGE_PROMPT, maxAgeHours: 0, maxChars: 80_000 });
        for (const url of batch) {
          const page = response.results.find((result) => result.url === url) ?? response.results[batch.indexOf(url)];
          const failure = page?.error ? `${page.error.code ?? page.error.error}: ${page.error.message ?? ""}`.trim() : !page ? "no answer for this page" : null;
          readings.push({
            url,
            ok: failure === null,
            plans: page?.structured ?? null,
            content: page?.content ?? "",
            error: failure ?? (page?.answerError ? `the plans could not be read: ${page.answerError.message}` : null),
            gone: failure !== null && GONE.test(failure),
          });
        }
      } catch (error) {
        const { message } = failureOf(error);
        for (const url of batch) readings.push({ url, ok: false, plans: null, content: "", error: message, gone: false });
      }
    }
    return readings;
  }

  /** Keenable Monitors through the SDK. Every refusal comes back as an answer. */
  readonly monitors: MonitorsLike = {
    ensurePage: async (url, options) => {
      try {
        const monitor = await this.client.monitors.create({
          type: "page",
          name: options.name.slice(0, 200),
          page: { url, watchFor: "plan names and prices", sensitivity: "meaningful" },
          schedule: { type: "interval", value: interval(options.everyMinutes) },
          outputSchema: PRICE_PAGE_MONITOR_SCHEMA,
          metadata: options.metadata,
          idempotencyKey: options.key,
        });
        return { ok: true, value: { id: monitor.id } };
      } catch (error) {
        return failureOf(error);
      }
    },
    ensureSearch: async (query, options) => {
      try {
        const monitor = await this.client.monitors.create({
          name: options.name.slice(0, 200),
          search: { query, maxResults: 10 },
          schedule: { type: "interval", value: interval(options.everyMinutes) },
          metadata: options.metadata,
          idempotencyKey: options.key,
        });
        return { ok: true, value: { id: monitor.id } };
      } catch (error) {
        return failureOf(error);
      }
    },
    runs: async (monitorId, limit = 3) => {
      try {
        const page = await this.client.monitors.runs(monitorId, { limit });
        return {
          ok: true,
          value: page.data.map((run) => ({
            run_id: run.id,
            status: String(run.status),
            ended_at: run.endedAt,
            baseline: run.changes?.baseline ?? false,
            changed: run.changes?.changed ?? false,
            summary: run.changes?.summary ?? null,
            items: run.changes?.items ?? [],
          })),
        };
      } catch (error) {
        return failureOf(error);
      }
    },
    results: async (monitorId, minImportance = 3) => {
      try {
        const page = await this.client.monitors.results(monitorId, { limit: 20, minImportance });
        return {
          ok: true,
          value: page.data.map((result) => ({ id: result.id ?? result.url, url: result.url, title: result.title ?? result.url, summary: result.summary, importance: result.importance, published_at: result.publishedAt })),
        };
      } catch (error) {
        return failureOf(error);
      }
    },
    set: async (ids, action) => {
      if (ids.length === 0) return { ok: true, value: 0 };
      try {
        const result = await this.client.monitors.bulk(action, { ids, dryRun: false, limit: 500 });
        return { ok: true, value: result.affected };
      } catch (error) {
        return failureOf(error);
      }
    },
  };

  async search(query: string, options: { site?: string; publishedAfter?: string; maxResults?: number } = {}): Promise<Attempt<SearchHit[]>> {
    try {
      const response = await this.client.search(query, {
        maxResults: options.maxResults ?? 8,
        snippetMaxLength: 500,
        disableCards: true,
        ...(options.site ? { site: options.site } : {}),
        ...(options.publishedAfter ? { publishedAfter: options.publishedAfter } : {}),
      });
      return {
        ok: true,
        value: response.results.map((result) => ({ title: result.title, url: result.url, snippet: result.snippet, ...(result.publishedAt ? { publishedAt: result.publishedAt } : {}) })),
      };
    } catch (error) {
      return failureOf(error);
    }
  }

  /** One Time Machine call. Read by status here, so a 403 is "gated" and nothing more. */
  private async timeMachine<T>(path: string, body: Record<string, unknown>): Promise<Attempt<T>> {
    if (!this.apiKey) return { ok: false, reason: "no_key", message: "Time Machine needs KEENABLE_API_KEY." };
    try {
      const response = await this.fetchImpl(`${this.baseUrl}/v1/time-machine/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": this.apiKey },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      });
      const text = await response.text();
      if (response.status === 403) return { ok: false, reason: "gated", message: "Keenable Time Machine is not switched on for this organisation." };
      if (response.status === 401) return { ok: false, reason: "auth", message: "Keenable refused the API key." };
      if (response.status === 429) return { ok: false, reason: "rate_limit", message: "Keenable's rate limit was reached." };
      if (response.status === 402) return { ok: false, reason: "no_credits", message: "The Keenable account is out of credits." };
      if (!response.ok) return { ok: false, reason: "error", message: `Time Machine ${path} failed (${response.status}): ${text.slice(0, 200)}` };
      return { ok: true, value: JSON.parse(text) as T };
    } catch (error) {
      return { ok: false, reason: "error", message: error instanceof Error ? error.message : String(error) };
    }
  }

  async versions(url: string, from: Date, to: Date): Promise<Attempt<string[]>> {
    const answer = await this.timeMachine<{ versions?: Array<{ acquired_at: string }> }>("versions", {
      url,
      from: from.toISOString(),
      to: to.toISOString(),
      collapse: "month",
      limit: 200,
    });
    return answer.ok ? { ok: true, value: (answer.value.versions ?? []).map((version) => version.acquired_at) } : answer;
  }

  async pageAt(url: string, asOf: string): Promise<Attempt<PastCopy>> {
    const answer = await this.timeMachine<{ results?: Array<{ url: string; status: PastCopy["status"]; acquired_at?: string | null; content?: string | null }> }>("fetch", {
      urls: [url],
      as_of: asOf,
      content: { max_chars: 80_000 },
    });
    if (!answer.ok) return answer;
    const page = answer.value.results?.[0];
    return { ok: true, value: { url, status: page?.status ?? "failed", acquired_at: page?.acquired_at ?? null, content: page?.content ?? "" } };
  }

  async searchAt(query: string, asOf: string, options: { maxResults?: number } = {}): Promise<Attempt<SearchHit[]>> {
    const answer = await this.timeMachine<{ results?: Array<{ title?: string; url: string; snippet?: string; published_at?: string | null }> }>("search", {
      query,
      as_of: asOf,
      max_results: options.maxResults ?? 8,
    });
    if (!answer.ok) return answer;
    return {
      ok: true,
      value: (answer.value.results ?? []).map((result) => ({
        title: result.title ?? result.url,
        url: result.url,
        snippet: result.snippet ?? "",
        ...(result.published_at ? { publishedAt: result.published_at } : {}),
      })),
    };
  }
}
