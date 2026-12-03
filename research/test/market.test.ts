import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultConfig } from "../src/config";
import { IdeaProfileSchema, type Competitor, type CustomerCount, type MarketReport } from "../src/contracts";
import { addressableCustomers } from "../src/report";
import { AssessmentSchema, judge, type Assessment } from "../src/verdict";

// The market check with a bottom-up market: customers counted in the founder's geographies x what they pay today.

const profile = IdeaProfileSchema.parse({
  name: "ShiftSwap",
  one_liner: "Shift scheduling for independent cafes",
  target_customer: { segment: "smb", geography: ["Finland", "Sweden"] },
  unit_costs: [{ driver: "hosting and SMS", cost_per_unit: 3.5, unit: "location per month", currency: "EUR" }],
  confirmed_by_user: true,
});

const competitor = (name: string, price: number): Competitor => ({
  name,
  url: `https://${name.toLowerCase()}.com`,
  positioning: `${name} does rotas`,
  target_customer: null,
  pricing: { model: "subscription", tiers: [{ name: "Pro", price, currency: "EUR", billing_period: "monthly", unit: "per location" }] },
  sources: [`https://${name.toLowerCase()}.com/pricing`],
});

const finland: CustomerCount = {
  segment: "cafés", match: "target_segment", geography: "Finland", count: 3662, year: 2026,
  kind: "commercial_directory", source: "https://directory.fi/cafes", quote: "3,662 cafés in Finland",
};

function report(counts: CustomerCount[]): MarketReport {
  const competitors = [competitor("Alpha", 25), competitor("Beta", 30), competitor("Gamma", 40)];
  return {
    competitors,
    market_size: [{ metric: "TAM", value: 2_890_000_000, currency: "USD", year: 2026, source: "https://reports.com/tam", scope: "Europe workforce management software" }],
    signals: [],
    conflicts: [],
    coverage_met: true,
    coverage: { competitors: 3, competitors_with_pricing: 3, market_size_figures: 1, space_declared_empty: false, met: true, gaps: [] },
    unknowns: [],
    reasoning_summary: "summary",
    customer_counts: counts,
    addressable_customers: addressableCustomers(counts, profile.target_customer.geography),
  };
}

const assessment = (goalPerMonth: number): Assessment =>
  AssessmentSchema.parse({
    market: { figure_index: 0, trend: "growing", revenue_goal: { amount: goalPerMonth, period: "month", currency: "EUR" }, note: "", sources: [] },
    competition: {
      rivals: ["Alpha", "Beta", "Gamma"].map((name) => ({ name, overlap: "adjacent", scale: "small", scale_source: null, comparable_tier: "Pro" })),
      gap: "clear", gap_description: "Independent cafes with under ten staff.", note: "", sources: [],
    },
    differentiation: { stated_difference: "Staff swap shifts among themselves", offered_by: [], angle: "clear", note: "", sources: [] },
    unit_economics: { usage: [{ driver: "hosting and SMS", units_per_customer_per_month: 1 }], founder_price: null, note: "" },
    willingness_to_pay: { evidence: "direct", note: "", sources: [] },
    founder_fit: { edge: "some", note: "" },
    questions_for_founder: [],
    pivots: [],
  });

const run = (goalPerMonth: number, counts: CustomerCount[]) =>
  judge(profile, report(counts), assessment(goalPerMonth), { round: 1, finalRound: false, config: defaultConfig.rubric });

const sweden: CustomerCount = {
  segment: "cafés, bakeries and patisseries", match: "broader", geography: "Sweden", count: 6675, year: null,
  kind: "commercial_directory", source: "https://directory.se", quote: "6 675 kaféer, bagerier och konditorier",
};

test("the revenue goal is measured against the customers counted, not against a broad published market", () => {
  // EUR 150k a month is 0.06% of a USD 2.89B software market, and 48% of what the cafés counted in both countries pay in a year.
  const broad = run(150_000, []);
  assert.equal(broad.dimensions.market.result, "pass");
  assert.equal(broad.metrics.bottom_up_market, null);

  const counted = run(150_000, [finland, sweden]);
  assert.equal(counted.metrics.addressable_customers, 3662 + 6675);
  assert.equal(counted.metrics.market_prices!.median, 30);
  assert.equal(counted.metrics.bottom_up_market, 10337 * 30 * 12);
  assert.equal(counted.metrics.goal_share_of_market, 0.4837);
  const flag = counted.flags.find((f) => f.rule === "market.goal_exceeds_counted_market")!;
  assert.equal(flag.fixable, true);
  // Sweden has only a broader count, so it is a ceiling and is worded as one.
  assert.match(flag.reason, /3,662 cafés in Finland, at most 6,675 cafés, bakeries and patisseries in Sweden/);
  assert.deepEqual(flag.sources, ["https://directory.fi/cafes", "https://directory.se"]);
  // 10% of 3,721,320 a year.
  assert.match(flag.advice, /372[,.]?132/);
});

test("a count that leaves a target geography out can clear a goal but cannot fail one", () => {
  // Finland alone: EUR 20k a month would be 18% of it, but Sweden is not counted, so the market is larger than that.
  const partial = run(20_000, [finland]);
  assert.deepEqual(partial.metrics.addressable_customers, 3662);
  assert.equal(partial.flags.some((f) => f.rule === "market.goal_exceeds_counted_market"), false);
  // The check falls back to the published figure, as it does when nothing was counted.
  assert.equal(partial.dimensions.market.result, "pass");
  assert.equal(partial.metrics.goal_share_of_market! < 0.001, true);

  // EUR 10k a month is 9.1% of Finland alone: within reach whatever Sweden adds.
  const within = run(10_000, [finland]);
  assert.equal(within.dimensions.market.result, "pass");
  assert.equal(within.metrics.goal_share_of_market, 0.091);
  assert.equal(within.flags.some((f) => f.dimension === "market"), false);
});

test("a goal within reach of the customers counted as the target segment passes, whatever the broader counts hold", () => {
  // EUR 10k a month is 9.1% of the Finnish cafés alone. Sweden's broader count can only add to that market.
  const verdict = run(10_000, [finland, sweden]);
  assert.equal(verdict.dimensions.market.result, "pass");
  assert.equal(verdict.metrics.addressable_customers, 3662 + 6675);
  assert.equal(verdict.metrics.target_segment_customers, 3662);
  assert.equal(verdict.metrics.bottom_up_market_floor, 3662 * 30 * 12);
  // The share shown is the cautious one: against the floor, not against the ceiling.
  assert.equal(verdict.metrics.goal_share_of_market, 0.091);
});

test("a goal that fits only if a broader count is all customers is a weak point, with the count to get", () => {
  // EUR 20k a month: 18% of the Finnish cafés, 6.4% once all Swedish cafés, bakeries and patisseries are added.
  const verdict = run(20_000, [finland, sweden]);
  assert.equal(verdict.dimensions.market.result, "weak");
  const [flag] = verdict.flags.filter((f) => f.dimension === "market");
  assert.deepEqual([flag!.rule, flag!.kind], ["market.goal_rests_on_broader_count", "weak"]);
  assert.match(flag!.reason, /is 18% of what the customers counted as your segment would pay \(3,662 cafés in Finland/);
  assert.match(flag!.reason, /comes down to 6\.4% only if all of 6,675 cafés, bakeries and patisseries in Sweden are potential customers/);
  assert.match(flag!.advice, /^Count your own segment in Sweden .* at most EUR 131,832 a year\.$/);
  assert.equal(verdict.metrics.goal_share_of_market, 0.182);
});

test("where only a broader population was counted, that count is the market", () => {
  // Nothing narrower exists to hold the goal against: EUR 10k a month is 5% of the Swedish count.
  const verdict = run(10_000, [sweden]);
  assert.equal(verdict.dimensions.market.result, "pass");
  assert.equal(verdict.metrics.target_segment_customers, 0);
  assert.equal(verdict.metrics.goal_share_of_market, 0.0499);
});
