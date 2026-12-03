import { z } from "zod";
import { BILLING_PERIODS, BuildDecisionSchema, IdeaProfileSchema, MarketReportSchema } from "../contracts";
import type { BuildDecision, IdeaProfile, MarketReport } from "../contracts";
import type { ProgressView } from "../progress";

/**
 * The Operate step's data contracts: what is stored per company and what the
 * HTTP API returns. Everything the front end reads is typed here and
 * re-exported by `client.ts`.
 *
 * Money is in major units (19 means EUR 19.00), as in block B's contracts.
 * Times are ISO 8601 strings in UTC.
 */

// ---------------------------------------------------------------------------
// Company
// ---------------------------------------------------------------------------

export const PRICING_MODES = ["approve", "auto"] as const;
export type PricingMode = (typeof PRICING_MODES)[number];

export const SettingsSchema = z.object({
  /** approve: a price change waits for the founder. auto: it is applied at once when inside the guardrails. */
  pricing_mode: z.enum(PRICING_MODES),
  guardrails: z.object({
    /** Never price below this. null: only the cost floor applies. */
    min_price: z.number().positive().nullable(),
    max_price: z.number().positive().nullable(),
    /** The most one change may move the price, as a share of the current price (0.15 = 15%). */
    max_step_pct: z.number().min(0.01).max(1),
    /** Hours to wait after a price change before the next one. The cost floor ignores it. */
    cooldown_hours: z.number().min(0),
  }),
  /** Where the price should stand against the market median: -0.3 = 30% under it, 0 = at it. */
  position_pct: z.number().min(-0.9).max(2),
  /** Gross margin the price floor protects, after unit cost and Creem's fee. */
  target_margin: z.number().min(0).max(0.95),
  watch_interval_minutes: z.number().min(1),
  sales_interval_minutes: z.number().min(1),
  /**
   * Let Keenable Monitors watch the competitors' pricing pages and the market between checks. Each monitor is a
   * standing job on the Keenable account, so this is off until switched on; switching it off pauses them.
   */
  keenable_monitors: z.boolean().default(false),
});
export type Settings = z.infer<typeof SettingsSchema>;

/** What `POST /companies/:id/settings` takes: any part of the settings. */
export const SettingsPatchSchema = SettingsSchema.omit({ guardrails: true })
  .partial()
  .extend({ guardrails: SettingsSchema.shape.guardrails.partial().optional() });
export type SettingsPatch = z.infer<typeof SettingsPatchSchema>;

export interface Product {
  product_id: string;
  name: string;
  tier_name: string;
  billing_period: "monthly" | "yearly" | "one_time";
  /** The current price in Creem, in major units. */
  price: number;
  currency: string;
  /** Where a customer buys it at the current price. */
  buy_url: string | null;
  /** The product the pricer manages. One per company. */
  primary: boolean;
}

export type CompetitorStatus = "tracked" | "candidate" | "gone" | "untracked";

export interface TrackedCompetitor {
  competitor_id: string;
  name: string;
  url: string;
  /** The page prices are read from. null: none known, so the competitor is listed but not read. */
  pricing_url: string | null;
  /** The plan set next to ours, by the name block B gave it. */
  watched_tier: string | null;
  overlap: "direct" | "adjacent" | "substitute" | "unknown";
  status: CompetitorStatus;
  added_at: string;
  added_by: "block_b" | "founder" | "scout";
  /** Live reads that failed in a row. Three mark the competitor as gone. */
  failures: number;
  last_checked_at: string | null;
  /** The Keenable page monitor watching `pricing_url`, when monitors are on. */
  monitor_id?: string | null;
  /** The newest run of that monitor already looked at. */
  monitor_run_id?: string | null;
}

export const JOBS = ["sales", "watch", "signals", "discover", "pricing", "backfill"] as const;
export type JobName = (typeof JOBS)[number];

export interface JobState {
  last_run_at: string | null;
  last_status: "ok" | "failed" | "skipped" | null;
  detail: string | null;
}

export type Capability = "ok" | "gated" | "unsupported" | "off" | "unknown";

export interface Capabilities {
  /** Keenable Time Machine: past copies of pages. */
  time_machine: Capability;
  /** Keenable page monitors. "off": prices are read by polling. */
  page_monitors: Capability;
  /** Creem and Keenable webhooks. "off": changes are found by polling. */
  webhooks: Capability;
  /** The LLM steps (reading prices out of past copies, the operator chat). */
  llm: Capability;
}

/** The founder's subscription to the agent team, paid through Creem. */
export interface PlanState {
  status: "none" | "pending" | "active" | "canceled";
  checkout_id: string | null;
  checkout_url: string | null;
  subscription_id: string | null;
  /** When the plan became active. */
  since: string | null;
  checked_at: string | null;
}

/** The plan as the interface shows it. */
export interface PlanView {
  /** False when this server sells no plan: everything runs without one. */
  offered: boolean;
  /** True when the team only works for companies with an active plan. */
  required: boolean;
  status: PlanState["status"];
  /** Per month, in `currency`. */
  price: number | null;
  currency: string | null;
  /** Where the founder pays, once `subscribe` was called. */
  checkout_url: string | null;
  since: string | null;
}

/** What a thing outside the company would change for it. */
export const WATCH_AREAS = ["supply", "costs", "competitors", "demand", "rules"] as const;
export type WatchArea = (typeof WATCH_AREAS)[number];

/** One thing outside the company that the scout keeps watching the web for, because it would move this company's market. */
export interface WatchTopic {
  topic_id: string;
  /** The topic in plain words, narrow and specific to this market: what Keenable looks for. */
  query: string;
  area: WatchArea;
  /** Why it matters to this company, in one sentence. */
  why: string;
  added_by: "scout" | "founder";
  added_at: string;
  status: "active" | "paused";
  /** The Keenable search monitor watching it, when monitors are on. */
  monitor_id?: string | null;
  /** When the web was last searched for it: the look back when it was added, and each check while no monitor watches it. */
  searched_at?: string | null;
}

export interface TopicView extends Omit<WatchTopic, "monitor_id" | "searched_at"> {
  /** A Keenable monitor watches it between checks. */
  monitored: boolean;
  /** Signals found for it so far. */
  signals: number;
  last_signal_at: string | null;
}

/** Something that happened outside the company and may move its market, with the page that reports it. */
export interface SignalView {
  id: string;
  /** When it was published; when it was found, where the page gives no date. */
  at: string;
  topic_id: string | null;
  area: WatchArea | null;
  title: string;
  url: string;
  summary: string;
  /** 1 to 5: how much it matters for the topic. Keenable's own rating for a monitor's finds. */
  importance: number | null;
  source: Source["type"];
  /** What the founder may want to do about it. Decided by the area, in code. */
  hint: "check_unit_cost" | "look_at_suppliers" | "recheck_competitors" | "watch_demand" | "check_rules" | null;
}

export interface SignalsReport {
  schema_version: "operate-signals/v1";
  company_id: string;
  topics: TopicView[];
  /** Newest first. */
  signals: SignalView[];
}

/** One earlier event on a topic, and what the log shows in the days after it. */
export interface PrecedentEvent {
  at: string;
  title: string;
  url: string;
  /** Reports of the same event within three days of it, counted here and not listed again. */
  reports: number;
  /** False while fewer than `window_days` have passed since: what followed is not all in yet. */
  complete: boolean;
  market_median_before: number | null;
  market_median_after: number | null;
  market_change_pct: number | null;
  competitor_moves: Array<{ competitor_id: string | null; name: string; from: number | null; to: number | null; change_pct: number | null; days_after: number }>;
  orders_per_day_before: number | null;
  orders_per_day_after: number | null;
}

/**
 * What followed earlier events like this one. A precedent, not a forecast: it says what the log shows happened
 * next, counts how often, and never claims the event caused it.
 */
export interface PrecedentReport {
  schema_version: "operate-precedents/v1";
  company_id: string;
  currency: string;
  topic_id: string | null;
  area: WatchArea | null;
  window_days: number;
  /** Newest first. */
  events: PrecedentEvent[];
  expectation: {
    /** Which way the market's median price went after the earlier events. "mixed": both ways. "unknown": nothing to go on. */
    direction: "up" | "down" | "flat" | "mixed" | "unknown";
    /** The average change of the market median over the events counted. */
    market_change_pct: number | null;
    /** How many competitors changed a price after an event, on average. */
    competitors_moved: number | null;
    /** Which way those competitors moved. The median can stand still while several of them move. */
    competitor_direction: "up" | "down" | "mixed" | "none";
    /** The average size of those competitors' price changes. */
    competitor_change_pct: number | null;
    /** Events with their full window behind them and a market price on both sides: the only ones counted. */
    based_on: number;
    /** none: nothing to count. low: one or two events. medium: three or more that agree. */
    confidence: "none" | "low" | "medium";
  };
  summary: string;
}

export interface Company {
  schema_version: "operate-company/v1";
  company_id: string;
  name: string;
  created_at: string;
  /** Every price is compared in this currency. */
  currency: string;
  /** demo: Creem and Keenable are stand-ins and the history is generated. */
  mode: "demo" | "live";
  profile: IdeaProfile;
  report: MarketReport;
  decision: BuildDecision;
  /** What one customer costs to serve per month, from block B. */
  unit_cost: number | null;
  landing: { id: string | null; url: string | null } | null;
  creem: {
    env: "demo" | "test" | "live";
    store_id: string | null;
    claim_url: string | null;
    /** True when Operate made its own sandbox store because it was given no key for block C's. */
    own_sandbox: boolean;
    products: Product[];
  };
  competitors: TrackedCompetitor[];
  settings: Settings;
  jobs: Record<JobName, JobState>;
  capabilities: Capabilities;
  plan?: PlanState;
  /** What the scout watches the web for on this company's behalf. Absent until the first market check writes the list. */
  topics?: WatchTopic[];
  /** When the scout wrote its own list of topics. Until then a market check asks the model for one. */
  topics_listed_at?: string | null;
  /** Keenable Time Machine copies already read ("<url>@<taken at>"), so a second backfill does not pay for them again. */
  time_machine_read?: string[];
}

/** Kept apart from the company and never returned by any route. */
export interface Secrets {
  creem_api_key?: string;
  creem_webhook_secret?: string;
  keenable_webhook_secrets?: Record<string, string>;
}

// ---------------------------------------------------------------------------
// Timeline: the shared memory and the time machine
// ---------------------------------------------------------------------------

export const AGENTS = ["scout", "analyst", "pricer", "operator", "founder", "system"] as const;
export type Agent = (typeof AGENTS)[number];

export interface Source {
  type:
    | "keenable_fetch"
    | "keenable_monitor"
    | "keenable_time_machine"
    | "keenable_search"
    | "creem_api"
    | "creem_webhook"
    | "block_b"
    | "founder"
    | "agent"
    | "demo";
  /** The page or API object the fact comes from. */
  url?: string;
  ref?: string;
}

/** One plan as read from a pricing page. */
export interface TierReading {
  name: string;
  price: number | null;
  currency: string | null;
  billing_period: (typeof BILLING_PERIODS)[number];
  unit: string | null;
  /** The price figure was found in the page's own text. Unverified plans stay out of every comparison. */
  verified: boolean;
}

export interface CompetitorPriceData {
  competitor_id: string;
  page_url: string;
  tiers: TierReading[];
  /** The watched plan's price per month in the company's currency. null: not on the page, or not comparable. */
  watched_price: number | null;
  /**
   * The watched price moved more than a real price change would since the last reading, which usually means the
   * page now states it per another unit. Kept out of the market figures until a later reading, at least an hour
   * on, shows the same price again.
   */
  needs_review: boolean;
  /**
   * True for the first reading the live reader made of this page. Before it, the price came from block B's
   * research, which reads pages another way; a difference between the two is not a price change and is never
   * shown as one.
   */
  baseline?: boolean;
}

export interface CompetitorChangeData {
  competitor_id: string;
  name: string;
  tier: string;
  from: number;
  to: number;
  /** (to - from) / from. */
  pct: number;
  currency: string;
}

export interface CompetitorEventData {
  competitor_id: string;
  name: string;
  url: string;
  reason: string;
}

export interface MarketSignalData {
  title: string;
  url: string;
  summary: string;
  /** The watch topic it was found under. Absent on a monitor's note about a competitor's pricing page. */
  topic_id?: string | null;
  area?: WatchArea | null;
  importance?: number | null;
}

export interface SaleData {
  transaction_id: string;
  product_id: string;
  /** What the customer was charged before tax, in major units. */
  amount: number;
  currency: string;
  tax: number;
  /** payment: a one-time purchase. invoice: a subscription payment. */
  type: "payment" | "invoice";
  customer_id: string | null;
  subscription_id: string | null;
  /** False for the renewal of a subscription already seen. Demand is counted on first sales only. */
  first: boolean;
}

export interface RefundData {
  transaction_id: string;
  product_id: string;
  amount: number;
  currency: string;
}

export interface SubscriptionData {
  subscription_id: string;
  product_id: string;
  status: "active" | "canceled" | "scheduled_cancel" | "past_due" | "paused" | "expired" | "trialing" | "unpaid";
  customer_id: string | null;
}

export interface OwnPriceData {
  product_id: string;
  price: number;
  currency: string;
  previous_price: number | null;
  price_id: string | null;
  previous_price_id: string | null;
  proposal_id: string | null;
  /** initial: the price the product was first seen at. external: changed in Creem by someone else. */
  by: "initial" | "founder" | "auto" | "revert" | "external";
  /** Subscribers who keep paying an older price after this change. */
  subscriptions_on_older_prices: number | null;
}

export interface NoteData {
  text: string;
  tags: string[];
}

export interface TickData {
  jobs: Array<{ job: JobName; status: "ok" | "failed" | "skipped"; detail: string }>;
}

export const PROPOSAL_STATUSES = ["proposed", "applied", "rejected", "expired", "failed", "reverted"] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

export const PRICING_RULES = ["floor", "demand_drop_after_raise", "market_moved", "undercut", "demand_strong", "manual"] as const;
export type PricingRule = (typeof PRICING_RULES)[number];

export interface ProposalRule {
  rule: PricingRule;
  reason: string;
  /** Pages or API objects the reason rests on. */
  sources: string[];
}

export interface Proposal {
  proposal_id: string;
  product_id: string;
  created_at: string;
  updated_at: string;
  status: ProposalStatus;
  /** The company's pricing mode when the proposal was made. */
  mode: PricingMode;
  current_price: number;
  proposed_price: number;
  currency: string;
  /** (proposed - current) / current. */
  change_pct: number;
  /** The first rule decided the price; the rest agree with its direction. */
  rules: ProposalRule[];
  metrics: PricingMetrics;
  /** The limits that changed what the rules asked for, in words. */
  guardrails_applied: string[];
  decided_by: "founder" | "auto" | null;
  applied: { at: string; price_id: string | null; previous_price_id: string | null; subscriptions_on_older_prices: number | null } | null;
  error: string | null;
}

export interface PricingMetrics {
  floor: number | null;
  market: MarketPrices | null;
  /** market median x (1 + position). */
  target: number | null;
  /** First sales per day since the last price change, and in the same number of days before it. */
  orders_per_day_recent: number | null;
  orders_per_day_before: number | null;
}

export interface MarketPrices {
  count: number;
  min: number;
  median: number;
  max: number;
}

interface RecordBase {
  id: string;
  /** When it was true in the world. A reading taken from a past copy of a page carries that copy's time. */
  at: string;
  /** When Operate learned it. */
  recorded_at: string;
  agent: Agent;
  source: Source;
  /** Two records with the same key are the same fact: the second is dropped. */
  dedupe_key?: string;
}

export type TimelineRecord = RecordBase &
  (
    | { kind: "competitor_price"; data: CompetitorPriceData }
    | { kind: "competitor_change"; data: CompetitorChangeData }
    | { kind: "competitor_appeared"; data: CompetitorEventData }
    | { kind: "competitor_gone"; data: CompetitorEventData }
    | { kind: "market_signal"; data: MarketSignalData }
    | { kind: "sale"; data: SaleData }
    | { kind: "refund"; data: RefundData }
    | { kind: "subscription"; data: SubscriptionData }
    | { kind: "own_price"; data: OwnPriceData }
    | { kind: "proposal"; data: Proposal }
    | { kind: "note"; data: NoteData }
    | { kind: "tick"; data: TickData }
  );

export type RecordKind = TimelineRecord["kind"];
export type RecordOf<K extends RecordKind> = Extract<TimelineRecord, { kind: K }>;
/** A record before the store gives it an id and the time it was recorded. */
export type NewRecord = { [K in RecordKind]: Omit<RecordOf<K>, "id" | "recorded_at"> & { recorded_at?: string } }[RecordKind];

export const RECORD_KINDS: RecordKind[] = [
  "competitor_price",
  "competitor_change",
  "competitor_appeared",
  "competitor_gone",
  "market_signal",
  "sale",
  "refund",
  "subscription",
  "own_price",
  "proposal",
  "note",
  "tick",
];

// ---------------------------------------------------------------------------
// What the API returns
// ---------------------------------------------------------------------------

export interface SalesWindow {
  /** First sales: new customers. */
  orders: number;
  renewals: number;
  /** Charged before tax, new and renewals. */
  gross: number;
  /** Gross less Creem's fee (3.9% + 0.40 per payment). An estimate: Creem's own figure is in its dashboard. */
  net_estimate: number;
  refunds: number;
}

export interface SalesSummary {
  today: SalesWindow;
  last_7d: SalesWindow;
  last_30d: SalesWindow;
  active_subscriptions: number;
  /** What the active subscriptions pay per month. */
  mrr: number;
  orders_per_day_7d: number;
  /** First sales in the last 7 days against the 7 before: 0.2 = 20% more. null: nothing to compare with. */
  trend_pct: number | null;
}

export interface CompetitorView {
  competitor_id: string;
  name: string;
  url: string;
  pricing_url: string | null;
  status: CompetitorStatus;
  overlap: TrackedCompetitor["overlap"];
  watched_tier: string | null;
  /** Per month, in the company's currency. */
  watched_price: number | null;
  previous_price: number | null;
  change_pct: number | null;
  changed_at: string | null;
  /** When the price shown was read. */
  read_at: string | null;
  last_checked_at: string | null;
  needs_review: boolean;
  /** A Keenable page monitor watches this competitor's pricing page. */
  monitored: boolean;
  tiers: TierReading[];
  source: Source | null;
}

export interface FeedEvent {
  id: string;
  at: string;
  kind: RecordKind;
  agent: Agent;
  title: string;
  detail: string | null;
  url: string | null;
}

export interface OperateSnapshot {
  schema_version: "operate-snapshot/v1";
  company_id: string;
  name: string;
  currency: string;
  mode: Company["mode"];
  /** The moment the snapshot shows. */
  as_of: string;
  /** True when `as_of` was asked for (`?at=`): the state frozen at that moment. */
  frozen: boolean;
  products: Array<Product & { price_since: string | null }>;
  market: {
    prices: MarketPrices | null;
    our_price: number | null;
    /** Our price against the market median: -0.3 = 30% under it. */
    our_position_pct: number | null;
    floor: number | null;
    target: number | null;
  };
  competitors: CompetitorView[];
  sales: SalesSummary;
  /** Open proposals first, then the latest closed ones. */
  proposals: Proposal[];
  /** Newest first. */
  events: FeedEvent[];
  /** What the scout watches the web for on this company's behalf. */
  topics: TopicView[];
  /** What it found, newest first: the latest twenty. `GET …/signals` has all of them. */
  signals: SignalView[];
  jobs: Record<JobName, JobState>;
  /** Set while a check is running. */
  progress: ProgressView | null;
  settings: Settings;
  capabilities: Capabilities;
  /** The founder's subscription to the agent team. */
  plan: PlanView;
  creem: Omit<Company["creem"], "products">;
  landing: Company["landing"];
}

export interface TimelineMarker {
  at: string;
  /** "signal": something the market watch found, with its page in `url`. */
  kind: "own_price" | "competitor_change" | "competitor_appeared" | "competitor_gone" | "signal";
  label: string;
  url?: string | null;
  topic_id?: string | null;
  competitor_id: string | null;
  from: number | null;
  to: number | null;
}

export interface TimelineSeries {
  schema_version: "operate-timeline/v1";
  company_id: string;
  currency: string;
  from: string;
  to: string;
  /** One entry per day (UTC), `YYYY-MM-DD`. Every array below has the same length. */
  days: string[];
  our_price: Array<number | null>;
  market_median: Array<number | null>;
  competitors: Array<{ competitor_id: string; name: string; prices: Array<number | null> }>;
  orders: number[];
  revenue: number[];
  markers: TimelineMarker[];
}

export interface SalesReport {
  schema_version: "operate-sales/v1";
  company_id: string;
  currency: string;
  from: string;
  to: string;
  days: Array<{ day: string } & SalesWindow>;
  totals: SalesWindow;
  /** How each price sold while it was the price: the reading the pricer uses. */
  /** `revenue_per_day` counts every payment, renewals included; `new_revenue_per_day` only what new customers paid. */
  by_price: Array<{ price: number; from: string; to: string | null; days: number; orders: number; orders_per_day: number; revenue_per_day: number; new_revenue_per_day: number }>;
  summary: SalesSummary;
}

export interface ImpactEntry {
  marker: TimelineMarker;
  window_days: number;
  /**
   * Sales in the days before and after the move. A side stops at our own nearest price change, so it measures one
   * price; `days` says how long it is. Only new customers are counted: renewals follow the size of the customer
   * base, not the price of the day.
   */
  before: { days: number; orders: number; orders_per_day: number; new_revenue_per_day: number; our_position_pct: number | null };
  after: { days: number; orders: number; orders_per_day: number; new_revenue_per_day: number; our_position_pct: number | null };
  orders_change_pct: number | null;
  /** Change in what new customers paid per day. */
  revenue_change_pct: number | null;
  /** low: too few sales in the windows to read anything into the difference. */
  confidence: "ok" | "low";
  /** Moves by the other side in the two weeks after: who moved next, not proof of cause. */
  followed_by: TimelineMarker[];
  summary: string;
}

export interface ImpactReport {
  schema_version: "operate-impact/v1";
  company_id: string;
  currency: string;
  entries: ImpactEntry[];
}

export interface BackfillReport {
  schema_version: "operate-backfill/v1";
  company_id: string;
  status: "done" | "gated" | "no_llm" | "failed";
  message: string;
  pages: Array<{ competitor_id: string; url: string; captures: number; read: number; with_prices: number; gaps: number }>;
  readings_added: number;
  fetches: number;
}

export interface SearchResponse {
  schema_version: "operate-search/v1";
  query: string;
  /** Set when the search ran against the web as it stood at a past moment (Keenable Time Machine). */
  as_of: string | null;
  results: Array<{ title: string; url: string; snippet: string; published_at: string | null }>;
  /** The top pages read for `question`, each answer checked against the page's own text. */
  pages: Array<{ url: string; title: string | null; answer: string | null; checked: boolean; error: string | null }>;
}

// ---------------------------------------------------------------------------
// What onboarding takes
// ---------------------------------------------------------------------------

/** Block C's Creem result (`app/types.ts` on the integration branch), plus the store's API key when it is passed on. */
export const CreemHandoffSchema = z.looseObject({
  api_key: z.string().optional(),
  /** The signing secret of a webhook registered in Creem for `<operate>/webhooks/creem/<company_id>`. */
  webhook_secret: z.string().optional(),
  store_id: z.string().nullable().optional(),
  claim_url: z.string().nullable().optional(),
  tiers: z
    .array(
      z.looseObject({
        tier_name: z.string(),
        product_id: z.string(),
        checkout_url: z.string().optional(),
        price: z.number(),
        billing_period: z.string().optional(),
      }),
    )
    .default([]),
});

/**
 * `POST /companies`: block B's result as it is (`profile`, `report`, `decision`, `trace`), with what block C made
 * when there is any. Sending the same company again updates nothing and returns it.
 */
export const OnboardRequestSchema = z.looseObject({
  profile: IdeaProfileSchema,
  report: MarketReportSchema,
  decision: BuildDecisionSchema,
  /** Block B's fact sheet. Taken from `trace.assessment` when a whole result is sent. */
  assessment: z.unknown().optional(),
  trace: z.looseObject({ assessment: z.unknown().optional() }).optional(),
  landing: z.looseObject({ id: z.string().nullable().optional(), url: z.string().nullable().optional() }).optional(),
  creem: CreemHandoffSchema.optional(),
  settings: SettingsPatchSchema.optional(),
});
export type OnboardRequest = z.infer<typeof OnboardRequestSchema>;

/** Creem takes 3.9% + 0.40 of each payment. */
export const CREEM_FEE = { pct: 0.039, fixed: 0.4 };
