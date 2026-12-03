import type {
  BackfillReport,
  ImpactReport,
  JobName,
  OperateSnapshot,
  PlanView,
  PrecedentReport,
  Proposal,
  SalesReport,
  SearchResponse,
  SettingsPatch,
  SignalsReport,
  TickData,
  TimelineRecord,
  TimelineSeries,
  WatchArea,
} from "./contracts";
import type { AskResult, ChatTurn } from "./agent";

/**
 * A typed client for the Operate server, for the interface. It uses only
 * `fetch`, so it runs in a browser; the types are erased when compiled.
 *
 *   const operate = operateClient("http://localhost:8788");
 *   const { companies } = await operate.companies();
 *   const snapshot = await operate.snapshot(companies[0].company_id);        // poll this
 *   const past = await operate.snapshot(id, "2026-11-20T00:00:00Z");         // the same view, frozen
 */

export type * from "./contracts";
export type { AskResult, AskStep, ChatTurn } from "./agent";

export interface OperateErrorBody {
  code: string;
  message: string;
}

/** A call the server answered with an error. `message` is safe to show. */
export class OperateRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "OperateRequestError";
  }
}

export interface CompanyListing {
  company_id: string;
  name: string;
  mode: "demo" | "live";
  currency: string;
  created_at: string;
}

export interface PricingOutcome {
  proposal: Proposal | null;
  /** Why there is no new proposal, when the rules had a reason to hold. */
  held: string | null;
  detail: string;
  snapshot: OperateSnapshot;
}

export function operateClient(baseUrl: string, init: { token?: string; fetch?: typeof fetch } = {}) {
  const root = baseUrl.replace(/\/+$/, "");
  const call = async <T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> => {
    const response = await (init.fetch ?? fetch)(`${root}${path}`, {
      method,
      headers: { accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }), ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = (await response.json().catch(() => null)) as { error?: OperateErrorBody } | null;
    if (!response.ok) throw new OperateRequestError(response.status, data?.error?.code ?? "http_error", data?.error?.message ?? `The Operate server answered ${response.status}.`);
    return data as T;
  };
  const query = (params: Record<string, string | number | undefined>) => {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (value !== undefined) search.set(key, String(value));
    const text = search.toString();
    return text ? `?${text}` : "";
  };
  const company = (id: string) => `/companies/${encodeURIComponent(id)}`;

  return {
    companies: () => call<{ companies: CompanyListing[] }>("GET", "/companies"),
    /** Takes a company on. `body` is block B's result, with `creem` and `landing` from block C when there are any. */
    onboard: (body: unknown) => call<{ company_id: string; created: boolean; snapshot: OperateSnapshot }>("POST", "/companies", body),
    /** The view to poll. With `at`, the same view frozen at that moment. */
    snapshot: (id: string, at?: string) => call<OperateSnapshot>("GET", `${company(id)}${query({ at })}`),
    settings: (id: string, patch: SettingsPatch) => call<OperateSnapshot>("POST", `${company(id)}/settings`, patch),
    /** Checks now. With `wait: false` it returns at once and the snapshot's `progress` shows the check running. */
    tick: (id: string, options: { jobs?: JobName[]; wait?: boolean } = {}) => call<{ tick?: TickData; started?: boolean; snapshot: OperateSnapshot }>("POST", `${company(id)}/tick`, options),
    timeline: (id: string, range: { from?: string; to?: string } = {}) => call<TimelineSeries>("GET", `${company(id)}/timeline${query(range)}`),
    sales: (id: string, range: { from?: string; to?: string } = {}) => call<SalesReport>("GET", `${company(id)}/sales${query(range)}`),
    impact: (id: string, windowDays?: number) => call<ImpactReport>("GET", `${company(id)}/impact${query({ window_days: windowDays })}`),
    backfill: (id: string, options: { months?: number; points?: number } = {}) => call<BackfillReport>("POST", `${company(id)}/backfill`, options),
    proposals: (id: string) => call<{ proposals: Proposal[] }>("GET", `${company(id)}/proposals`),
    approve: (id: string, proposalId: string) => call<{ proposal: Proposal; snapshot: OperateSnapshot }>("POST", `${company(id)}/proposals/${encodeURIComponent(proposalId)}/approve`, {}),
    reject: (id: string, proposalId: string) => call<{ proposal: Proposal; snapshot: OperateSnapshot }>("POST", `${company(id)}/proposals/${encodeURIComponent(proposalId)}/reject`, {}),
    revert: (id: string, proposalId: string) => call<{ proposal: Proposal; snapshot: OperateSnapshot }>("POST", `${company(id)}/proposals/${encodeURIComponent(proposalId)}/revert`, {}),
    evaluate: (id: string) => call<PricingOutcome>("POST", `${company(id)}/pricing/evaluate`, {}),
    setPrice: (id: string, price: number, reason?: string) => call<{ proposal: Proposal; snapshot: OperateSnapshot }>("POST", `${company(id)}/pricing/set`, { price, reason }),
    addCompetitor: (id: string, competitor: { name: string; url: string; pricing_url?: string; watched_tier?: string; overlap?: "direct" | "adjacent" | "substitute" }) =>
      call<OperateSnapshot>("POST", `${company(id)}/competitors`, { action: "add", ...competitor }),
    trackCompetitor: (id: string, competitorId: string, track: boolean) => call<OperateSnapshot>("POST", `${company(id)}/competitors`, { action: track ? "track" : "untrack", competitor_id: competitorId }),
    /** The founder's subscription to the agent team. `subscribe` returns a Creem checkout link in `plan.checkout_url`; send the founder there, then `refreshPlan` (or poll the snapshot's `plan`). */
    plan: (id: string) => call<{ plan: PlanView }>("GET", `${company(id)}/plan`),
    subscribe: (id: string) => call<{ plan: PlanView; snapshot: OperateSnapshot }>("POST", `${company(id)}/plan/subscribe`, {}),
    refreshPlan: (id: string) => call<{ plan: PlanView; snapshot: OperateSnapshot }>("POST", `${company(id)}/plan/refresh`, {}),
    /** The list of what the scout watches the web for. `suggest` has the model propose topics for this market. */
    topics: (
      id: string,
      body: { action: "add"; query: string; area?: WatchArea; why?: string } | { action: "remove" | "pause" | "resume"; topic_id: string } | { action: "suggest" },
    ) => call<OperateSnapshot>("POST", `${company(id)}/topics`, body),
    /** What the market watch found, newest first. */
    signals: (id: string, filter: { topic?: string; area?: WatchArea; since?: string; limit?: number } = {}) => call<SignalsReport>("GET", `${company(id)}/signals${query(filter)}`),
    /** What followed earlier events on a topic, or in an area: a precedent, not a forecast. */
    precedents: (id: string, filter: { topic?: string; area?: WatchArea; window_days?: number }) => call<PrecedentReport>("GET", `${company(id)}/precedents${query(filter)}`),
    /** Pauses, resumes or deletes the company's Keenable monitors. Switch them on or off with `settings(id, { keenable_monitors })`. */
    monitors: (id: string, action: "pause" | "resume" | "delete") => call<{ action: string; affected: number; snapshot: OperateSnapshot }>("POST", `${company(id)}/monitors`, { action }),
    memory: (id: string, filter: { kind?: string; since?: string; until?: string; limit?: number } = {}) =>
      call<{ schema_version: "operate-memory/v1"; company_id: string; records: TimelineRecord[] }>("GET", `${company(id)}/memory${query(filter)}`),
    addNote: (id: string, note: { text: string; tags?: string[]; agent?: "founder" | "operator" | "scout" | "analyst" | "pricer"; url?: string }) =>
      call<{ record: TimelineRecord }>("POST", `${company(id)}/memory`, note),
    /** A question to the operator. Keep the turns and send them back as `history` to continue the conversation. Takes up to a minute. */
    ask: (id: string, question: string, history: ChatTurn[] = []) => call<AskResult>("POST", `${company(id)}/ask`, { question, history }),
    /** Keenable as a search engine. `as_of` searches the web as it stood then; `read` reads the top pages for `question`. */
    search: (body: { query: string; site?: string; published_after?: string; as_of?: string; max_results?: number; read?: number; question?: string; company_id?: string }) =>
      call<SearchResponse>("POST", "/search", body),
  };
}
