import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultConfig } from "../src/config";
import { BuildDecisionSchema, EVIDENCE_CLASSES, IdeaProfileSchema, type Competitor, type CustomerCount, type CustomerSize, type MarketReport } from "../src/contracts";
import { toBuildDecision } from "../src/decision";
import { addressableCustomers } from "../src/report";
import { AssessmentSchema, judge, type Assessment, type VerdictConfig } from "../src/verdict";

// The unknowns pipeline inside the decision: what a check does with a value code estimated for a missing fact.

const profile = IdeaProfileSchema.parse({
  name: "ShiftSwap",
  one_liner: "Shift scheduling for independent cafes",
  target_customer: { segment: "smb", geography: ["Finland", "Sweden"] },
  unit_costs: [{ driver: "hosting and SMS", cost_per_unit: 3.5, unit: "location per month", currency: "EUR" }],
  confirmed_by_user: true,
});

const competitor = (name: string, price: number, currency: string, unit: string): Competitor => ({
  name,
  url: `https://${name.toLowerCase()}.com`,
  positioning: `${name} does rotas`,
  target_customer: null,
  pricing: { model: "subscription", tiers: [{ name: "Pro", price, currency, billing_period: "monthly", unit }] },
  sources: [`https://${name.toLowerCase()}.com/pricing`],
});
/** Charged per user: not comparable with the founder's price per location as they stand. */
const perUser = [competitor("Alpha", 4, "USD", "per user"), competitor("Beta", 5, "USD", "per user"), competitor("Gamma", 3, "EUR", "per user")];
/** Charged the founder's way. */
const perLocation = [competitor("Alpha", 25, "EUR", "per location"), competitor("Beta", 30, "EUR", "per location"), competitor("Gamma", 40, "EUR", "per location")];

const sixPeople: CustomerSize = {
  what: "employees per café",
  geography: "Finland",
  people: 6,
  kind: "official_statistic",
  source: "https://stat.fi/size",
  quote: "6 employees on average",
};

const report = (over: Partial<MarketReport> = {}): MarketReport => ({
  competitors: perLocation,
  market_size: [{ metric: "TAM", value: 2_890_000_000, currency: "USD", year: 2026, source: "https://reports.com/tam", scope: "Europe workforce management software" }],
  signals: [],
  conflicts: [],
  coverage_met: true,
  coverage: { competitors: 3, competitors_with_pricing: 3, market_size_figures: 1, space_declared_empty: false, met: true, gaps: [] },
  unknowns: [],
  reasoning_summary: "summary",
  ...over,
});

const PRICE_QUESTION = "What monthly price per location do you plan to charge a café?";

const assessment = (over: { comparable?: boolean; goalPerMonth?: number } = {}): Assessment =>
  AssessmentSchema.parse({
    market: { figure_index: 0, trend: "growing", revenue_goal: { amount: over.goalPerMonth ?? 10_000, period: "month", currency: "EUR" }, note: "", sources: [] },
    competition: {
      rivals: ["Alpha", "Beta", "Gamma"].map((name) => ({ name, overlap: "adjacent", scale: "small", scale_source: null, comparable_tier: over.comparable === false ? null : "Pro" })),
      gap: "clear",
      gap_description: "Independent cafes with under ten staff.",
      note: "",
      sources: [],
    },
    differentiation: { stated_difference: "Staff swap shifts among themselves", offered_by: [], angle: "clear", note: "", sources: [] },
    unit_economics: { usage: [{ driver: "hosting and SMS", units_per_customer_per_month: 1 }], founder_price: null, note: "" },
    willingness_to_pay: { evidence: "direct", note: "", sources: [] },
    founder_fit: { edge: "some", note: "" },
    questions_for_founder: [{ dimension: "unit_economics", question: PRICE_QUESTION }],
    pivots: [],
  });

const run = (r: MarketReport, a: Assessment = assessment(), config: VerdictConfig = defaultConfig.rubric) =>
  judge(profile, r, a, { round: 1, finalRound: false, config });

// --- A market price worked out from per-user plans -----------------------------

test("a check that passes on a derived estimate counts toward the verdict and is marked as estimated", () => {
  const verdict = run(report({ competitors: perUser, customer_sizes: [sixPeople] }), assessment({ comparable: false }));
  assert.equal(verdict.dimensions.unit_economics.result, "pass");
  assert.equal(verdict.level, "yes");
  assert.deepEqual(verdict.estimatedChecks, ["unit_economics"]);

  const gap = verdict.gaps.find((g) => g.id === "market_price")!;
  assert.deepEqual([gap.route, gap.status, gap.estimate!.grade, gap.estimate!.used], ["derive", "estimated", "derived", true]);
  assert.equal(gap.estimate!.value, 21.82);
  assert.equal(gap.estimate!.inputs[0]!.source, "https://stat.fi/size");

  // The founder is asked to confirm what the estimate rests on, and the summary says what was assumed.
  assert.ok(verdict.questions.some((q) => q.dimension === "unit_economics" && /Confirm how many people a typical customer has/.test(q.question)));
  assert.match(verdict.summary, /Assuming: A typical customer has 6 people, as the research sourced\./);

  const decision = BuildDecisionSchema.parse(toBuildDecision(verdict));
  assert.equal(decision.decision, "build");
  assert.deepEqual(decision.estimated_checks, ["unit_economics"]);
  assert.equal(decision.insufficient_evidence.includes("unit_economics"), false);
  assert.equal(decision.gaps!.find((g) => g.id === "market_price")!.estimate!.used, true);
});

test("where the fact exists no estimate is made", () => {
  const verdict = run(report({ customer_sizes: [sixPeople] }));
  assert.deepEqual(verdict.metrics.market_prices, { count: 3, min: 25, median: 30, max: 40 });
  assert.equal(verdict.gaps.some((g) => g.id === "market_price"), false);
  assert.deepEqual(verdict.estimatedChecks, []);
  assert.equal(toBuildDecision(verdict).estimated_checks, undefined);
  assert.doesNotMatch(verdict.summary, /Assuming:/);
});

test("an estimate that rests on a default is shown with its range and decides nothing", () => {
  const verdict = run(report({ competitors: perUser }), assessment({ comparable: false }));
  assert.equal(verdict.dimensions.unit_economics.result, "unknown");
  assert.equal(verdict.metrics.market_prices, null);
  assert.deepEqual(verdict.estimatedChecks, []);

  const gap = verdict.gaps.find((g) => g.id === "market_price")!;
  assert.deepEqual([gap.route, gap.status, gap.estimate!.grade, gap.estimate!.used], ["assume", "estimated", "assumed", false]);
  assert.deepEqual([gap.estimate!.value, gap.estimate!.low, gap.estimate!.high], [29.09, 14.55, 43.64]);
  assert.equal(gap.estimate!.inputs[0]!.source, null);

  // The price question keeps the fact sheet's wording, and gains what is known and a price to start from.
  const [asked] = verdict.questions.filter((q) => q.dimension === "unit_economics");
  assert.equal(
    asked!.question,
    `Anything from 11.67 EUR covers your cost at a 70% margin. ${PRICE_QUESTION} 12 EUR would be a starting point. ` +
      "If a typical customer has 8 people, which no source states, competitor plans would cost about 14.55 to 43.64 EUR a month.",
  );
  assert.equal(verdict.metrics.suggested_price, 12);
  assert.equal(toBuildDecision(verdict).insufficient_evidence.includes("unit_economics"), true);
});

test("with no grade set to count, a derived estimate is shown and not used", () => {
  const config: VerdictConfig = { ...defaultConfig.rubric, estimates: { count: [] } };
  const verdict = run(report({ competitors: perUser, customer_sizes: [sixPeople] }), assessment({ comparable: false }), config);
  assert.equal(verdict.dimensions.unit_economics.result, "unknown");
  assert.equal(verdict.metrics.market_prices, null);
  const gap = verdict.gaps.find((g) => g.id === "market_price")!;
  assert.deepEqual([gap.route, gap.estimate!.grade, gap.estimate!.used], ["derive", "derived", false]);
  assert.deepEqual(verdict.estimatedChecks, []);
});

test("a settings object saved before estimates existed counts them as the default does", () => {
  const { estimates: _, ...older } = defaultConfig.rubric;
  const verdict = run(report({ competitors: perUser, customer_sizes: [sixPeople] }), assessment({ comparable: false }), older as VerdictConfig);
  assert.deepEqual(verdict.estimatedChecks, ["unit_economics"]);
});

// --- The founder's price -------------------------------------------------------

test("with no founder price, a price to start from is in the metrics: the higher of the floor and the market median", () => {
  // Like-for-like prices: median EUR 30, floor EUR 11.67. No question is added to a check that is settled.
  const facts = run(report());
  assert.equal(facts.metrics.suggested_price, 30);
  assert.equal(facts.gaps.find((g) => g.id === "founder_price")!.suggestion!.value, 30);
  assert.equal(facts.questions.some((q) => q.dimension === "unit_economics"), false);
  // From an estimate the rules read: EUR 21.82, rounded up.
  const estimated = run(report({ competitors: perUser, customer_sizes: [sixPeople] }), assessment({ comparable: false }));
  assert.equal(estimated.metrics.suggested_price, 22);
});

// --- Target customers where only a broader population was counted --------------

const count = (geography: string, value: number, match: CustomerCount["match"], segment: string): CustomerCount => ({
  segment,
  match,
  geography,
  count: value,
  year: 2026,
  kind: "official_statistic",
  source: `https://stats.example/${geography.toLowerCase()}/${match}`,
  quote: `${value} ${segment}`,
});
// Finland counts cafés and all restaurant enterprises; Sweden only the latter.
const counts = [count("Finland", 3662, "target_segment", "cafés"), count("Finland", 13070, "broader", "restaurant enterprises"), count("Sweden", 29698, "broader", "restaurant enterprises")];
const swedishCafes = Math.round((29698 * 3662) / 13070);
const counted = (over: Partial<MarketReport> = {}) =>
  report({ customer_counts: counts, addressable_customers: addressableCustomers(counts, profile.target_customer.geography), ...over });

test("a goal that fits the estimated segment rests on the estimate, not on the whole broader count", () => {
  // EUR 20k a month is 18% of what the Finnish cafés pay, and 5.6% once Sweden's cafés are estimated at
  // Finland's share of restaurant enterprises.
  const verdict = run(counted(), assessment({ goalPerMonth: 20_000 }));
  assert.equal(verdict.dimensions.market.result, "pass");
  assert.equal(verdict.flags.some((f) => f.rule === "market.goal_rests_on_broader_count"), false);
  assert.deepEqual(verdict.estimatedChecks, ["market"]);

  const gap = verdict.gaps.find((g) => g.id === "target_customers:Sweden")!;
  assert.deepEqual([gap.route, gap.estimate!.grade, gap.estimate!.used, gap.estimate!.value], ["derive", "proxy", true, swedishCafes]);
  assert.equal(verdict.metrics.estimated_target_segment_customers, 3662 + swedishCafes);
  // The counted figures stay what was counted.
  assert.equal(verdict.metrics.target_segment_customers, 3662);
  assert.equal(verdict.metrics.goal_share_of_market, 0.182);
  assert.match(verdict.summary, /Assuming: The target segment is the same share of the broader count in Sweden as in Finland/);
});

test("a goal too large for the estimated segment keeps the weak point", () => {
  // EUR 60k a month: 16.7% of the estimated segment, 6% only if every Swedish restaurant enterprise is a customer.
  const verdict = run(counted(), assessment({ goalPerMonth: 60_000 }));
  assert.equal(verdict.dimensions.market.result, "weak");
  assert.ok(verdict.flags.some((f) => f.rule === "market.goal_rests_on_broader_count"));
  assert.equal(verdict.gaps.find((g) => g.id === "target_customers:Sweden")!.estimate!.used, false);
  assert.deepEqual(verdict.estimatedChecks, []);
});

test("a proxy estimate is not read when only derived ones count", () => {
  const config: VerdictConfig = { ...defaultConfig.rubric, estimates: { count: ["derived"] } };
  const verdict = run(counted(), assessment({ goalPerMonth: 20_000 }), config);
  assert.equal(verdict.dimensions.market.result, "weak");
  assert.equal(verdict.gaps.find((g) => g.id === "target_customers:Sweden")!.estimate!.used, false);
});

test("a check resting on a proxy estimate takes the confidence down a step", () => {
  const evidence_coverage: NonNullable<MarketReport["evidence_coverage"]> = {
    classes: EVIDENCE_CLASSES.map((evidence_class) => ({ evidence_class, level: "strong", status: "covered", facts: 4, sources: 4, independent_sources: 3, searches: 3, note: "" })),
    open: [],
    stop_reason: "covered",
    stages: ["scout", "validate", "deep"],
  };
  assert.equal(run(counted({ evidence_coverage }), assessment({ goalPerMonth: 10_000 })).confidence, "high");
  assert.equal(run(counted({ evidence_coverage }), assessment({ goalPerMonth: 20_000 })).confidence, "medium");
});
