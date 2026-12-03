import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultConfig } from "../src/config";
import { BuildDecisionSchema, IdeaProfileSchema, LEVELS, type Competitor, type IdeaProfile, type MarketReport } from "../src/contracts";
import { decide, toBuildDecision } from "../src/decision";
import { AssessmentSchema, LEVEL_MEANING, judge, type Assessment, type Verdict } from "../src/verdict";

// A cafe-rota idea that passes every check: the baseline each test bends one way.

const profile = (over: Partial<IdeaProfile> = {}): IdeaProfile =>
  IdeaProfileSchema.parse({
    name: "ShiftSwap",
    one_liner: "Shift scheduling for independent cafes",
    target_customer: { segment: "smb", geography: ["Finland"] },
    unit_costs: [{ driver: "hosting and SMS", cost_per_unit: 3.5, unit: "location per month", currency: "EUR" }],
    founder_expectations: { revenue_goal: "EUR 10k MRR within 12 months" },
    stage: "prototype",
    confirmed_by_user: true,
    ...over,
  });

const competitor = (name: string, price: number | null, currency = "USD", over: Partial<Competitor> = {}): Competitor => ({
  name,
  url: `https://${name.toLowerCase()}.com`,
  positioning: `${name} does rotas`,
  target_customer: null,
  pricing:
    price === null
      ? { model: "unknown", tiers: [] }
      : { model: "subscription", tiers: [{ name: "Pro", price, currency, billing_period: "monthly", unit: "per location" }] },
  sources: [`https://${name.toLowerCase()}.com/pricing`],
  ...over,
});

const report = (over: Partial<MarketReport> = {}): MarketReport => {
  const competitors = over.competitors ?? [competitor("Alpha", 33), competitor("Beta", 44), competitor("Gamma", 25, "EUR")];
  return {
    competitors,
    market_size: [{ metric: "TAM", value: 1_200_000_000, currency: "USD", year: 2026, source: "https://reports.com/tam", scope: "restaurant scheduling software" }],
    signals: [{ claim: "Alpha has 40,000 paying locations", source: "https://alpha.com/about" }],
    conflicts: [],
    coverage_met: true,
    coverage: {
      competitors: competitors.length,
      competitors_with_pricing: competitors.length,
      market_size_figures: 1,
      space_declared_empty: false,
      met: true,
      gaps: [],
    },
    unknowns: [],
    reasoning_summary: "summary",
    ...over,
  };
};

type Over = { [K in keyof Assessment]?: Assessment[K] extends unknown[] ? Assessment[K] : Partial<Assessment[K]> };

function assessment(over: Over = {}, names = ["Alpha", "Beta", "Gamma"]): Assessment {
  const base: Assessment = {
    market: {
      figure_index: 0,
      trend: "growing",
      revenue_goal: { amount: 10_000, period: "month", currency: "EUR" },
      note: "market note",
      sources: ["https://reports.com/tam"],
    },
    competition: {
      rivals: names.map((name, i) => ({
        name,
        overlap: i < 2 ? ("direct" as const) : ("adjacent" as const),
        scale: i === 0 ? ("incumbent" as const) : ("small" as const),
        scale_source: i === 0 ? `https://${name.toLowerCase()}.com/pricing` : null,
        comparable_tier: "Pro",
      })),
      gap: "partial",
      gap_description: "Independent cafes with under ten staff, who find the suites too heavy.",
      note: "competition note",
      sources: ["https://alpha.com/pricing"],
    },
    differentiation: {
      stated_difference: "Staff swap shifts among themselves and the owner only approves",
      offered_by: [],
      angle: "clear",
      note: "staff swap among themselves",
      sources: [],
    },
    unit_economics: {
      usage: [{ driver: "hosting and SMS", units_per_customer_per_month: 1 }],
      founder_price: null,
      note: "cost is per location per month",
    },
    willingness_to_pay: { evidence: "direct", note: "paying locations", sources: ["https://alpha.com/about", "https://invented.com/x"] },
    founder_fit: { edge: "some", note: "ran a cafe" },
    questions_for_founder: [],
    pivots: ["Target bakeries instead"],
  };
  return AssessmentSchema.parse({
    ...base,
    ...over,
    market: { ...base.market, ...over.market },
    competition: { ...base.competition, ...over.competition },
    differentiation: { ...base.differentiation, ...over.differentiation },
    unit_economics: { ...base.unit_economics, ...over.unit_economics },
    willingness_to_pay: { ...base.willingness_to_pay, ...over.willingness_to_pay },
    founder_fit: { ...base.founder_fit, ...over.founder_fit },
  });
}

const run = (a: Assessment, options: { profile?: IdeaProfile; report?: MarketReport; finalRound?: boolean } = {}): Verdict =>
  judge(options.profile ?? profile(), options.report ?? report(), a, {
    round: 1,
    finalRound: options.finalRound ?? false,
    config: defaultConfig.rubric,
  });

const rules = (verdict: Verdict) => verdict.flags.map((f) => f.rule);
const tally = (verdict: Verdict) => [verdict.score.passed, verdict.score.weak, verdict.score.failed, verdict.score.unknown];

const below = { unit_economics: { founder_price: { amount: 9, period: "month" as const, currency: "EUR" } } };
const sameOfferNoGap = { differentiation: { angle: "none" as const }, competition: { gap: "none" as const, gap_description: "" } };

test("yes: all six checks pass", () => {
  const verdict = run(assessment());
  assert.equal(verdict.level, "yes");
  assert.equal(verdict.proceed, true);
  assert.deepEqual(tally(verdict), [6, 0, 0, 0]);
  assert.deepEqual(verdict.flags, []);
  assert.deepEqual(verdict.questions, []);
  assert.deepEqual(verdict.pivots, []);
  assert.equal(verdict.summary, "Yes. Passed 6 of 6 checks.");
});

test("the numbers are computed by code, across currencies", () => {
  const { metrics } = run(assessment());
  assert.equal(metrics.currency, "EUR");
  assert.equal(metrics.unit_cost, 3.5);
  assert.equal(metrics.price_floor, 11.67); // 3.5 / (1 - 0.7)
  // USD 33 and USD 44 at 1.1 USD per EUR are EUR 30 and EUR 40; Gamma is EUR 25.
  assert.deepEqual(metrics.market_prices, { count: 3, min: 25, median: 30, max: 40 });
  assert.equal(metrics.goal_share_of_market, 0.0001); // EUR 120k a year against USD 1.2B
});

test("a comparable plan that cannot be compared is listed with the reason, not dropped in silence", () => {
  const competitors = [
    competitor("Alpha", 33),
    competitor("Beta", 44),
    competitor("Gamma", 900, "HUF"),
    competitor("Delta", 5, "USD", { pricing: { model: "usage", tiers: [{ name: "Pro", price: 5, currency: "USD", billing_period: "usage", unit: "per shift" }] } }),
    competitor("Epsilon", 20, "USD", { pricing: { model: "subscription", tiers: [{ name: "Team", price: 20, currency: "USD", billing_period: "monthly", unit: null }] } }),
  ];
  const { metrics } = run(assessment({}, ["Alpha", "Beta", "Gamma", "Delta", "Epsilon"]), { report: report({ competitors }) });
  assert.deepEqual(metrics.market_prices, { count: 2, min: 30, median: 35, max: 40 });
  assert.deepEqual(metrics.prices_not_compared, [
    { competitor: "Gamma", plan: "Pro", reason: "no exchange rate from HUF to EUR" },
    { competitor: "Delta", plan: "Pro", reason: "its price is not per month or per year (usage)" },
    { competitor: "Epsilon", plan: "Pro", reason: "the report has no plan of this name" },
  ]);
  // Nothing left out: the field is absent.
  assert.equal("prices_not_compared" in run(assessment()).metrics, false);
});

test("more currencies have a rate, so a Swiss or Polish price is compared", () => {
  const competitors = [competitor("Alpha", 22, "CHF"), competitor("Beta", 110, "PLN"), competitor("Gamma", 25, "EUR")];
  const { metrics } = run(assessment(), { report: report({ competitors }) });
  // CHF 22 at 1.2 and PLN 110 at 0.27 USD, over 1.1 USD per EUR: EUR 24 and EUR 27.
  assert.deepEqual(metrics.market_prices, { count: 3, min: 24, median: 25, max: 27 });
});

test("yes with a weak point: the weak check is named, with the reason and advice", () => {
  const verdict = run(assessment({ differentiation: { angle: "partial" } }));
  assert.equal(verdict.level, "yes");
  assert.deepEqual(tally(verdict), [5, 1, 0, 0]);
  assert.equal(verdict.dimensions.differentiation.result, "weak");
  const [flag] = verdict.flags;
  assert.deepEqual([flag!.rule, flag!.kind, flag!.fixable], ["differentiation.incremental", "weak", false]);
  assert.match(flag!.reason, /incremental/);
  assert.match(flag!.advice, /cannot or will not copy/);
  assert.match(verdict.summary, /^Yes\. Passed 5 of 6 checks\. Weak: The difference from Alpha, Beta is incremental/);
});

test("not yet: a price in mind below the floor fails, and the advice names the price", () => {
  const verdict = run(assessment(below));
  assert.equal(verdict.level, "not_yet");
  assert.equal(verdict.proceed, false);
  assert.deepEqual(tally(verdict), [5, 0, 1, 0]);
  const [flag] = verdict.flags;
  assert.deepEqual([flag!.rule, flag!.kind, flag!.fixable], ["unit_economics.price_below_floor", "fail", true]);
  assert.equal(flag!.advice, "Charge at least EUR 11.67 per customer per month.");
  assert.match(verdict.summary, /^Not yet\. Passed 5 of 6 checks\. Failing: .*below the price floor.* To pass: Charge at least EUR 11\.67/);
});

test("no: the same offer with no gap to move into fails with nothing to change it to", () => {
  const verdict = run(assessment(sameOfferNoGap));
  assert.equal(verdict.level, "no");
  assert.deepEqual(rules(verdict), ["differentiation.no_angle_no_gap"]);
  assert.equal(verdict.flags[0]!.fixable, false);
  assert.deepEqual(verdict.pivots, ["Target bakeries instead"]);
  assert.match(verdict.summary, /^No\. Passed 5 of 6 checks\. Failing: The offer is the same as Alpha, Beta already sell/);
});

test("the same offer with a gap in the evidence is fixable: not yet, with the gap as advice", () => {
  const verdict = run(assessment({ differentiation: { angle: "none" } }));
  assert.equal(verdict.level, "not_yet");
  assert.match(verdict.flags[0]!.advice, /^Reposition onto the gap: Independent cafes/);
});

test("a difference a direct competitor already offers is no difference, whatever category the model picked", () => {
  const offered = { name: "Alpha", evidence: "Shift swaps with manager approval on every plan", source: "https://alpha.com/pricing" };
  // The model called it "partial", which alone would be a weak point and a yes. Naming who offers it makes it "none".
  const verdict = run(assessment({ differentiation: { angle: "partial", offered_by: [offered] }, competition: { gap: "none", gap_description: "" } }));
  assert.equal(verdict.level, "no");
  assert.deepEqual(rules(verdict), ["differentiation.no_angle_no_gap"]);
  assert.match(verdict.flags[0]!.reason, /^What you name as the difference, "Staff swap shifts among themselves and the owner only approves", is already offered by Alpha, and/);
  assert.deepEqual(verdict.flags[0]!.sources.includes("https://alpha.com/pricing"), true);

  // With a gap in the evidence it is the same finding, fixable.
  const withGap = run(assessment({ differentiation: { angle: "clear", offered_by: [offered] } }));
  assert.equal(withGap.level, "not_yet");
  assert.match(withGap.flags[0]!.reason, /is already offered by Alpha, but the evidence hints at an opening/);
});

test("a competitor the research recorded as offering the difference takes it away without the model naming it", () => {
  const recorded = competitor("Beta", 44, "USD", {
    offers_difference: { answer: "yes", quote: "shift swaps approved by a manager", source: "https://beta.com/features", evidence: "page" },
  });
  const verdict = run(assessment({ differentiation: { angle: "clear" } }), { report: report({ competitors: [competitor("Alpha", 33), recorded, competitor("Gamma", 25, "EUR")] }) });
  assert.deepEqual(rules(verdict), ["differentiation.reposition"]);
  assert.match(verdict.flags[0]!.reason, /is already offered by Beta, but/);
  // The page the research quoted is cited, and a "no" on a record takes nothing away.
  assert.equal(verdict.flags[0]!.sources.includes("https://beta.com/features"), true);
  const notOffered = competitor("Beta", 44, "USD", { offers_difference: { answer: "no", quote: null, source: "https://beta.com/features" } });
  assert.equal(run(assessment(), { report: report({ competitors: [competitor("Alpha", 33), notOffered] }) }).dimensions.differentiation.result, "pass");
});

test("a difference competitors offer in part is at most incremental, and the finding says who offers which part", () => {
  const partly = (name: string, covers: string | null) =>
    competitor(name, 33, "USD", {
      offers_difference: { answer: "partly", quote: "one flat price per location", covers, source: `https://${name.toLowerCase()}.com/pricing`, evidence: "page" },
    });
  const competitors = [partly("Alpha", "flat price per location"), partly("Beta", "Flat price per location"), competitor("Gamma", 25, "EUR")];

  // The model called the difference clear. With part of it already on sale, what is left is incremental.
  const verdict = run(assessment({ differentiation: { angle: "clear" } }), { report: report({ competitors }) });
  assert.deepEqual(rules(verdict), ["differentiation.incremental"]);
  assert.equal(verdict.dimensions.differentiation.result, "weak");
  assert.equal(verdict.level, "yes");
  // The model called it no difference at all, with nobody to name: the records say part of it is left.
  assert.deepEqual(rules(run(assessment({ differentiation: { angle: "none" } }), { report: report({ competitors }) })), ["differentiation.incremental"]);
  assert.equal(
    verdict.flags[0]!.reason,
    'Part of what you name as the difference, "Staff swap shifts among themselves and the owner only approves", is already offered by Alpha, Beta ' +
      "(flat price per location). What is left of it is incremental: they could add it.",
  );
  assert.equal(verdict.flags[0]!.sources.includes("https://alpha.com/pricing"), true);

  // The fact sheet naming a competitor does not turn the page's "partly" into all of it.
  const named = run(assessment({ differentiation: { angle: "partial", offered_by: [{ name: "Alpha", evidence: "flat price", source: null }] } }), {
    report: report({ competitors }),
  });
  assert.deepEqual(rules(named), ["differentiation.incremental"]);

  // One competitor that offers all of it still takes the difference away.
  const all = competitor("Beta", 44, "USD", {
    offers_difference: { answer: "yes", quote: "flat price that never changes", source: "https://beta.com/pricing", evidence: "page" },
  });
  const taken = run(assessment({ differentiation: { angle: "clear" } }), { report: report({ competitors: [competitors[0]!, all, competitors[2]!] }) });
  assert.deepEqual(rules(taken), ["differentiation.reposition"]);
  assert.match(taken.flags[0]!.reason, /is already offered by Beta, but/);
});

test("a part of the difference that several direct competitors sell is the market's norm: not yet, whatever is added to it", () => {
  const names = ["Alpha", "Beta", "Delta", "Epsilon"];
  const partly = (name: string) =>
    competitor(name, 33, "USD", {
      offers_difference: { answer: "partly", quote: "one flat price per location", covers: "flat price per location", source: `https://${name.toLowerCase()}.com/pricing`, evidence: "page" },
    });
  const crowd = (count: number) => report({ competitors: names.slice(0, count).map(partly) });
  const direct = (name: string) => ({ name, overlap: "direct" as const, scale: "small" as const, scale_source: null, comparable_tier: "Pro" });
  const sheet = (angle: "clear" | "partial" | "none") => assessment({ differentiation: { angle }, competition: { rivals: names.map(direct) } }, names);

  // Two of them: what is left is incremental, a weak point. Three: the part is what the market sells.
  assert.deepEqual(rules(run(sheet("clear"), { report: crowd(2) })), ["differentiation.incremental"]);
  const verdict = run(sheet("clear"), { report: crowd(3) });
  assert.deepEqual(rules(verdict), ["differentiation.mostly_offered"]);
  assert.equal(verdict.level, "not_yet");
  assert.equal(verdict.dimensions.differentiation.result, "fail");
  assert.equal(
    verdict.flags[0]!.reason,
    'Part of what you name as the difference, "Staff swap shifts among themselves and the owner only approves", is already offered by 3 direct competitors ' +
      "(Alpha, Beta, Delta): flat price per location. With that many selling it, it is what this market already offers. Only the rest sets you apart, and they could add it.",
  );
  assert.match(verdict.flags[0]!.advice, /^Lead with the part none of them offers/);
  assert.deepEqual(toBuildDecision(verdict).suggested_changes, [verdict.flags[0]!.advice]);
  // The same records give the same finding whichever category the model picked, and it is never a "no".
  for (const angle of ["clear", "partial", "none"] as const) {
    const again = run(sheet(angle), { report: crowd(4) });
    assert.deepEqual([rules(again).includes("differentiation.mostly_offered"), again.level], [true, "not_yet"]);
  }
  // The number is configuration.
  const lenient = judge(profile(), crowd(3), sheet("clear"), { round: 1, finalRound: false, config: { ...defaultConfig.rubric, commonDifferenceAt: 4 } });
  assert.deepEqual(rules(lenient), ["differentiation.incremental"]);
});

test("only a direct competitor in the report can take the difference away", () => {
  // Gamma is adjacent and Omega is not in the report: neither is who the customer would buy instead.
  const offered_by = [
    { name: "Gamma", evidence: "Shift swaps", source: "https://gamma.com/pricing" },
    { name: "Omega", evidence: "Shift swaps", source: null },
  ];
  const verdict = run(assessment({ differentiation: { angle: "partial", offered_by } }));
  assert.deepEqual(rules(verdict), ["differentiation.incremental"]);
  assert.equal(verdict.level, "yes");
});

test("no stated difference is a question for the founder, whatever category the model picked", () => {
  const verdict = run(assessment({ differentiation: { stated_difference: null, angle: "partial" } }));
  assert.equal(verdict.dimensions.differentiation.result, "unknown");
  assert.deepEqual(verdict.questions.map((q) => q.dimension), ["differentiation"]);
});

test("a competitor counts as established or funded only with a page of the report behind it", () => {
  const a = assessment();
  assert.equal(run(a).metrics.strong_direct_competitors, 1); // Alpha, backed by its pricing page
  a.competition.rivals[0]!.scale_source = "https://invented.com/alpha-raises-millions";
  assert.equal(run(a).metrics.strong_direct_competitors, 0);
  a.competition.rivals[0]!.scale_source = null;
  assert.equal(run(a).metrics.strong_direct_competitors, 0);
});

test("a fact sheet from before the evidence fields existed is judged as it stands", () => {
  const old = assessment(sameOfferNoGap) as unknown as { differentiation: Record<string, unknown>; competition: { rivals: Array<Record<string, unknown>> } };
  delete old.differentiation.stated_difference;
  delete old.differentiation.offered_by;
  for (const rival of old.competition.rivals) delete rival.scale_source;
  const verdict = run(old as unknown as Assessment);
  assert.equal(verdict.level, "no");
  assert.equal(verdict.metrics.strong_direct_competitors, 1);
  assert.match(verdict.flags[0]!.reason, /^The offer is the same as Alpha, Beta already sell/);
});

test("no: a cost above every competitor price cannot be fixed by pricing", () => {
  const costly = profile({ unit_costs: [{ driver: "hosting and SMS", cost_per_unit: 45, unit: "location per month", currency: "EUR" }] });
  const verdict = run(assessment(), { profile: costly });
  assert.equal(verdict.level, "no");
  assert.deepEqual(rules(verdict), ["unit_economics.cost_above_market"]);
});

test("a floor above every competitor price is fixable by a cost cut with a target", () => {
  const costly = profile({ unit_costs: [{ driver: "hosting and SMS", cost_per_unit: 15, unit: "location per month", currency: "EUR" }] });
  const verdict = run(assessment(), { profile: costly }); // floor EUR 50, highest price EUR 40
  assert.equal(verdict.level, "not_yet");
  assert.deepEqual(rules(verdict), ["unit_economics.cost_too_high_for_margin"]);
  assert.match(verdict.flags[0]!.advice, /EUR 12 a month or less/); // 40 * (1 - 0.7)
});

test("a floor between the median and the highest price is a weak point, not a fail", () => {
  const costly = profile({ unit_costs: [{ driver: "hosting and SMS", cost_per_unit: 10, unit: "location per month", currency: "EUR" }] });
  const verdict = run(assessment(), { profile: costly }); // floor EUR 33.33, median EUR 30
  assert.equal(verdict.level, "yes");
  assert.deepEqual(rules(verdict), ["unit_economics.premium_price_required"]);
});

test("usage-based costs are multiplied out by code, and are unknown without a volume", () => {
  const perRequest = profile({ unit_costs: [{ driver: "inference", cost_per_unit: 0.002, unit: "request", currency: "EUR" }] });
  const withVolume = run(assessment({ unit_economics: { usage: [{ driver: "inference", units_per_customer_per_month: 1000 }] } }), { profile: perRequest });
  assert.equal(withVolume.metrics.unit_cost, 2);
  const without = run(assessment({ unit_economics: { usage: [{ driver: "inference", units_per_customer_per_month: null }] } }), { profile: perRequest });
  assert.equal(without.metrics.unit_cost, null);
  assert.equal(without.dimensions.unit_economics.result, "unknown");
  assert.equal(without.level, "yes"); // one unknown check does not hold up the verdict
  assert.deepEqual(tally(without), [5, 0, 0, 1]);
  assert.equal(without.flags[0]!.kind, "unknown");
  assert.deepEqual(without.questions.map((q) => q.dimension), ["unit_economics"]);
});

test("no: only free alternatives and no sign of anyone paying", () => {
  const free = (name: string) =>
    competitor(name, 0, "USD", { pricing: { model: "subscription", tiers: [{ name: "Free", price: 0, currency: "USD", billing_period: "monthly", unit: null }] } });
  const verdict = run(assessment({ willingness_to_pay: { evidence: "none" }, unit_economics: { founder_price: { amount: 15, period: "month", currency: "EUR" } } }), {
    report: report({ competitors: [free("Alpha"), free("Beta"), free("Gamma")] }),
  });
  assert.equal(verdict.level, "no");
  assert.deepEqual(rules(verdict), ["willingness_to_pay.nobody_pays"]);
  assert.equal(verdict.metrics.free_only_competitors, 3);
});

test("a revenue goal that needs too much of the market is fixable, with a ceiling", () => {
  const verdict = run(assessment({ market: { revenue_goal: { amount: 5_000_000, period: "month", currency: "EUR" } } }));
  assert.equal(verdict.level, "not_yet");
  assert.deepEqual(rules(verdict), ["market.goal_exceeds_market"]); // EUR 60M a year is 5.5% of USD 1.2B; the TAM cap is 2%
  assert.match(verdict.flags[0]!.advice, /at most EUR 21\.8M a year/);
});

// Four weak checks: shrinking market, crowded space, incremental difference, no founder edge.
const crowded = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon"];
const crowdedReport = () => report({ competitors: crowded.map((name) => competitor(name, 30)) });
function fourWeak(over: Over = {}): Assessment {
  const a = assessment({ market: { trend: "shrinking" }, differentiation: { angle: "partial" }, founder_fit: { edge: "none" }, ...over }, crowded);
  a.competition.rivals.forEach((rival) => (rival.overlap = "direct"));
  return a;
}

test("not yet, never no: weak points alone keep it from a yes when fewer than three checks pass", () => {
  const verdict = run(fourWeak(), { report: crowdedReport() });
  assert.deepEqual(rules(verdict).sort(), ["competition.crowded", "differentiation.incremental", "founder_fit.no_edge", "market.shrinking"]);
  assert.deepEqual(tally(verdict), [2, 4, 0, 0]);
  assert.equal(verdict.level, "not_yet");
  assert.deepEqual(verdict.pivots, []);
  assert.match(verdict.summary, /^Not yet\. Passed 2 of 6 checks, and a yes takes 3\. Weak: /);
  // With nothing to fix by a number, the advice on the weak points is what gets it to a yes.
  const decision = toBuildDecision(verdict);
  assert.deepEqual([decision.decision, decision.iterate_reason], ["iterate", "weak_idea"]);
  assert.equal(decision.suggested_changes.length, 4);
  assert.deepEqual(decision.suggested_changes, verdict.flags.map((f) => f.advice));
});

test("three weak checks still pass: yes, with the weak points listed", () => {
  const verdict = run(fourWeak({ founder_fit: { edge: "some" } }), { report: crowdedReport() });
  assert.deepEqual(tally(verdict), [3, 3, 0, 0]);
  assert.equal(verdict.level, "yes");
});

test("a fixable fail on top of a low score is still not yet", () => {
  // 2 pass, 3 weak, 1 fixable fail.
  const verdict = run(fourWeak({ founder_fit: { edge: "some" }, ...below, market: { trend: "shrinking" } }), { report: crowdedReport() });
  assert.deepEqual(tally(verdict), [2, 3, 1, 0]);
  assert.equal(verdict.level, "not_yet");
});

test("an unknown check that could lift the score to a yes is asked about first", () => {
  const a = fourWeak({ founder_fit: { edge: "unknown" } }); // 2 pass, 3 weak, 1 unknown
  const asked = run(a, { report: crowdedReport() });
  assert.deepEqual(tally(asked), [2, 3, 0, 1]);
  assert.equal(asked.level, "cannot_tell");
  assert.deepEqual(asked.questions.map((q) => q.dimension), ["founder_fit"]);

  // On the last round nothing can be asked: still not a yes, and still not a no.
  assert.equal(run(a, { report: crowdedReport(), finalRound: true }).level, "not_yet");
});

test("a crowded space with a clear gap passes", () => {
  const a = assessment({ competition: { gap: "clear" } }, crowded);
  a.competition.rivals.forEach((rival) => (rival.overlap = "direct"));
  assert.equal(run(a, { report: crowdedReport() }).level, "yes");
});

const thin = () =>
  assessment({
    market: { figure_index: null },
    differentiation: { angle: "unknown" },
    unit_economics: { usage: [{ driver: "hosting and SMS", units_per_customer_per_month: null }] },
    questions_for_founder: [{ dimension: "differentiation", question: "What do you do that Alpha does not?" }],
  });

test("can't tell yet: more than two unknown checks go back to the founder as questions", () => {
  const verdict = run(thin());
  assert.equal(verdict.level, "cannot_tell");
  assert.equal(verdict.proceed, false);
  assert.deepEqual(verdict.unknown, ["market", "differentiation", "unit_economics"]);
  assert.equal(verdict.questions.length, 3);
  assert.equal(verdict.questions.find((q) => q.dimension === "differentiation")!.question, "What do you do that Alpha does not?");
  assert.match(verdict.summary, /^Can't tell yet\. Passed 3 of 6 checks\. Not verified: .* Answer the questions and the decision runs again\.$/);
});

test("on the final round nothing more is asked and a verdict is always given", () => {
  const verdict = run(thin(), { finalRound: true });
  assert.equal(verdict.level, "yes");
  assert.deepEqual(tally(verdict), [3, 0, 0, 3]);
  assert.ok(verdict.flags.every((f) => f.kind === "unknown"));
  assert.deepEqual(verdict.questions, []);
});

test("missing data never gives a no: too little verified on the final round is not yet", () => {
  const a = thin();
  a.willingness_to_pay.evidence = "unknown";
  const unpriced = report({ competitors: [competitor("Alpha", null), competitor("Beta", null), competitor("Gamma", null)] });
  const verdict = run(a, { report: unpriced, finalRound: true }); // 2 pass, 4 unknown
  assert.deepEqual(tally(verdict), [2, 0, 0, 4]);
  assert.equal(verdict.level, "not_yet");
  assert.match(verdict.summary, /^Not yet\. Passed 2 of 6 checks, and a yes takes 3\. Not verified: /);
});

test("a failed check gives 'no' even when much else is unknown", () => {
  const a = thin();
  a.differentiation.angle = "none";
  a.competition.gap = "none";
  assert.equal(run(a).level, "no");
});

test("an unknown founder edge is a question and does not hold up a yes", () => {
  const verdict = run(assessment({ founder_fit: { edge: "unknown" } }));
  assert.equal(verdict.level, "yes");
  assert.equal(verdict.dimensions.founder_fit.result, "unknown");
  assert.deepEqual(verdict.questions.map((q) => q.dimension), ["founder_fit"]);
});

test("flags come weakest first: fails, fixable fails, weak points, unknowns", () => {
  const verdict = run(assessment({ ...sameOfferNoGap, ...below, market: { trend: "shrinking" }, founder_fit: { edge: "unknown" } }));
  assert.deepEqual(rules(verdict), [
    "differentiation.no_angle_no_gap",
    "unit_economics.price_below_floor",
    "market.shrinking",
    "founder_fit.unverified",
  ]);
  assert.ok(verdict.flags.every((f) => f.reason && f.advice));
});

test("findings only cite URLs the report carries", () => {
  const verdict = run(assessment({ willingness_to_pay: { evidence: "indirect" } }), {
    report: report({ competitors: [competitor("Alpha", null), competitor("Beta", null), competitor("Gamma", null)] }),
  });
  const weak = verdict.flags.find((f) => f.rule === "willingness_to_pay.demand_without_payment")!;
  assert.deepEqual(weak.sources, ["https://alpha.com/about"]);
});

test("the same fact sheet always gives the same verdict", () => {
  const a = assessment({ differentiation: { angle: "partial" } });
  assert.deepEqual(run(a), run(a));
});

test("thresholds are configuration", () => {
  const strict = { ...defaultConfig.rubric, minPassedChecks: 6 };
  const verdict = judge(profile(), report(), assessment({ differentiation: { angle: "partial" } }), { round: 1, finalRound: false, config: strict });
  assert.equal(verdict.level, "not_yet"); // 5 of 6 pass, and a yes now takes all 6
});

// --- The verdict as the BuildDecision contract -------------------------------

test("only 'yes' is 'build'; the rest go back to the founder", () => {
  const yes = toBuildDecision(run(assessment({ differentiation: { angle: "partial" } })));
  assert.deepEqual([yes.level, yes.decision, yes.iterate_reason], ["yes", "build", null]);
  assert.equal(yes.checks.differentiation, "weak");
  assert.deepEqual(yes.scores, { market: 5, competition: 5, differentiation: 3, unit_economics: 5, willingness_to_pay: 5, founder_fit: 5 });
  assert.deepEqual(yes.score, { passed: 5, weak: 1, failed: 0, unknown: 0, total: 6, needed: 3 });

  const notYet = toBuildDecision(run(assessment(below)));
  assert.deepEqual([notYet.level, notYet.decision, notYet.iterate_reason], ["not_yet", "iterate", "weak_idea"]);
  assert.deepEqual(notYet.suggested_changes, ["Charge at least EUR 11.67 per customer per month."]);
  assert.deepEqual([notYet.checks.unit_economics, notYet.scores.unit_economics], ["fail", 2]);

  const no = toBuildDecision(run(assessment(sameOfferNoGap)));
  assert.deepEqual([no.level, no.decision, no.iterate_reason], ["no", "iterate", "weak_idea"]);
  assert.deepEqual(no.suggested_changes, ["Target bakeries instead"]);
  assert.deepEqual([no.checks.differentiation, no.scores.differentiation], ["fail", 1]);

  const cannotTell = toBuildDecision(run(thin()));
  assert.deepEqual([cannotTell.level, cannotTell.decision, cannotTell.iterate_reason], ["cannot_tell", "iterate", "missing_data"]);
  assert.deepEqual(cannotTell.insufficient_evidence, ["market", "differentiation", "unit_economics"]);
  assert.equal(cannotTell.questions_for_founder.length, 3);

  for (const decision of [yes, notYet, no, cannotTell]) BuildDecisionSchema.parse(decision);
});

test("every dimension gets a justification: the reasons, or the model's note when it passed", () => {
  const decision = toBuildDecision(run(assessment(below)));
  assert.equal(decision.justifications.length, 6);
  assert.match(decision.justifications.find((j) => j.dimension === "unit_economics")!.text, /below the price floor/);
  const wtp = decision.justifications.find((j) => j.dimension === "willingness_to_pay")!;
  assert.equal(wtp.text, "paying locations");
  assert.deepEqual(wtp.sources, ["https://alpha.com/about"]); // the invented URL is dropped
});

test("at the round cap a verdict other than yes is final", () => {
  const last = profile({ round: defaultConfig.maxRounds });
  const forced = decide(last, report(), thin(), defaultConfig);
  assert.equal(forced.level, "yes"); // no longer "can't tell"
  assert.equal(toBuildDecision(forced).final_recommendation, false); // a build is never "final"

  assert.equal(toBuildDecision(decide(last, report(), assessment(below), defaultConfig)).final_recommendation, true);
  assert.equal(toBuildDecision(decide(profile(), report(), assessment(below), defaultConfig)).final_recommendation, false);
});

test("every level has a meaning and a next step", () => {
  assert.deepEqual(Object.keys(LEVEL_MEANING), [...LEVELS]);
});

// --- What the evidence coverage adds: prices on one basis, and how far to trust the checks ------

const perUser = (name: string, price: number, currency = "USD"): Competitor =>
  competitor(name, price, currency, {
    pricing: { model: "subscription", tiers: [{ name: "Pro", price, currency, billing_period: "monthly", unit: "per user" }] },
  });

test("prices per user are compared at the customer's sourced size, and never at an assumed one", () => {
  const competitors = [perUser("Alpha", 4), perUser("Beta", 5), perUser("Gamma", 3, "EUR")];
  // A price per user is not comparable with a price per location: the fact sheet names no comparable plan.
  const rivals = ["Alpha", "Beta", "Gamma"].map((name) => ({ name, overlap: "direct" as const, scale: "small" as const, scale_source: null, comparable_tier: null }));
  const sheet = assessment({ competition: { rivals } });

  // No source says how big a café is: the scenarios are shown, marked as an assumption, and decide nothing.
  const assumed = run(sheet, { report: report({ competitors }) });
  assert.equal(assumed.metrics.market_prices, null);
  assert.equal(assumed.dimensions.unit_economics.result, "unknown");
  assert.deepEqual([assumed.metrics.price_scenarios!.basis, assumed.metrics.price_scenarios!.team_sizes], ["assumed", { small: 4, typical: 8, large: 12 }]);
  assert.deepEqual(assumed.metrics.price_scenarios!.typical, { count: 3, min: 24, median: 29.09, max: 36.36 });

  // A source does: USD 4 and 5 a user for six people are EUR 21.82 and 27.27 at 1.1, and Gamma is EUR 18.
  const customer_sizes = [
    { what: "employees per café", geography: "Finland", people: 6, kind: "official_statistic" as const, source: "https://stat.fi/size", quote: "6 employees on average" },
  ];
  const sourced = run(sheet, { report: report({ competitors, customer_sizes }) });
  assert.deepEqual(sourced.metrics.market_prices, { count: 3, min: 18, median: 21.82, max: 27.27 });
  assert.equal(sourced.metrics.price_scenarios!.basis, "sourced");
  assert.deepEqual(sourced.metrics.price_scenarios!.size_sources, ["https://stat.fi/size"]);
  assert.equal(sourced.dimensions.unit_economics.result, "pass");

  // The rules read them like any market price, and say what they are. At twice the usage the cost is EUR 7
  // and the floor EUR 23.33: above the median of those plans.
  const costly = run(assessment({ competition: { rivals }, unit_economics: { usage: [{ driver: "hosting and SMS", units_per_customer_per_month: 2 }] } }), {
    report: report({ competitors, customer_sizes }),
  });
  const flag = costly.flags.find((f) => f.dimension === "unit_economics")!;
  assert.equal(flag.rule, "unit_economics.premium_price_required");
  assert.match(flag.reason, /above the median of 3 competitor plans priced for a team of 6 people, the customer size the research sourced \(median EUR 21\.82/);
  assert.ok(flag.sources.includes("https://stat.fi/size"));

  // Plans charged the founder's way are still preferred where there are enough of them.
  assert.deepEqual(run(assessment(), { report: report({ customer_sizes }) }).metrics.market_prices, { count: 3, min: 25, median: 30, max: 40 });
});

const coverageWith = (levels: Record<string, "strong" | "medium" | "weak" | "unknown">) => ({
  classes: (
    ["competitors", "pricing", "differentiation", "customer_pain", "substitutes", "willingness_to_pay", "market_size", "customer_size", "distribution", "regulation", "category"] as const
  ).map((evidence_class) => {
    const level = levels[evidence_class] ?? "strong";
    return {
      evidence_class,
      level,
      status: level === "strong" || level === "medium" ? ("covered" as const) : ("exhausted" as const),
      facts: 3,
      sources: 3,
      independent_sources: 2,
      searches: 4,
      note: "note",
    };
  }),
  open: [],
  stop_reason: "exhausted" as const,
  stages: ["scout", "validate", "deep"],
});

const claimOf = (id: string, status: "supported" | "not_searchable" | "under_evidenced" | "mixed" | "no_evidence" | "contradicted", missing = "") => ({
  id,
  claim: `claim ${id}`,
  decision_check: "willingness_to_pay" as const,
  required_evidence: [],
  evidence_classes: ["willingness_to_pay" as const],
  minimum_sources: 2,
  independent_sources_required: 1,
  searchable: status !== "not_searchable",
  status,
  supporting: 1,
  contradicting: 0,
  independent_sources: 0,
  missing,
  sources: [],
});

test("the verdict says how far to trust it, without the evidence coverage changing a check", () => {
  const plain = run(assessment());
  // A report from before evidence coverage: nothing is added.
  assert.deepEqual([plain.confidence, plain.evidence, plain.assumptions], [undefined, undefined, undefined]);
  assert.equal("confidence" in toBuildDecision(plain), false);

  const thin = run(assessment(), {
    report: report({
      evidence_coverage: coverageWith({ willingness_to_pay: "weak", customer_pain: "weak", substitutes: "unknown", market_size: "unknown" }),
      claims: [
        claimOf("C1", "supported"),
        claimOf("C2", "not_searchable"),
        claimOf("C3", "under_evidenced", "1 of 2 sources"),
        claimOf("C4", "mixed", "1 source for it and 1 against"),
        claimOf("C5", "no_evidence"),
        claimOf("C6", "contradicted"),
      ],
    }),
  });
  // The same checks, the same level.
  assert.deepEqual([thin.level, tally(thin)], [plain.level, tally(plain)]);
  assert.equal(thin.confidence, "low");
  assert.deepEqual(thin.evidence!.map((e) => [e.dimension, e.level]), [
    ["market", "unknown"],
    // Nothing on substitutes, little on customer pain: the checks they support are read one step down.
    ["competition", "medium"],
    ["differentiation", "medium"],
    ["unit_economics", "strong"],
    ["willingness_to_pay", "weak"],
    ["founder_fit", "unknown"],
  ]);
  assert.match(thin.summary, /^Yes\. Passed 6 of 6 checks\. Confidence in the evidence: low\. The research found little to rest market, willingness to pay on\.$/);
  // What no page settled is handed on as what to test, each with the reason. A supported or contradicted claim is settled.
  assert.deepEqual(thin.assumptions!.map((a) => [a.claim_id, a.status, a.why]), [
    ["C2", "not_searchable", "No web page can settle this. Test it with customers."],
    ["C3", "under_evidenced", "Only partly supported: 1 of 2 sources."],
    ["C4", "mixed", "The sources disagree: 1 source for it and 1 against."],
    ["C5", "no_evidence", "The research looked and recorded nothing for or against it."],
  ]);

  const decision = toBuildDecision(thin);
  assert.equal(decision.confidence, "low");
  assert.equal(decision.evidence!.length, 6);
  assert.equal(decision.assumptions_to_test!.length, 4);
  assert.equal(decision.decision, "build");
  BuildDecisionSchema.parse(decision);

  const solid = run(assessment(), { report: report({ evidence_coverage: coverageWith({}) }) });
  assert.equal(solid.confidence, "high");
  assert.match(solid.summary, /Confidence in the evidence: high\. Every researched check rests on evidence the research covered\.$/);
});
