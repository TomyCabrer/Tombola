import type { Agent, Company, RecordOf, Source, TierReading, TrackedCompetitor } from "./contracts";
import type { WatchLike } from "./keenable";
import { cheapestPaidTier, round2, watchedPrice } from "./money";
import { sameTiers, toTierReadings } from "./pricepage";
import type { OperateStore } from "./store";

/**
 * The scout: reads the competitors' pricing pages with Keenable and writes
 * down what changed.
 *
 * Every reading goes through `ingestReading`, whether it comes from a live
 * read, a past copy or block B's report, so a price is compared and recorded
 * the same way wherever it was found.
 */

/** A watched price that moves more than this between two readings is not taken as a price change without a look. */
const REVIEW_ABOVE = 0.4;
/** Smaller moves than this are exchange-rate and rounding noise. */
const CHANGE_FROM = 0.005;
/** Live reads that may fail in a row before a competitor is marked as gone. */
const GONE_AFTER = 3;
/** How long after a reading set aside for review the same price has to show again to be believed. */
const CONFIRM_AFTER_MS = 3_600_000;

export interface IngestContext {
  company: Company;
  store: OperateStore;
  usdPer: Record<string, number>;
}

export interface ReadingInput {
  tiers: TierReading[];
  page_url: string;
  /** When the page showed this. */
  at: string;
  source: Source;
  agent: Agent;
  dedupe_key?: string;
  /** Write a `competitor_change` when the watched price moved. Off for history filled in afterwards. */
  announce: boolean;
  /** The first reading by the live reader: always kept, and a difference from the reading before is not a change. */
  baseline?: boolean;
}

/**
 * Records what a pricing page showed, unless it shows what the last reading did.
 * Sets the competitor's watched plan when it has none. The caller saves the company.
 */
export function ingestReading(ctx: IngestContext, competitor: TrackedCompetitor, input: ReadingInput): { stored: boolean; change: RecordOf<"competitor_change"> | null } {
  const { company, store, usdPer } = ctx;
  // A competitor block B left without a comparable plan stays without one: it judged its prices not comparable
  // (per user against per location, say). For one added later, the cheapest paid plan is watched.
  if (!competitor.watched_tier && competitor.added_by !== "block_b") competitor.watched_tier = cheapestPaidTier(input.tiers)?.name ?? null;
  const watched = watchedPrice(competitor.watched_tier, input.tiers, company.currency, usdPer);

  const earlier = store.of(company.company_id, "competitor_price", { until: input.at }).filter((record) => record.data.competitor_id === competitor.competitor_id);
  const last = earlier.at(-1);
  const comparable = earlier.findLast((record) => record.data.watched_price !== null && !record.data.needs_review);
  const same = last !== undefined && last.data.watched_price === watched && sameTiers(last.data.tiers, input.tiers);
  // A jump too big to believe is believed once the page shows the same price again at least an hour later.
  const confirms = same && last.data.needs_review && Date.parse(input.at) - Date.parse(last.at) >= CONFIRM_AFTER_MS;
  if (same && !confirms && !input.baseline) return { stored: false, change: null };

  const before = comparable?.data.watched_price ?? null;
  const moved = before !== null && watched !== null && before > 0 ? (watched - before) / before : null;
  const needsReview = !confirms && !input.baseline && moved !== null && Math.abs(moved) > REVIEW_ABOVE;
  const stored = store.append(company.company_id, {
    kind: "competitor_price",
    at: input.at,
    agent: input.agent,
    source: input.source,
    ...(input.dedupe_key ? { dedupe_key: input.dedupe_key } : {}),
    data: { competitor_id: competitor.competitor_id, page_url: input.page_url, tiers: input.tiers, watched_price: watched, needs_review: needsReview, ...(input.baseline ? { baseline: true } : {}) },
  });
  if (!stored) return { stored: false, change: null };

  let change: RecordOf<"competitor_change"> | null = null;
  if (input.announce && !input.baseline && moved !== null && !needsReview && Math.abs(moved) >= CHANGE_FROM) {
    change = store.append(company.company_id, {
      kind: "competitor_change",
      at: input.at,
      agent: input.agent,
      source: input.source,
      data: {
        competitor_id: competitor.competitor_id,
        name: competitor.name,
        tier: competitor.watched_tier ?? "",
        from: before!,
        to: watched!,
        pct: round2(moved),
        currency: company.currency,
      },
    });
  }
  return { stored: true, change };
}

export interface WatchOutcome {
  /** Pages read. */
  read: number;
  /** Pages that could not be read, or gave no plans. */
  failed: number;
  changes: Array<RecordOf<"competitor_change">>;
  /** Competitors marked as gone by this check. */
  gone: string[];
  detail: string;
}

export interface MonitorOutcome {
  /** Monitors now watching a pricing page for this company. */
  watching: number;
  made: number;
  /** Competitors whose monitor saw their page change since the last look. */
  changed: Set<string>;
  /** Competitors no monitor watches: these are still read on every check. */
  unwatched: Set<string>;
  detail: string;
}

/**
 * Keenable Monitors for the competitors' pricing pages: makes one for each page that has none, then looks at
 * what the monitors found since the last look. A change a monitor reports is written to the log in Keenable's
 * own words and marks the page for a fresh, checked read; the figures themselves always come from that read.
 * Returns null when monitors are switched off for the company or the stand-in has none.
 */
export async function syncMonitors(ctx: { company: Company; store: OperateStore; watch: WatchLike; now: Date }): Promise<MonitorOutcome | null> {
  const { company, store, watch, now } = ctx;
  const monitors = watch.monitors;
  if (!monitors || !company.settings.keenable_monitors) return null;
  const outcome: MonitorOutcome = { watching: 0, made: 0, changed: new Set(), unwatched: new Set(), detail: "" };
  const targets = company.competitors.filter((competitor) => competitor.status === "tracked" && competitor.pricing_url);
  let refusal: string | null = null;

  for (const competitor of targets) {
    if (!competitor.monitor_id && company.capabilities.page_monitors !== "unsupported") {
      const made = await monitors.ensurePage(competitor.pricing_url!, {
        key: `operate:${company.company_id}:${competitor.competitor_id}:${competitor.pricing_url}`.slice(0, 200),
        name: `${company.name}: ${competitor.name} pricing`,
        everyMinutes: company.settings.watch_interval_minutes,
        metadata: { app: "operate", company_id: company.company_id, competitor_id: competitor.competitor_id },
      });
      if (made.ok) {
        competitor.monitor_id = made.value.id;
        competitor.monitor_run_id = null;
        company.capabilities.page_monitors = "ok";
        outcome.made += 1;
      } else {
        refusal = made.message;
        // The account cannot have page monitors: stop asking, keep reading the pages ourselves.
        if (made.reason === "unsupported" || made.reason === "gated" || made.reason === "no_key" || made.reason === "auth") company.capabilities.page_monitors = "unsupported";
      }
    }
    if (!competitor.monitor_id) {
      outcome.unwatched.add(competitor.competitor_id);
      continue;
    }
    outcome.watching += 1;
    const runs = await monitors.runs(competitor.monitor_id, 5);
    if (!runs.ok) {
      // Not knowing what the monitor saw, the page is read.
      outcome.unwatched.add(competitor.competitor_id);
      continue;
    }
    const finished = runs.value.filter((run) => run.status === "completed");
    const seenAt = finished.findIndex((run) => run.run_id === competitor.monitor_run_id);
    const fresh = seenAt === -1 ? finished : finished.slice(0, seenAt);
    for (const run of [...fresh].reverse()) {
      if (!run.changed || run.baseline) continue;
      outcome.changed.add(competitor.competitor_id);
      store.append(company.company_id, {
        kind: "market_signal",
        at: run.ended_at ?? now.toISOString(),
        agent: "scout",
        source: { type: company.mode === "demo" ? "demo" : "keenable_monitor", url: competitor.pricing_url!, ref: run.run_id },
        dedupe_key: `mrun:${run.run_id}`,
        data: {
          title: `Keenable's monitor saw ${competitor.name}'s pricing page change`,
          url: competitor.pricing_url!,
          summary: [run.summary, ...run.items.slice(0, 5)].filter(Boolean).join(" · ") || "The page's text changed.",
        },
      });
    }
    if (finished[0]) competitor.monitor_run_id = finished[0].run_id;
  }
  store.saveCompany(company);
  outcome.detail =
    `Keenable monitors watch ${outcome.watching} of ${targets.length} pricing pages` +
    (outcome.made ? ` (${outcome.made} new)` : "") +
    (outcome.changed.size ? `; ${outcome.changed.size} saw a change` : "") +
    (refusal && outcome.watching < targets.length ? `; a monitor could not be made: ${refusal}` : "") +
    ".";
  return outcome;
}

/** Pauses, resumes or deletes every Keenable monitor a company has. Returns how many were reached. */
export async function setMonitors(ctx: { company: Company; store: OperateStore; watch: WatchLike }, action: "pause" | "resume" | "delete", only?: string[]): Promise<number> {
  const { company, store, watch } = ctx;
  if (!watch.monitors) return 0;
  const ids = only ?? [...company.competitors, ...(company.topics ?? [])].flatMap((watched) => (watched.monitor_id ? [watched.monitor_id] : []));
  if (ids.length === 0) return 0;
  const done = await watch.monitors.set(ids, action);
  if (action === "delete" && done.ok) {
    for (const competitor of company.competitors) {
      if (competitor.monitor_id && ids.includes(competitor.monitor_id)) {
        competitor.monitor_id = null;
        competitor.monitor_run_id = null;
      }
    }
    for (const topic of company.topics ?? []) if (topic.monitor_id && ids.includes(topic.monitor_id)) topic.monitor_id = null;
    store.saveCompany(company);
  }
  return done.ok ? done.value : 0;
}

/**
 * One check of the tracked competitors' pricing pages. With `only`, just those competitors are read: the ones a
 * monitor flagged, or that nothing watches. Saves the company.
 */
export async function watchCompetitors(ctx: IngestContext & { watch: WatchLike; now: Date; only?: Set<string> | null }): Promise<WatchOutcome> {
  const { company, store, watch, now } = ctx;
  const tracked = company.competitors.filter((competitor) => competitor.status === "tracked" && competitor.pricing_url);
  const targets = ctx.only ? tracked.filter((competitor) => ctx.only!.has(competitor.competitor_id)) : tracked;
  const outcome: WatchOutcome = { read: 0, failed: 0, changes: [], gone: [], detail: "" };
  if (tracked.length === 0) return { ...outcome, detail: "No competitor has a pricing page to read." };
  if (targets.length === 0) return { ...outcome, detail: "No monitor saw a pricing page change: nothing to read again." };

  const readings = await watch.readPrices(targets.map((competitor) => competitor.pricing_url!));
  const at = now.toISOString();
  // Competitors the live reader has read before. For the others this check sets the baseline.
  const readBefore = new Set(
    store
      .of(company.company_id, "competitor_price")
      .filter((record) => record.source.type !== "block_b" && record.source.type !== "keenable_time_machine" && !record.dedupe_key?.startsWith("tm:"))
      .map((record) => record.data.competitor_id),
  );
  for (const [i, competitor] of targets.entries()) {
    const reading = readings[i];
    competitor.last_checked_at = at;
    if (!reading || !reading.ok) {
      outcome.failed += 1;
      competitor.failures += 1;
      if (reading?.gone || competitor.failures >= GONE_AFTER) {
        competitor.status = "gone";
        outcome.gone.push(competitor.name);
        // Nothing left to watch: the monitor on its page stops running.
        if (competitor.monitor_id) void watch.monitors?.set([competitor.monitor_id], "pause").catch(() => undefined);
        store.append(company.company_id, {
          kind: "competitor_gone",
          at,
          agent: "scout",
          source: { type: "keenable_fetch", url: competitor.pricing_url! },
          data: { competitor_id: competitor.competitor_id, name: competitor.name, url: competitor.url, reason: reading?.error ?? "The pricing page could not be read." },
        });
      }
      continue;
    }
    competitor.failures = 0;
    const tiers = toTierReadings(reading.plans, reading.content);
    if (tiers.length === 0) {
      outcome.failed += 1;
      continue;
    }
    outcome.read += 1;
    const { change } = ingestReading(ctx, competitor, {
      tiers,
      page_url: reading.url,
      at,
      source: { type: company.mode === "demo" ? "demo" : "keenable_fetch", url: reading.url },
      agent: "scout",
      announce: true,
      baseline: !readBefore.has(competitor.competitor_id),
    });
    if (change) outcome.changes.push(change);
  }
  store.saveCompany(company);
  outcome.detail =
    `Read ${outcome.read} of ${targets.length} pricing pages` +
    (outcome.changes.length ? `; ${outcome.changes.length} price change${outcome.changes.length === 1 ? "" : "s"}` : "; no price changes") +
    (outcome.gone.length ? `; gone: ${outcome.gone.join(", ")}` : "") +
    ".";
  return outcome;
}
