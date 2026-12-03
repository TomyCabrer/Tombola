import { CREEM_FEE, type MarketPrices, type TierReading } from "./contracts";

/**
 * The arithmetic the Operate step shares: currency comparison, per-month
 * prices, the market's spread and the price floor. Pure functions; the
 * exchange rates are block B's (`config.rubric.usdPer`).
 */

/** `value` in `to`, or null when either currency has no rate. Approximate: for comparing, never for showing as a fact. */
export function convert(value: number, from: string, to: string, usdPer: Record<string, number>): number | null {
  const a = from.trim().toUpperCase();
  const b = to.trim().toUpperCase();
  if (a === b) return value;
  const rateA = usdPer[a];
  const rateB = usdPer[b];
  return rateA && rateB ? (value * rateA) / rateB : null;
}

export const round2 = (value: number): number => Math.round(value * 100) / 100;

/** A price a founder would put on a page: whole units from 10 up, halves below. */
export function roundPrice(value: number): number {
  return value >= 10 ? Math.round(value) : Math.round(value * 2) / 2;
}

/** A plan's price per month, or null for a plan that is not billed by month or year. */
export function monthlyPrice(tier: Pick<TierReading, "price" | "billing_period">): number | null {
  if (tier.price === null) return null;
  if (tier.billing_period === "monthly") return tier.price;
  if (tier.billing_period === "yearly") return tier.price / 12;
  return null;
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** The spread of the market's prices, or null with fewer than `minPoints` of them. */
export function marketPrices(values: number[], minPoints: number): MarketPrices | null {
  if (values.length < Math.max(1, minPoints)) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return { count: sorted.length, min: round2(sorted[0]!), median: round2(median(sorted)!), max: round2(sorted.at(-1)!) };
}

/** Creem's fee on one payment. */
export const feeOn = (amount: number): number => amount * CREEM_FEE.pct + CREEM_FEE.fixed;

/**
 * The lowest price that still leaves `margin` after the unit cost and Creem's fee:
 * (p - fee(p) - cost) / p >= margin  =>  p >= (cost + fixed) / (1 - pct - margin).
 */
export function floorWithFees(unitCost: number | null, margin: number): number | null {
  if (unitCost === null) return null;
  const share = 1 - CREEM_FEE.pct - margin;
  return share > 0 ? round2((unitCost + CREEM_FEE.fixed) / share) : null;
}

/** A plan name without what differs between two readings of the same plan: brackets, billing notes, case. */
export function planKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/\(.*?\)/g, " ")
    .replace(/\b(billed|paid|billing)\s+(monthly|annually|yearly)\b/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * The plan on a page that `watched` names. Block B writes names like "Basic (billed monthly)" where the page
 * says "Basic", so names are compared without brackets and billing notes; of several, the one billed the way
 * the watched name says wins.
 */
export function matchTier(watched: string, tiers: TierReading[]): TierReading | null {
  const key = planKey(watched);
  if (!key) return null;
  const priced = tiers.filter((tier) => tier.verified && tier.price !== null && tier.price > 0);
  let candidates = priced.filter((tier) => planKey(tier.name) === key);
  if (candidates.length === 0) candidates = priced.filter((tier) => planKey(tier.name).startsWith(key) || key.startsWith(planKey(tier.name)));
  if (candidates.length === 0) return null;
  const period = /annual|year/i.test(watched) ? "yearly" : "monthly";
  return candidates.find((tier) => tier.billing_period === period) ?? candidates.find((tier) => monthlyPrice(tier) !== null) ?? null;
}

/** The cheapest paid monthly plan on a page: what is watched when nobody said which plan to watch. */
export function cheapestPaidTier(tiers: TierReading[]): TierReading | null {
  const paid = tiers.filter((tier) => tier.verified && tier.billing_period === "monthly" && tier.price !== null && tier.price > 0 && tier.currency);
  return paid.sort((a, b) => a.price! - b.price!)[0] ?? null;
}

/** The watched plan's price per month in `currency`, or null when the page does not give one that can be compared. */
export function watchedPrice(watched: string | null, tiers: TierReading[], currency: string, usdPer: Record<string, number>): number | null {
  if (!watched) return null;
  const tier = matchTier(watched, tiers);
  if (!tier || !tier.currency) return null;
  const monthly = monthlyPrice(tier);
  if (monthly === null) return null;
  const converted = convert(monthly, tier.currency, currency, usdPer);
  return converted === null ? null : round2(converted);
}

export const DAY_MS = 86_400_000;
/** The UTC day of a moment, `YYYY-MM-DD`. */
export const dayOf = (at: string | Date): string => (typeof at === "string" ? new Date(at) : at).toISOString().slice(0, 10);
