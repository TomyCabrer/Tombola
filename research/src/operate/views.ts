import type { ProgressView } from "../progress";
import type {
  Company,
  CompetitorView,
  FeedEvent,
  ImpactEntry,
  ImpactReport,
  MarketPrices,
  OperateSnapshot,
  PlanView,
  Proposal,
  RecordOf,
  SalesReport,
  SalesSummary,
  SalesWindow,
  SignalsReport,
  SignalView,
  TimelineMarker,
  TimelineRecord,
  TimelineSeries,
  TopicView,
  WatchArea,
} from "./contracts";
import { DAY_MS, dayOf, feeOn, floorWithFees, marketPrices, round2 } from "./money";
import { ofKind } from "./store";

/**
 * What the log says at a moment: the snapshot the dashboard polls, the series
 * its charts draw, the sales report and the before/after of every price move.
 *
 * Pure functions of a company and its records. Asked for a past moment they
 * are given the records up to it, which is all "freezing" a past state is.
 */

export interface ViewOptions {
  /** Fewest verified competitor prices for a market median to be stated (block B's `rubric.minPricePoints`). */
  minPricePoints: number;
}

// ---------------------------------------------------------------------------
// Competitors and the market
// ---------------------------------------------------------------------------

export interface PriceState {
  /** The latest reading of the competitor's page, whatever it shows. */
  reading: RecordOf<"competitor_price"> | null;
  /** The latest reading with a watched price that can be compared. */
  comparable: RecordOf<"competitor_price"> | null;
  /** The comparable reading before that one that showed a different price. */
  previous: RecordOf<"competitor_price"> | null;
}

/** Each competitor's readings boiled down, from records sorted oldest first. */
export function competitorStates(records: TimelineRecord[]): Map<string, PriceState> {
  const states = new Map<string, PriceState>();
  for (const record of ofKind(records, "competitor_price")) {
    const state = states.get(record.data.competitor_id) ?? { reading: null, comparable: null, previous: null };
    state.reading = record;
    if (record.data.watched_price !== null && !record.data.needs_review) {
      // A baseline starts the competitor's history over: what came before was read another way.
      if (record.data.baseline) state.previous = null;
      else if (state.comparable && state.comparable.data.watched_price !== record.data.watched_price) state.previous = state.comparable;
      state.comparable = record;
    }
    states.set(record.data.competitor_id, state);
  }
  return states;
}

/** The spread of the watched prices of the competitors still tracked. Substitutes are left out, as block B does. */
export function marketOf(company: Company, states: Map<string, PriceState>, options: ViewOptions): MarketPrices | null {
  const values: number[] = [];
  for (const competitor of company.competitors) {
    if (competitor.status !== "tracked" || competitor.overlap === "substitute") continue;
    const price = states.get(competitor.competitor_id)?.comparable?.data.watched_price;
    if (price !== null && price !== undefined) values.push(price);
  }
  return marketPrices(values, options.minPricePoints);
}

/** The latest price of each product, from records sorted oldest first. */
export function ownPrices(records: TimelineRecord[]): Map<string, RecordOf<"own_price">> {
  const prices = new Map<string, RecordOf<"own_price">>();
  for (const record of ofKind(records, "own_price")) prices.set(record.data.product_id, record);
  return prices;
}

export const primaryOf = (company: Company) => company.creem.products.find((product) => product.primary) ?? company.creem.products[0] ?? null;

/** Every change of a competitor's watched price, read off its readings: live ones and ones filled in from past copies alike. */
export function competitorChanges(company: Company, records: TimelineRecord[]): TimelineMarker[] {
  const last = new Map<string, number>();
  const markers: TimelineMarker[] = [];
  for (const record of ofKind(records, "competitor_price")) {
    const { competitor_id, watched_price, needs_review, baseline } = record.data;
    if (watched_price === null || needs_review) continue;
    const before = last.get(competitor_id);
    last.set(competitor_id, watched_price);
    if (before === undefined || baseline || Math.abs(watched_price - before) / before < 0.005) continue;
    const name = company.competitors.find((c) => c.competitor_id === competitor_id)?.name ?? competitor_id;
    markers.push({
      at: record.at,
      kind: "competitor_change",
      label: `${name} ${watched_price > before ? "raised" : "cut"} its price: ${before} → ${watched_price} ${company.currency}`,
      competitor_id,
      from: before,
      to: watched_price,
    });
  }
  return markers;
}

export function markersOf(company: Company, records: TimelineRecord[]): TimelineMarker[] {
  const markers = competitorChanges(company, records);
  for (const record of records) {
    if (record.kind === "own_price" && record.data.by !== "initial" && record.data.product_id === primaryOf(company)?.product_id) {
      markers.push({
        at: record.at,
        kind: "own_price",
        label: `Our price: ${record.data.previous_price ?? "?"} → ${record.data.price} ${record.data.currency}`,
        competitor_id: null,
        from: record.data.previous_price,
        to: record.data.price,
      });
    } else if (record.kind === "competitor_appeared" || record.kind === "competitor_gone") {
      markers.push({
        at: record.at,
        kind: record.kind,
        label: record.kind === "competitor_appeared" ? `New competitor: ${record.data.name}` : `${record.data.name} is gone`,
        competitor_id: record.data.competitor_id,
        from: null,
        to: null,
      });
    }
  }
  return markers.sort((a, b) => a.at.localeCompare(b.at));
}

// ---------------------------------------------------------------------------
// Sales
// ---------------------------------------------------------------------------

const emptyWindow = (): SalesWindow => ({ orders: 0, renewals: 0, gross: 0, net_estimate: 0, refunds: 0 });

/** The sales in (from, to]. */
export function windowOf(records: TimelineRecord[], from: string, to: string): SalesWindow {
  const window = emptyWindow();
  let fees = 0;
  for (const record of records) {
    if (record.at <= from || record.at > to) continue;
    if (record.kind === "sale") {
      if (record.data.first) window.orders += 1;
      else window.renewals += 1;
      window.gross += record.data.amount;
      fees += feeOn(record.data.amount);
    } else if (record.kind === "refund") {
      window.refunds += record.data.amount;
    }
  }
  window.gross = round2(window.gross);
  window.refunds = round2(window.refunds);
  window.net_estimate = round2(window.gross - fees - window.refunds);
  return window;
}

const ACTIVE = new Set(["active", "trialing", "scheduled_cancel", "past_due"]);

export function summarizeSales(company: Company, records: TimelineRecord[], now: Date): SalesSummary {
  const iso = (ms: number) => new Date(ms).toISOString();
  const at = now.getTime();
  const to = now.toISOString();
  const last7 = windowOf(records, iso(at - 7 * DAY_MS), to);
  const before7 = windowOf(records, iso(at - 14 * DAY_MS), iso(at - 7 * DAY_MS));

  // A subscription is counted from its payments; a status record from Creem overrides that.
  const subscriptions = new Map<string, { status: string; amount: number; product_id: string }>();
  for (const record of records) {
    if (record.kind === "sale" && record.data.subscription_id) {
      const known = subscriptions.get(record.data.subscription_id);
      subscriptions.set(record.data.subscription_id, { status: known?.status ?? "active", amount: record.data.amount, product_id: record.data.product_id });
    } else if (record.kind === "subscription") {
      const known = subscriptions.get(record.data.subscription_id);
      subscriptions.set(record.data.subscription_id, { status: record.data.status, amount: known?.amount ?? 0, product_id: record.data.product_id });
    }
  }
  let active = 0;
  let mrr = 0;
  for (const subscription of subscriptions.values()) {
    if (!ACTIVE.has(subscription.status)) continue;
    active += 1;
    const yearly = company.creem.products.find((product) => product.product_id === subscription.product_id)?.billing_period === "yearly";
    mrr += yearly ? subscription.amount / 12 : subscription.amount;
  }
  return {
    today: windowOf(records, `${dayOf(now)}T00:00:00.000Z`, to),
    last_7d: last7,
    last_30d: windowOf(records, iso(at - 30 * DAY_MS), to),
    active_subscriptions: active,
    mrr: round2(mrr),
    orders_per_day_7d: round2(last7.orders / 7),
    trend_pct: before7.orders > 0 ? round2((last7.orders - before7.orders) / before7.orders) : null,
  };
}

/** First sales of `productId` in [from, to). */
export function ordersBetween(records: TimelineRecord[], productId: string | null, from: number, to: number): { orders: number; revenue: number; new_revenue: number } {
  let orders = 0;
  let revenue = 0;
  let newRevenue = 0;
  for (const record of records) {
    if (record.kind !== "sale" || (productId !== null && record.data.product_id !== productId)) continue;
    const at = Date.parse(record.at);
    if (at < from || at >= to) continue;
    if (record.data.first) {
      orders += 1;
      newRevenue += record.data.amount;
    }
    revenue += record.data.amount;
  }
  return { orders, revenue: round2(revenue), new_revenue: round2(newRevenue) };
}

export function buildSalesReport(company: Company, records: TimelineRecord[], from: Date, to: Date, now: Date): SalesReport {
  const days: SalesReport["days"] = [];
  for (let start = Date.parse(`${dayOf(from)}T00:00:00.000Z`); start <= to.getTime(); start += DAY_MS) {
    const end = Math.min(start + DAY_MS, to.getTime());
    // windowOf takes (from, to]; a day runs [00:00, 24:00), so both ends step back one millisecond.
    days.push({ day: dayOf(new Date(start)), ...windowOf(records, new Date(start - 1).toISOString(), new Date(end - 1).toISOString()) });
  }
  const primary = primaryOf(company);
  const changes = primary ? ofKind(records, "own_price").filter((record) => record.data.product_id === primary.product_id) : [];
  const by_price = changes.map((change, i) => {
    const start = Date.parse(change.at);
    const next = changes[i + 1];
    const end = next ? Date.parse(next.at) : now.getTime();
    const span = Math.max((end - start) / DAY_MS, 1 / 24);
    const sold = ordersBetween(records, primary!.product_id, start, end);
    return {
      price: change.data.price,
      from: change.at,
      to: next?.at ?? null,
      days: round2(span),
      orders: sold.orders,
      orders_per_day: round2(sold.orders / span),
      revenue_per_day: round2(sold.revenue / span),
      new_revenue_per_day: round2(sold.new_revenue / span),
    };
  });
  return {
    schema_version: "operate-sales/v1",
    company_id: company.company_id,
    currency: company.currency,
    from: from.toISOString(),
    to: to.toISOString(),
    days,
    totals: windowOf(records, new Date(from.getTime() - 1).toISOString(), to.toISOString()),
    by_price,
    summary: summarizeSales(company, records, now),
  };
}

// ---------------------------------------------------------------------------
// Proposals and the feed
// ---------------------------------------------------------------------------

/** Each proposal as it last stood, open ones first, then newest first. */
export function proposalsOf(records: TimelineRecord[]): Proposal[] {
  const latest = new Map<string, Proposal>();
  for (const record of ofKind(records, "proposal")) latest.set(record.data.proposal_id, record.data);
  return [...latest.values()].sort((a, b) => Number(b.status === "proposed") - Number(a.status === "proposed") || b.updated_at.localeCompare(a.updated_at));
}

const pct = (value: number) => `${value > 0 ? "+" : ""}${Math.round(value * 1000) / 10}%`;

export function feedOf(company: Company, records: TimelineRecord[], limit = 30): FeedEvent[] {
  const events: FeedEvent[] = [];
  const salesByDay = new Map<string, { count: number; gross: number; at: string }>();
  const add = (record: TimelineRecord, title: string, detail: string | null = null) =>
    events.push({ id: record.id, at: record.at, kind: record.kind, agent: record.agent, title, detail, url: record.source.url ?? null });

  for (const record of records) {
    switch (record.kind) {
      case "competitor_change": {
        const d = record.data;
        add(record, `${d.name} ${d.to > d.from ? "raised" : "cut"} ${d.tier}: ${d.from} → ${d.to} ${d.currency} (${pct(d.pct)})`);
        break;
      }
      case "competitor_appeared":
        add(record, `New competitor: ${record.data.name}`, record.data.reason);
        break;
      case "competitor_gone":
        add(record, `${record.data.name} looks gone`, record.data.reason);
        break;
      case "market_signal":
        add(record, record.data.title, record.data.summary);
        break;
      case "own_price": {
        const d = record.data;
        if (d.by === "initial") break;
        const who = { founder: "approved by the founder", auto: "applied automatically", revert: "reverted", external: "changed in Creem" }[d.by];
        const kept = d.subscriptions_on_older_prices ? ` ${d.subscriptions_on_older_prices} subscriber(s) keep the old price.` : "";
        add(record, `Our price: ${d.previous_price ?? "?"} → ${d.price} ${d.currency}`, `New price version in Creem, ${who}.${kept}`);
        break;
      }
      case "proposal": {
        const d = record.data;
        if (d.status === "proposed") add(record, `Proposed price: ${d.current_price} → ${d.proposed_price} ${d.currency} (${pct(d.change_pct)})`, d.rules[0]?.reason ?? null);
        else if (d.status === "rejected") add(record, `Proposal rejected: ${d.current_price} → ${d.proposed_price} ${d.currency}`);
        else if (d.status === "failed") add(record, "Price change failed", d.error);
        break;
      }
      case "sale": {
        const day = dayOf(record.at);
        const rollup = salesByDay.get(day) ?? { count: 0, gross: 0, at: record.at };
        salesByDay.set(day, { count: rollup.count + 1, gross: rollup.gross + record.data.amount, at: record.at });
        break;
      }
      case "refund":
        add(record, `Refund: ${record.data.amount} ${record.data.currency}`);
        break;
      case "subscription":
        if (record.data.status === "canceled" || record.data.status === "scheduled_cancel") add(record, "A subscription was cancelled");
        break;
      case "note":
        add(record, record.data.text.length > 140 ? `${record.data.text.slice(0, 139)}…` : record.data.text, record.data.tags.join(", ") || null);
        break;
      default:
        break;
    }
  }
  for (const [day, rollup] of salesByDay) {
    events.push({
      id: `sales_${day}`,
      at: rollup.at,
      kind: "sale",
      agent: "analyst",
      title: `${rollup.count} payment${rollup.count === 1 ? "" : "s"} on ${day}: ${round2(rollup.gross)} ${company.currency}`,
      detail: null,
      url: null,
    });
  }
  return events.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
}

// ---------------------------------------------------------------------------
// The snapshot
// ---------------------------------------------------------------------------

/**
 * The company as the dashboard shows it. `records` are the records up to `at`, oldest first; pass the whole log
 * and the present for the live view, or a past moment and its records for that moment frozen.
 */
export function buildSnapshot(
  company: Company,
  records: TimelineRecord[],
  at: Date,
  options: ViewOptions & { frozen: boolean; progress?: ProgressView | null; plan?: PlanView },
): OperateSnapshot {
  const until = at.toISOString();
  const states = competitorStates(records);
  const market = marketOf(company, states, options);
  const own = ownPrices(records);
  const primary = primaryOf(company);
  const ourPrice = primary ? (own.get(primary.product_id)?.data.price ?? (options.frozen ? null : primary.price)) : null;
  const floor = floorWithFees(company.unit_cost, company.settings.target_margin);

  const competitors: CompetitorView[] = company.competitors
    .filter((competitor) => competitor.added_at <= until)
    .map((competitor) => {
      const state = states.get(competitor.competitor_id);
      const shown = state?.comparable ?? state?.reading ?? null;
      const price = state?.comparable?.data.watched_price ?? null;
      const previous = state?.previous?.data.watched_price ?? null;
      return {
        competitor_id: competitor.competitor_id,
        name: competitor.name,
        url: competitor.url,
        pricing_url: competitor.pricing_url,
        status: competitor.status,
        overlap: competitor.overlap,
        watched_tier: competitor.watched_tier,
        watched_price: price,
        previous_price: previous,
        change_pct: price !== null && previous !== null && previous > 0 ? round2((price - previous) / previous) : null,
        changed_at: previous !== null ? (state?.comparable?.at ?? null) : null,
        read_at: shown?.at ?? null,
        last_checked_at: options.frozen ? (state?.reading?.at ?? null) : competitor.last_checked_at,
        needs_review: state?.reading?.data.needs_review ?? false,
        monitored: Boolean(competitor.monitor_id) && company.settings.keenable_monitors === true && competitor.status === "tracked",
        tiers: state?.reading?.data.tiers ?? [],
        source: shown?.source ?? null,
      };
    });

  const proposals = proposalsOf(records);
  const { products, ...creem } = company.creem;
  return {
    schema_version: "operate-snapshot/v1",
    company_id: company.company_id,
    name: company.name,
    currency: company.currency,
    mode: company.mode,
    as_of: until,
    frozen: options.frozen,
    // Frozen before a product was on sale, the view does not show it.
    products: products
      .filter((product) => !options.frozen || own.has(product.product_id))
      .map((product) => {
        const record = own.get(product.product_id);
        return { ...product, price: record?.data.price ?? product.price, price_since: record?.at ?? null };
      }),
    market: {
      prices: market,
      our_price: ourPrice,
      our_position_pct: market && ourPrice !== null ? round2((ourPrice - market.median) / market.median) : null,
      floor,
      target: market ? round2(market.median * (1 + company.settings.position_pct)) : null,
    },
    competitors,
    sales: summarizeSales(company, records, at),
    proposals: [...proposals.filter((p) => p.status === "proposed"), ...proposals.filter((p) => p.status !== "proposed").slice(0, 5)],
    events: feedOf(company, records),
    topics: topicViews(company, records),
    signals: signalViews(records, { limit: 20 }),
    jobs: company.jobs,
    progress: options.progress ?? null,
    settings: company.settings,
    capabilities: company.capabilities,
    plan: options.plan ?? { offered: false, required: false, status: company.plan?.status ?? "none", price: null, currency: null, checkout_url: null, since: company.plan?.since ?? null },
    creem,
    landing: company.landing,
  };
}

// ---------------------------------------------------------------------------
// The series and the before/after
// ---------------------------------------------------------------------------

export function buildTimeline(company: Company, records: TimelineRecord[], from: Date, to: Date, options: ViewOptions): TimelineSeries {
  const primary = primaryOf(company);
  const tracked = company.competitors.filter((competitor) => competitor.status === "tracked" && competitor.overlap !== "substitute");
  const series: TimelineSeries = {
    schema_version: "operate-timeline/v1",
    company_id: company.company_id,
    currency: company.currency,
    from: from.toISOString(),
    to: to.toISOString(),
    days: [],
    our_price: [],
    market_median: [],
    competitors: tracked.map((competitor) => ({ competitor_id: competitor.competitor_id, name: competitor.name, prices: [] })),
    orders: [],
    revenue: [],
    markers: [
      ...markersOf(company, records),
      ...signalsOf(records).map((record): TimelineMarker => ({ at: record.at, kind: "signal", label: record.data.title, competitor_id: null, from: null, to: null, url: record.data.url, topic_id: record.data.topic_id ?? null })),
    ]
      .filter((marker) => marker.at >= from.toISOString() && marker.at <= to.toISOString())
      .sort((a, b) => a.at.localeCompare(b.at)),
  };
  // Records are sorted, so one pass keeps the state as the days go by.
  let cursor = 0;
  const seen: TimelineRecord[] = [];
  for (let start = Date.parse(`${dayOf(from)}T00:00:00.000Z`); start <= to.getTime(); start += DAY_MS) {
    const end = new Date(Math.min(start + DAY_MS, to.getTime() + 1)).toISOString();
    while (cursor < records.length && records[cursor]!.at < end) seen.push(records[cursor++]!);
    const states = competitorStates(seen);
    const sold = ordersBetween(seen, null, start, start + DAY_MS);
    series.days.push(dayOf(new Date(start)));
    series.our_price.push(primary ? (ownPrices(seen).get(primary.product_id)?.data.price ?? null) : null);
    series.market_median.push(marketOf(company, states, options)?.median ?? null);
    for (const line of series.competitors) line.prices.push(states.get(line.competitor_id)?.comparable?.data.watched_price ?? null);
    series.orders.push(sold.orders);
    series.revenue.push(sold.revenue);
  }
  return series;
}

/** Fewest first sales in the two windows together for a difference to be worth reading. */
const MIN_ORDERS_TO_READ = 8;

export function buildImpact(company: Company, records: TimelineRecord[], now: Date, windowDays: number, options: ViewOptions): ImpactReport {
  const primary = primaryOf(company);
  const markers = markersOf(company, records);
  const positionAt = (at: number): number | null => {
    const until = new Date(at).toISOString();
    const upTo = records.filter((record) => record.at <= until);
    const market = marketOf(company, competitorStates(upTo), options);
    const price = primary ? ownPrices(upTo).get(primary.product_id)?.data.price : undefined;
    return market && price !== undefined ? round2((price - market.median) / market.median) : null;
  };
  // A window never reaches across one of our own price changes, so each side measures sales at one price.
  const ownChanges = markers.filter((marker) => marker.kind === "own_price").map((marker) => Date.parse(marker.at));
  const entries: ImpactEntry[] = [];
  for (const marker of markers) {
    if (marker.kind !== "own_price" && marker.kind !== "competitor_change") continue;
    const t0 = Date.parse(marker.at);
    const span = windowDays * DAY_MS;
    const beforeStart = Math.max(t0 - span, ...ownChanges.filter((at) => at < t0));
    const afterEnd = Math.min(t0 + span, now.getTime(), ...ownChanges.filter((at) => at > t0));
    const side = (from: number, to: number, position: number | null) => {
      const days = Math.max((to - from) / DAY_MS, 0);
      const sold = ordersBetween(records, primary?.product_id ?? null, from, to);
      return {
        days: round2(days),
        orders: sold.orders,
        orders_per_day: days > 0 ? round2(sold.orders / days) : 0,
        new_revenue_per_day: days > 0 ? round2(sold.new_revenue / days) : 0,
        our_position_pct: position,
      };
    };
    const before = side(beforeStart, t0, positionAt(t0 - 1));
    const after = side(t0, afterEnd, positionAt(afterEnd));
    const change = (a: number, b: number) => (a > 0 ? round2((b - a) / a) : null);
    const comparable = after.days >= 1 && before.days >= 1;
    const orders_change_pct = comparable ? change(before.orders_per_day, after.orders_per_day) : null;
    const revenue_change_pct = comparable ? change(before.new_revenue_per_day, after.new_revenue_per_day) : null;
    const confidence = before.orders + after.orders >= MIN_ORDERS_TO_READ && after.days >= Math.min(3, windowDays) ? "ok" : "low";
    const followed_by = markers.filter(
      (other) =>
        other.at > marker.at &&
        Date.parse(other.at) <= t0 + 14 * DAY_MS &&
        (marker.kind === "own_price" ? other.kind === "competitor_change" : other.kind === "own_price"),
    );
    const read =
      orders_change_pct === null
        ? "Too little time has passed to compare sales."
        : `New customers per day went from ${before.orders_per_day} to ${after.orders_per_day} (${pct(orders_change_pct)})` +
          (revenue_change_pct === null ? "." : ` and what they paid per day from ${before.new_revenue_per_day} to ${after.new_revenue_per_day} ${company.currency} (${pct(revenue_change_pct)}).`) +
          ` Compared: ${before.days} days before, ${after.days} after.`;
    entries.push({
      marker,
      window_days: windowDays,
      before,
      after,
      orders_change_pct,
      revenue_change_pct,
      confidence,
      followed_by,
      summary: `${marker.label}. ${read}${confidence === "low" && orders_change_pct !== null ? " Few sales in these windows: read it as a hint, not a result." : ""}`,
    });
  }
  return { schema_version: "operate-impact/v1", company_id: company.company_id, currency: company.currency, entries: entries.reverse().slice(0, 30) };
}

// ---------------------------------------------------------------------------
// The market watch: topics and what was found under them
// ---------------------------------------------------------------------------

/** Signals found under a topic. A monitor's note about a competitor's pricing page is not one. */
export function signalsOf(records: TimelineRecord[]): Array<RecordOf<"market_signal">> {
  return records.filter((record): record is RecordOf<"market_signal"> => record.kind === "market_signal" && Boolean(record.data.topic_id));
}

const HINTS: Record<WatchArea, SignalView["hint"]> = {
  costs: "check_unit_cost",
  supply: "look_at_suppliers",
  competitors: "recheck_competitors",
  demand: "watch_demand",
  rules: "check_rules",
};

const viewOf = (record: RecordOf<"market_signal">): SignalView => ({
  id: record.id,
  at: record.at,
  topic_id: record.data.topic_id ?? null,
  area: record.data.area ?? null,
  title: record.data.title,
  url: record.data.url,
  summary: record.data.summary,
  importance: record.data.importance ?? null,
  source: record.source.type,
  hint: record.data.area ? HINTS[record.data.area] : null,
});

export function topicViews(company: Company, records: TimelineRecord[]): TopicView[] {
  const signals = signalsOf(records);
  return (company.topics ?? []).map((topic) => {
    const own = signals.filter((signal) => signal.data.topic_id === topic.topic_id);
    return {
      topic_id: topic.topic_id,
      query: topic.query,
      area: topic.area,
      why: topic.why,
      added_by: topic.added_by,
      added_at: topic.added_at,
      status: topic.status,
      monitored: Boolean(topic.monitor_id) && company.settings.keenable_monitors === true && topic.status === "active",
      signals: own.length,
      last_signal_at: own.reduce<string | null>((latest, signal) => (latest === null || signal.at > latest ? signal.at : latest), null),
    };
  });
}

/** Newest first. */
export function signalViews(records: TimelineRecord[], filter: { topic_id?: string; area?: string; since?: string; limit?: number } = {}): SignalView[] {
  return signalsOf(records)
    .filter((record) => (!filter.topic_id || record.data.topic_id === filter.topic_id) && (!filter.area || record.data.area === filter.area) && (!filter.since || record.at >= filter.since))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, filter.limit ?? 200)
    .map(viewOf);
}

export function buildSignals(company: Company, records: TimelineRecord[], filter: Parameters<typeof signalViews>[1] = {}): SignalsReport {
  return { schema_version: "operate-signals/v1", company_id: company.company_id, topics: topicViews(company, records), signals: signalViews(records, filter) };
}
