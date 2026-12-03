import type { DecisionMetrics, LandingContent } from "@/app/types";

// Conservative assumptions for the floor check; Creem works out the real tax and fee.
export const VAT_ASSUMPTION = 0.255; // Finland's standard rate
const FEE_RATE = 0.039;
const FEE_FIXED = 0.4;

/** What the founder keeps of a tax-inclusive price. */
export function netOf(price: number): number {
  return price / (1 + VAT_ASSUMPTION) - price * FEE_RATE - FEE_FIXED;
}

export function grossFor(net: number): number {
  return (net + FEE_FIXED) / (1 / (1 + VAT_ASSUMPTION) - FEE_RATE);
}

export function checkPricing({ tiers, currency }: LandingContent, metrics: DecisionMetrics): string[] {
  const problems: string[] = [];
  if (currency !== "EUR" && currency !== "USD") problems.push(`Creem sells in EUR or USD, not ${currency}`);
  if (tiers.length < 1 || tiers.length > 3) problems.push(`Expected 1 to 3 tiers, got ${tiers.length}`);
  if (new Set(tiers.map((t) => t.name.trim().toLowerCase())).size !== tiers.length) {
    problems.push("Tier names must be unique");
  }
  const floor = metrics.price_floor;
  if (floor !== null && metrics.currency !== currency) {
    problems.push(`Prices are in ${currency} but the price floor is in ${metrics.currency}`);
  }
  for (const tier of tiers) {
    if (!Number.isFinite(tier.price) || tier.price < 1) {
      problems.push(`${tier.name}: price must be at least 1 ${currency}`);
      continue;
    }
    if (floor === null) continue;
    const required = floor * (tier.billing_period === "yearly" ? 12 : 1);
    const net = netOf(tier.price);
    if (net < required) {
      problems.push(
        `${tier.name}: ${currency} ${tier.price} leaves ${net.toFixed(2)} after VAT and fees, below the floor of ${required.toFixed(2)}`,
      );
    }
  }
  return problems;
}
