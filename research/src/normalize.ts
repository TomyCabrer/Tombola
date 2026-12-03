import type { Competitor, CompetitorTier, CustomerSize, PriceScenarios } from "./contracts";

/**
 * Competitor prices on one basis: what one customer pays a month.
 *
 * Vendors in the same market charge per user, per location or a flat fee, so
 * their list prices cannot be set next to each other as they stand. Here each
 * competitor's entry plan is worked out for a small, a typical and a large
 * team. The team sizes come from sourced facts about the target customer where
 * the research found any. Where it did not, they are an assumption, the result
 * says so, and no rule of the decision uses it.
 */

/** Units that mean "per person who uses it", in the languages of the markets seen so far. No trailing boundary: "users", "Mitarbeitern". */
const PER_HEAD =
  /(^|[^\p{L}])(user|employee|seat|staff|member|person|people|head|worker|mitarbeiter|benutzer|nutzer|användare|anställd|käyttäjä|työntekijä|utilisateur|salarié|usuario|empleado|medarbejder|bruker|ansatt)/iu;
/** Units that mean one price for the whole customer. */
const FLAT =
  /(^|[^\p{L}])(location|account|company|business|site|store|venue|restaurant|café|cafe|team|organisation|organization|workspace|standort|betrieb|filiale|toimipaikka|yritys|plats|företag|enhet|flat|month|year)/iu;

/** How a tier's price scales with the customer: with its headcount, or not at all. null when the unit is something else, such as usage. */
export function chargedPer(unit: string | null | undefined): "per_head" | "flat" | null {
  const text = unit?.trim() ?? "";
  if (!text) return "flat";
  if (PER_HEAD.test(text)) return "per_head";
  return FLAT.test(text) ? "flat" : null;
}

/** What `tier` costs a customer with `people` staff for a month, in the tier's own currency. */
export function monthlyCost(tier: CompetitorTier, people: number): { amount: number; charged: "per_head" | "flat" } | { reason: string } {
  if (tier.price === null || tier.price <= 0) return { reason: "no public price" };
  const months = tier.billing_period === "monthly" ? 1 : tier.billing_period === "yearly" ? 12 : null;
  if (months === null) return { reason: `its price is not per month or per year (${tier.billing_period})` };
  const charged = chargedPer(tier.unit);
  if (charged === null) return { reason: `its price is ${tier.unit?.trim()}, which a team size does not turn into a monthly bill` };
  const units = charged === "per_head" ? Math.max(people, tier.minimum_units ?? 0) : 1;
  return { amount: (tier.price * units + (tier.base_fee ?? 0)) / months, charged };
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;
const median = (sorted: number[]) => {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

/**
 * The team sizes to price for. Typical is the median of the sourced sizes; small and large are the ends of
 * the ranges the sources give. Where they give no range, half and one and a half times the typical size stand in.
 */
export function teamSizes(sizes: CustomerSize[], defaults: [number, number, number]): Pick<PriceScenarios, "team_sizes" | "basis" | "size_sources"> {
  const usable = sizes.filter((s) => s.people > 0);
  if (usable.length === 0) {
    return { team_sizes: { small: defaults[0], typical: defaults[1], large: defaults[2] }, basis: "assumed", size_sources: [] };
  }
  const typical = median(usable.map((s) => s.people).sort((a, b) => a - b));
  let small = Math.min(...usable.map((s) => (s.low && s.low > 0 ? s.low : s.people)));
  let large = Math.max(...usable.map((s) => (s.high && s.high > 0 ? s.high : s.people)));
  if (small >= typical) small = Math.max(1, typical / 2);
  if (large <= typical) large = typical * 1.5;
  return {
    team_sizes: { small: round1(small), typical: round1(typical), large: round1(large) },
    basis: "sourced",
    size_sources: [...new Set(usable.map((s) => s.source))],
  };
}

export interface ScenarioInput {
  competitors: Array<{
    competitor: Competitor;
    /** The plan the fact sheet names as comparable. Without one, the competitor's cheapest paid plan at the typical team is taken. */
    plan?: string | null;
  }>;
  sizes: CustomerSize[];
  defaultTeamSizes: [number, number, number];
  /** The currency every amount is given in. */
  currency: string;
  /** null when there is no exchange rate. */
  convert: (value: number, from: string, to: string) => number | null;
}

/** null when no competitor has a plan that can be priced for a team. */
export function priceScenarios(input: ScenarioInput): PriceScenarios | null {
  const sizes = teamSizes(input.sizes, input.defaultTeamSizes);
  const { small, typical, large } = sizes.team_sizes;
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

  const plans: PriceScenarios["plans"] = [];
  const notNormalized: PriceScenarios["not_normalized"] = [];
  for (const { competitor, plan } of input.competitors) {
    const priced = competitor.pricing.tiers.filter((tier) => tier.price !== null && tier.price > 0);
    if (priced.length === 0) continue;

    const costOf = (tier: CompetitorTier) => {
      const at = (people: number) => {
        const cost = monthlyCost(tier, people);
        if ("reason" in cost) return cost;
        if (!tier.currency) return { reason: "the page states no currency" };
        const converted = input.convert(cost.amount, tier.currency, input.currency);
        return converted === null ? { reason: `no exchange rate from ${tier.currency.trim().toUpperCase()} to ${input.currency}` } : { amount: converted, charged: cost.charged };
      };
      const [s, t, l] = [at(small), at(typical), at(large)];
      if ("reason" in s || "reason" in t || "reason" in l) return { tier, reason: "reason" in t ? t.reason : "reason" in s ? s.reason : (l as { reason: string }).reason };
      return { tier, charged: t.charged, monthly: { small: round2(s.amount), typical: round2(t.amount), large: round2(l.amount) } };
    };

    const costed = priced.map(costOf);
    const usable = costed.filter((c): c is Extract<typeof c, { monthly: unknown }> => "monthly" in c);
    const named = plan ? usable.find((c) => same(c.tier.name, plan)) : undefined;
    const chosen = named ?? usable.sort((a, b) => a.monthly.typical - b.monthly.typical)[0];
    if (!chosen) {
      const first = costed[0] as { tier: CompetitorTier; reason: string };
      notNormalized.push({ competitor: competitor.name, plan: first.tier.name, reason: first.reason });
      continue;
    }
    plans.push({ competitor: competitor.name, plan: chosen.tier.name, charged: chosen.charged, monthly: chosen.monthly });
  }
  if (plans.length === 0 && notNormalized.length === 0) return null;

  const atTypical = plans.map((p) => p.monthly.typical).sort((a, b) => a - b);
  return {
    ...sizes,
    currency: input.currency,
    plans,
    typical:
      atTypical.length >= 2 ? { count: atTypical.length, min: atTypical[0]!, median: round2(median(atTypical)), max: atTypical.at(-1)! } : null,
    not_normalized: notNormalized,
  };
}
