import { randomUUID } from "node:crypto";
import type { Company, MarketPrices, PricingMetrics, PricingRule, Product, Proposal, ProposalRule, Settings, TimelineRecord } from "./contracts";
import { CreemError, type CreemLike, cents, fromCents } from "./creem";
import { DAY_MS, floorWithFees, round2, roundPrice } from "./money";
import type { OperateStore } from "./store";
import { type ViewOptions, competitorStates, marketOf, ordersBetween, ownPrices, proposalsOf } from "./views";

/**
 * The pricer: decides whether the price should move, and moves it in Creem.
 *
 * `evaluatePrice` is rules in code over numbers the log holds; no model picks
 * a price. A change becomes a proposal. In "approve" mode it waits for the
 * founder; in "auto" mode it is applied at once, and only because it is
 * already inside the limits the founder set.
 */

/** The price is left alone while it is within this share of where the rules want it. */
const MARKET_GAP = 0.05;
/** A change smaller than this is not worth a new price version. */
const MIN_CHANGE = 0.02;
/** Sales per day must move this much, on at least `MIN_ORDERS` first sales, to count as a change in demand. */
const DEMAND_SHIFT = 0.3;
const MIN_ORDERS = 8;
/** Days of sales looked at on each side of the last price change. */
const DEMAND_DAYS = 7;
/** A rejected price is not proposed again for this long. */
const REJECTED_FOR_DAYS = 7;

export interface PricingInput {
  now: Date;
  price: number;
  currency: string;
  floor: number | null;
  market: MarketPrices | null;
  settings: Settings;
  /** The last change of this product's price, if it ever changed. */
  lastChange: { at: Date; from: number | null; to: number } | null;
  /** First sales since the last change and in as many days before it. null: no change to measure against. */
  demand: { recent: { days: number; orders: number }; before: { days: number; orders: number } } | null;
  /** Direct competitors whose watched price fell under ours since our price last changed. */
  undercutBy: Array<{ name: string; price: number; was: number; source: string | null }>;
  /** Pages the market figures rest on. */
  marketSources: string[];
}

export interface Evaluation {
  /** The price the rules ask for, after the guardrails. null: leave the price as it is. */
  proposed: number | null;
  rules: ProposalRule[];
  metrics: PricingMetrics;
  guardrails_applied: string[];
  /** Why nothing is proposed, when a rule fired but the limits stopped it. */
  held: string | null;
}

const perDay = (side: { days: number; orders: number }) => (side.days > 0 ? side.orders / side.days : 0);

export function evaluatePrice(input: PricingInput): Evaluation {
  const { price, floor, market, settings, lastChange, demand, now } = input;
  const target = market ? round2(market.median * (1 + settings.position_pct)) : null;
  const metrics: PricingMetrics = {
    floor,
    market,
    target,
    orders_per_day_recent: demand ? round2(perDay(demand.recent)) : null,
    orders_per_day_before: demand ? round2(perDay(demand.before)) : null,
  };
  const step = price * settings.guardrails.max_step_pct;
  const fired: Array<{ rule: PricingRule; desired: number; reason: string; sources: string[] }> = [];

  if (floor !== null && price < floor) {
    fired.push({
      rule: "floor",
      desired: Math.ceil(floor),
      reason: `The price of ${price} is under the floor of ${floor}: the lowest price that keeps a ${Math.round(settings.target_margin * 100)}% margin after the unit cost and Creem's fee.`,
      sources: [],
    });
  }

  const enoughOrders = demand !== null && demand.recent.orders + demand.before.orders >= MIN_ORDERS && demand.recent.days >= 3;
  if (enoughOrders && lastChange && lastChange.from !== null && lastChange.to > lastChange.from) {
    const recent = perDay(demand.recent);
    const before = perDay(demand.before);
    if (before > 0 && recent < before * (1 - DEMAND_SHIFT)) {
      fired.push({
        rule: "demand_drop_after_raise",
        desired: price - (lastChange.to - lastChange.from) / 2,
        reason: `Since the price went from ${lastChange.from} to ${lastChange.to}, new customers per day fell from ${round2(before)} to ${round2(recent)}. Taking back half of the raise.`,
        sources: [],
      });
    }
  }

  if (target !== null && market) {
    const gap = (target - price) / price;
    if (Math.abs(gap) >= MARKET_GAP) {
      const place = settings.position_pct === 0 ? "at" : `${Math.abs(Math.round(settings.position_pct * 100))}% ${settings.position_pct < 0 ? "under" : "over"}`;
      fired.push({
        rule: "market_moved",
        desired: target,
        reason: `The market median of ${market.count} comparable plans is ${market.median}. The price is set to sit ${place} it, which is ${target}; it is ${price}.`,
        sources: input.marketSources,
      });
    }
  }

  if (input.undercutBy.length > 0) {
    const lowest = [...input.undercutBy].sort((a, b) => a.price - b.price)[0]!;
    fired.push({
      rule: "undercut",
      desired: price - step / 2,
      reason: `${lowest.name} cut its comparable plan from ${lowest.was} to ${lowest.price}, under our ${price}.`,
      sources: input.undercutBy.flatMap((rival) => (rival.source ? [rival.source] : [])),
    });
  }

  if (enoughOrders && target !== null && price < target) {
    const recent = perDay(demand.recent);
    const before = perDay(demand.before);
    if (before > 0 && recent > before * (1 + DEMAND_SHIFT)) {
      fired.push({
        rule: "demand_strong",
        desired: Math.min(target, price + step / 2),
        reason: `New customers per day rose from ${round2(before)} to ${round2(recent)} and the price is still under its target of ${target}.`,
        sources: [],
      });
    }
  }

  const deciding = fired[0];
  if (!deciding) return { proposed: null, rules: [], metrics, guardrails_applied: [], held: null };

  // The first rule decides; the others are listed with it when they point the same way.
  const direction = Math.sign(deciding.desired - price);
  const rules = fired.filter((rule) => Math.sign(rule.desired - price) === direction).map(({ rule, reason, sources }) => ({ rule, reason, sources: [...new Set(sources)] }));
  const applied: string[] = [];
  let proposed = deciding.desired;

  if (deciding.rule !== "floor" && Math.abs(proposed - price) > step) {
    proposed = price + direction * step;
    applied.push(`One change moves the price at most ${Math.round(settings.guardrails.max_step_pct * 100)}%.`);
  }
  const lowest = Math.max(floor ?? 0, settings.guardrails.min_price ?? 0);
  if (proposed < lowest) {
    proposed = lowest;
    applied.push(`The price does not go under ${lowest} (${floor !== null && floor >= (settings.guardrails.min_price ?? 0) ? "the cost floor" : "the founder's minimum"}).`);
  }
  if (settings.guardrails.max_price !== null && proposed > settings.guardrails.max_price) {
    proposed = settings.guardrails.max_price;
    applied.push(`The price does not go over the founder's maximum of ${settings.guardrails.max_price}.`);
  }
  proposed = roundPrice(proposed);
  // Rounding must not carry the price past a limit.
  if (proposed < lowest) proposed = Math.ceil(lowest);
  if (settings.guardrails.max_price !== null && proposed > settings.guardrails.max_price) proposed = Math.floor(settings.guardrails.max_price);

  if (Math.abs(proposed - price) / price < MIN_CHANGE) {
    return { proposed: null, rules, metrics, guardrails_applied: applied, held: "The limits leave no change worth making." };
  }
  if (deciding.rule !== "floor" && lastChange) {
    const until = lastChange.at.getTime() + settings.guardrails.cooldown_hours * 3_600_000;
    if (now.getTime() < until) {
      return { proposed: null, rules, metrics, guardrails_applied: applied, held: `The price changed less than ${settings.guardrails.cooldown_hours} hours ago. The next change can come after ${new Date(until).toISOString()}.` };
    }
  }
  return { proposed, rules, metrics, guardrails_applied: applied, held: null };
}

/** The numbers the rules need for one product, read off the log. */
export function pricingInput(company: Company, product: Product, records: TimelineRecord[], now: Date, options: ViewOptions): PricingInput {
  const states = competitorStates(records);
  const market = marketOf(company, states, options);
  const changes = records.filter((record) => record.kind === "own_price" && record.data.product_id === product.product_id);
  const last = changes.at(-1);
  const lastChange = last && last.kind === "own_price" && last.data.by !== "initial" ? { at: new Date(last.at), from: last.data.previous_price, to: last.data.price } : null;
  const price = ownPrices(records).get(product.product_id)?.data.price ?? product.price;

  let demand: PricingInput["demand"] = null;
  if (lastChange) {
    const t0 = lastChange.at.getTime();
    const days = Math.min((now.getTime() - t0) / DAY_MS, DEMAND_DAYS);
    const previous = changes.at(-2);
    // The window before stops at the change before that one, so it measures one price only.
    const beforeFrom = Math.max(t0 - DEMAND_DAYS * DAY_MS, previous ? Date.parse(previous.at) : 0);
    demand = {
      recent: { days, orders: ordersBetween(records, product.product_id, t0, t0 + days * DAY_MS).orders },
      before: { days: (t0 - beforeFrom) / DAY_MS, orders: ordersBetween(records, product.product_id, beforeFrom, t0).orders },
    };
  }

  const since = lastChange?.at.toISOString() ?? "";
  const undercutBy: PricingInput["undercutBy"] = [];
  const marketSources: string[] = [];
  for (const competitor of company.competitors) {
    if (competitor.status !== "tracked" || competitor.overlap === "substitute") continue;
    const state = states.get(competitor.competitor_id);
    const now_ = state?.comparable;
    if (!now_ || now_.data.watched_price === null) continue;
    if (now_.source.url) marketSources.push(now_.source.url);
    const was = state.previous?.data.watched_price;
    if (competitor.overlap === "direct" && was !== null && was !== undefined && now_.at > since && was >= price && now_.data.watched_price < price) {
      undercutBy.push({ name: competitor.name, price: now_.data.watched_price, was, source: now_.source.url ?? null });
    }
  }
  return {
    now,
    price,
    currency: product.currency,
    floor: floorWithFees(company.unit_cost, company.settings.target_margin),
    market,
    settings: company.settings,
    lastChange,
    demand,
    undercutBy,
    marketSources,
  };
}

export interface PricingContext {
  company: Company;
  store: OperateStore;
  creem: CreemLike;
  now: Date;
  options: ViewOptions;
}

function record(ctx: PricingContext, proposal: Proposal): Proposal {
  ctx.store.append(ctx.company.company_id, { kind: "proposal", at: proposal.updated_at, agent: proposal.decided_by === "founder" ? "founder" : "pricer", source: { type: "agent" }, data: proposal });
  return proposal;
}

/** Makes a proposal and records it. An open proposal for the same product is closed as expired first. */
export function propose(ctx: PricingContext, product: Product, proposed: number, evaluation: Pick<Evaluation, "rules" | "metrics" | "guardrails_applied">): Proposal {
  const at = ctx.now.toISOString();
  for (const open of proposalsOf(ctx.store.records(ctx.company.company_id))) {
    if (open.status === "proposed" && open.product_id === product.product_id) record(ctx, { ...open, status: "expired", updated_at: at });
  }
  return record(ctx, {
    proposal_id: `prop_${randomUUID().slice(0, 8)}`,
    product_id: product.product_id,
    created_at: at,
    updated_at: at,
    status: "proposed",
    mode: ctx.company.settings.pricing_mode,
    current_price: product.price,
    proposed_price: proposed,
    currency: product.currency,
    change_pct: round2((proposed - product.price) / product.price),
    rules: evaluation.rules,
    metrics: evaluation.metrics,
    guardrails_applied: evaluation.guardrails_applied,
    decided_by: null,
    applied: null,
    error: null,
  });
}

export interface PricingOutcome {
  proposal: Proposal | null;
  /** Why there is no new proposal. */
  held: string | null;
  detail: string;
}

/** Runs the rules for the company's managed product. In "auto" mode a proposal is applied straight away. */
export async function runPricing(ctx: PricingContext): Promise<PricingOutcome> {
  const { company, store, now } = ctx;
  const product = company.creem.products.find((p) => p.primary);
  if (!product) return { proposal: null, held: "The company has no product to price.", detail: "No product to price." };
  const records = store.records(company.company_id);
  const evaluation = evaluatePrice(pricingInput(company, product, records, now, ctx.options));
  if (evaluation.proposed === null) return { proposal: null, held: evaluation.held, detail: evaluation.held ?? "The price stays as it is." };

  const proposals = proposalsOf(records).filter((p) => p.product_id === product.product_id);
  const open = proposals.find((p) => p.status === "proposed");
  if (open && open.proposed_price === evaluation.proposed && open.current_price === product.price) {
    return { proposal: open, held: null, detail: `The proposal of ${open.proposed_price} ${open.currency} is still waiting.` };
  }
  const refused = proposals.find(
    (p) => p.status === "rejected" && p.proposed_price === evaluation.proposed && now.getTime() - Date.parse(p.updated_at) < REJECTED_FOR_DAYS * DAY_MS,
  );
  if (refused) {
    const held = `A change to ${evaluation.proposed} ${product.currency} was rejected on ${refused.updated_at.slice(0, 10)} and is not proposed again for ${REJECTED_FOR_DAYS} days.`;
    return { proposal: null, held, detail: held };
  }

  let proposal = propose(ctx, product, evaluation.proposed, evaluation);
  if (company.settings.pricing_mode === "auto") proposal = await applyProposal(ctx, proposal, "auto");
  const verb = proposal.status === "applied" ? "Applied" : proposal.status === "failed" ? "Could not apply" : "Proposed";
  return { proposal, held: null, detail: `${verb} ${proposal.current_price} → ${proposal.proposed_price} ${proposal.currency} (${proposal.rules[0]?.rule}).` };
}

/**
 * Changes the price in Creem: a dry run first, then the write, guarded by the product's ETag so a price that
 * someone else changed in the meantime is never overwritten. Records the new price version.
 */
export async function applyProposal(ctx: PricingContext, proposal: Proposal, by: "founder" | "auto"): Promise<Proposal> {
  const { company, store, creem, now } = ctx;
  const product = company.creem.products.find((p) => p.product_id === proposal.product_id);
  const at = now.toISOString();
  const fail = (error: string) => record(ctx, { ...proposal, status: "failed", updated_at: at, decided_by: by, error });
  if (!product) return fail("The product is not one of the company's any more.");
  try {
    let { product: live, etag } = await creem.getProduct(product.product_id);
    if (fromCents(live.price) !== proposal.current_price) {
      return fail(`The price in Creem is ${fromCents(live.price)}, not the ${proposal.current_price} this proposal started from. Nothing was changed.`);
    }
    const target = cents(proposal.proposed_price);
    await creem.updatePrice(product.product_id, target, { dryRun: true });
    let written;
    try {
      written = await creem.updatePrice(product.product_id, target, { etag });
    } catch (error) {
      if (!(error instanceof CreemError) || error.status !== 412) throw error;
      // The product changed between the read and the write. Go on only if its price is still the one expected.
      ({ product: live, etag } = await creem.getProduct(product.product_id));
      if (fromCents(live.price) !== proposal.current_price) return fail("The price was changed in Creem while this one was being applied. Nothing was changed.");
      written = await creem.updatePrice(product.product_id, target, { etag });
    }
    const version = written.write?.price_version;
    const applied = {
      at,
      price_id: version?.new_price_id ?? null,
      previous_price_id: version?.previous_price_id ?? null,
      subscriptions_on_older_prices: version?.subscriptions_on_older_prices?.total ?? null,
    };
    store.append(company.company_id, {
      kind: "own_price",
      at,
      agent: by === "founder" ? "founder" : "pricer",
      source: { type: company.mode === "demo" ? "demo" : "creem_api", ref: applied.price_id ?? product.product_id },
      data: {
        product_id: product.product_id,
        price: proposal.proposed_price,
        currency: product.currency,
        previous_price: proposal.current_price,
        price_id: applied.price_id,
        previous_price_id: applied.previous_price_id,
        proposal_id: proposal.proposal_id,
        by,
        subscriptions_on_older_prices: applied.subscriptions_on_older_prices,
      },
    });
    product.price = proposal.proposed_price;
    if (written.product.product_url) product.buy_url = written.product.product_url;
    store.saveCompany(company);
    return record(ctx, { ...proposal, status: "applied", updated_at: at, decided_by: by, applied, error: null });
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}

/** Puts back the price an applied proposal replaced, as a new price version. Only the latest change can be reverted. */
export async function revertProposal(ctx: PricingContext, proposal: Proposal): Promise<Proposal> {
  const { company, store, creem, now } = ctx;
  const product = company.creem.products.find((p) => p.product_id === proposal.product_id);
  if (!product) throw new PricingError("The product is not one of the company's any more.");
  if (proposal.status !== "applied") throw new PricingError("Only an applied proposal can be reverted.");
  if (product.price !== proposal.proposed_price) throw new PricingError("The price has changed again since this proposal: only the latest change can be reverted.");
  const { etag } = await creem.getProduct(product.product_id);
  const written = await creem.updatePrice(product.product_id, cents(proposal.current_price), { etag });
  const version = written.write?.price_version;
  const at = now.toISOString();
  store.append(company.company_id, {
    kind: "own_price",
    at,
    agent: "founder",
    source: { type: company.mode === "demo" ? "demo" : "creem_api", ref: version?.new_price_id ?? product.product_id },
    data: {
      product_id: product.product_id,
      price: proposal.current_price,
      currency: product.currency,
      previous_price: proposal.proposed_price,
      price_id: version?.new_price_id ?? null,
      previous_price_id: version?.previous_price_id ?? null,
      proposal_id: proposal.proposal_id,
      by: "revert",
      subscriptions_on_older_prices: version?.subscriptions_on_older_prices?.total ?? null,
    },
  });
  product.price = proposal.current_price;
  store.saveCompany(company);
  return record(ctx, { ...proposal, status: "reverted", updated_at: at, decided_by: "founder" });
}

export function rejectProposal(ctx: PricingContext, proposal: Proposal): Proposal {
  if (proposal.status !== "proposed") throw new PricingError("Only an open proposal can be rejected.");
  return record(ctx, { ...proposal, status: "rejected", updated_at: ctx.now.toISOString(), decided_by: "founder" });
}

/** A request the state of the proposals does not allow. */
export class PricingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PricingError";
  }
}
