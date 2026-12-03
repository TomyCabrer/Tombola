import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClassStatus, Competitor, CustomerCount, EvidenceClass, MarketReport, PriceScenarios } from "../src/contracts";
import {
  assumptionsOf,
  collectGaps,
  counts,
  estimateFacts,
  estimateMarketPrice,
  estimateTargetCustomers,
  estimatedChecks,
  restsOnProxy,
  suggestPrice,
  type GapFacts,
} from "../src/unknowns";

// The numbers of the ShiftSwap run on Vadim's Qwen package: cafés counted in Sweden and Germany, and only
// all restaurant enterprises in Finland.

const count = (geography: string, value: number, match: CustomerCount["match"], segment: string): CustomerCount => ({
  segment,
  match,
  geography,
  count: value,
  year: 2025,
  kind: "official_statistic",
  source: `https://stats.example/${geography.toLowerCase()}/${match}`,
  quote: `${value} ${segment}`,
});

const finlandBroader = count("Finland", 13070, "broader", "restaurant enterprises");
const swedenCafes = count("Sweden", 6675, "target_segment", "cafés");
const swedenBroader = count("Sweden", 29698, "broader", "restaurants, catering and bars");
const germanyCafes = count("Germany", 11614, "target_segment", "cafés");

const competitor = (name: string): Competitor => ({
  name,
  url: `https://${name.toLowerCase()}.example`,
  positioning: `${name} does rotas`,
  target_customer: null,
  pricing: { model: "seat", tiers: [] },
  sources: [`https://${name.toLowerCase()}.example/pricing`],
});

const report = (over: Partial<MarketReport> = {}): MarketReport => ({
  competitors: [competitor("Tuntivo"), competitor("Mittpass"), competitor("Deputy")],
  market_size: [],
  signals: [],
  conflicts: [],
  coverage_met: true,
  coverage: { competitors: 3, competitors_with_pricing: 3, market_size_figures: 0, space_declared_empty: false, met: true, gaps: [] },
  unknowns: [],
  reasoning_summary: "",
  customer_counts: [finlandBroader, swedenCafes, swedenBroader, germanyCafes],
  addressable_customers: {
    total: 13070 + 6675 + 11614,
    target_segment_total: 6675 + 11614,
    by_geography: [finlandBroader, swedenCafes, germanyCafes],
    broader_geographies: ["Finland"],
    missing_geographies: [],
    method: "one count per geography",
  },
  ...over,
});

const scenarios = (over: Partial<PriceScenarios> = {}): PriceScenarios => ({
  team_sizes: { small: 4, typical: 8, large: 12 },
  basis: "sourced",
  size_sources: ["https://stats.example/employees-per-cafe"],
  currency: "EUR",
  plans: [
    { competitor: "Tuntivo", plan: "Tuntivo", charged: "per_head", monthly: { small: 20, typical: 40, large: 60 } },
    { competitor: "Mittpass", plan: "Mittpass", charged: "per_head", monthly: { small: 14, typical: 28, large: 42 } },
    { competitor: "Deputy", plan: "Lite", charged: "per_head", monthly: { small: 27, typical: 36, large: 54 } },
  ],
  typical: { count: 3, min: 28, median: 36, max: 40 },
  not_normalized: [],
  ...over,
});

const coverage = (statuses: Partial<Record<EvidenceClass, ClassStatus>>): NonNullable<MarketReport["evidence_coverage"]> => ({
  classes: Object.entries(statuses).map(([evidence_class, status]) => ({
    evidence_class: evidence_class as EvidenceClass,
    level: status === "covered" ? "medium" : "unknown",
    status: status!,
    facts: 0,
    sources: 0,
    independent_sources: 0,
    searches: 3,
    note: "",
  })),
  open: [],
  stop_reason: "exhausted",
  stages: ["scout", "validate", "deep"],
});

/** Every fact known: the baseline each test takes something away from. */
const facts = (over: Partial<GapFacts> = {}): GapFacts => {
  const r = over.report ?? report({ addressable_customers: null, customer_counts: [] });
  return {
    report: r,
    currency: "EUR",
    geographies: [],
    comparablePrices: { count: 3, min: 18, median: 30, max: 45 },
    hasUnitCosts: true,
    unitCost: 3.5,
    priceFloor: 11.67,
    founderPrice: 19,
    targetGrossMargin: 0.7,
    unsettled: {},
    estimates: { marketPrice: null, targetCustomers: [] },
    used: new Set(),
    ...over,
  };
};

// --- Estimators --------------------------------------------------------------

test("a market price from plans priced for a sourced team size is derived, with the range the team size gives", () => {
  const estimate = estimateMarketPrice(scenarios(), report().competitors, 2)!;
  assert.equal(estimate.grade, "derived");
  assert.equal(estimate.value, 36);
  assert.deepEqual([estimate.low, estimate.high], [20, 54]);
  assert.equal(estimate.currency, "EUR");
  assert.equal(estimate.inputs[0]!.value, 8);
  assert.equal(estimate.inputs[0]!.source, "https://stats.example/employees-per-cafe");
  assert.equal(estimate.inputs[1]!.source, "https://tuntivo.example/pricing");
  assert.match(estimate.assumption, /8 people/);
});

test("the same price from a default team size is assumed, and its input has no source", () => {
  const estimate = estimateMarketPrice(scenarios({ basis: "assumed", size_sources: [] }), report().competitors, 2)!;
  assert.equal(estimate.grade, "assumed");
  assert.equal(estimate.inputs[0]!.source, null);
  assert.match(estimate.assumption, /No source states this/);
});

test("no market price estimate from too few plans", () => {
  assert.equal(estimateMarketPrice(scenarios({ typical: null }), [], 2), null);
  assert.equal(estimateMarketPrice(scenarios(), [], 4), null);
  assert.equal(estimateMarketPrice(null, [], 2), null);
});

test("target customers where only a broader count exists: that count times the share from a geography with both", () => {
  const [finland, ...others] = estimateTargetCustomers(report());
  assert.equal(others.length, 0);
  assert.equal(finland!.geography, "Finland");
  assert.equal(finland!.estimate.value, Math.round((13070 * 6675) / 29698));
  assert.equal(finland!.estimate.grade, "proxy");
  // One reference geography gives one share: nothing to vary.
  assert.equal(finland!.estimate.low, undefined);
  assert.deepEqual(
    finland!.estimate.inputs.map((i) => i.value),
    [13070, 6675, 29698],
  );
  assert.match(finland!.estimate.assumption, /same share .* in Finland as in Sweden/);
});

test("two reference geographies give the median share and a range", () => {
  const germanyBroader = count("Germany", 46456, "broader", "hospitality enterprises");
  const [finland] = estimateTargetCustomers(report({ customer_counts: [finlandBroader, swedenCafes, swedenBroader, germanyCafes, germanyBroader] }));
  const [sweden, germany] = [6675 / 29698, 11614 / 46456];
  assert.equal(finland!.estimate.value, Math.round(13070 * ((sweden + germany) / 2)));
  assert.equal(finland!.estimate.low, Math.round(13070 * Math.min(sweden, germany)));
  assert.equal(finland!.estimate.high, Math.round(13070 * Math.max(sweden, germany)));
});

test("no target customer estimate without a geography that counts both, or with nothing broader to fill", () => {
  assert.deepEqual(estimateTargetCustomers(report({ customer_counts: [finlandBroader, swedenCafes, germanyCafes] })), []);
  assert.deepEqual(estimateTargetCustomers(report({ addressable_customers: null })), []);
  // A "broader" count smaller than the target count is not a population the target is a share of.
  const tooSmall = count("Sweden", 5000, "broader", "restaurants");
  assert.deepEqual(estimateTargetCustomers(report({ customer_counts: [finlandBroader, swedenCafes, tooSmall] })), []);
});

test("the suggested price is the higher of the floor and the market median, rounded up", () => {
  const at = (priceFloor: number | null, marketMedian: number | null) => suggestPrice({ priceFloor, marketMedian, marketIs: "comparable competitor plans", currency: "EUR" });
  assert.equal(at(11.67, 30.5)!.value, 31);
  assert.equal(at(11.67, 9)!.value, 12);
  assert.equal(at(11.67, null)!.value, 12);
  assert.equal(at(null, 30.5)!.value, 31);
  assert.equal(at(null, null), null);
  assert.equal(at(11.67, 30.5)!.inputs.length, 2);
});

test("an estimate is made only where the fact is missing", () => {
  const withFact = estimateFacts({ report: report(), comparablePrices: { count: 3, min: 18, median: 30, max: 45 }, scenarios: scenarios(), minPricePoints: 2 });
  assert.equal(withFact.marketPrice, null);
  const without = estimateFacts({ report: report(), comparablePrices: null, scenarios: scenarios(), minPricePoints: 2 });
  assert.equal(without.marketPrice!.value, 36);
  assert.equal(without.targetCustomers.length, 1);
});

test("an assumed estimate never counts, whatever the setting", () => {
  assert.equal(counts("derived", ["derived", "proxy"]), true);
  assert.equal(counts("proxy", ["derived"]), false);
  assert.equal(counts("derived", []), false);
  assert.equal(counts("assumed", ["derived", "proxy", "assumed"]), false);
});

// --- The gap list ------------------------------------------------------------

test("no gaps when every fact is there", () => {
  assert.deepEqual(collectGaps(facts()), []);
});

test("a derived market price the rules read is listed as estimated and used, with a question to confirm it", () => {
  const estimates = estimateFacts({ report: report(), comparablePrices: null, scenarios: scenarios(), minPricePoints: 2 });
  const gaps = collectGaps(facts({ comparablePrices: null, estimates: { ...estimates, targetCustomers: [] }, used: new Set(["market_price"]) }));
  const gap = gaps.find((g) => g.id === "market_price")!;
  assert.equal(gap.dimension, "unit_economics");
  assert.deepEqual([gap.route, gap.status, gap.estimate!.grade, gap.estimate!.used], ["derive", "estimated", "derived", true]);
  assert.equal(gap.question, gap.estimate!.verify);
  assert.deepEqual(estimatedChecks(gaps), ["unit_economics"]);
  assert.equal(assumptionsOf(gaps).length, 1);
  assert.equal(restsOnProxy(gaps), false);
});

test("a derived estimate the rules did not read is listed, not used", () => {
  const estimates = estimateFacts({ report: report(), comparablePrices: null, scenarios: scenarios(), minPricePoints: 2 });
  const gaps = collectGaps(facts({ comparablePrices: null, estimates: { ...estimates, targetCustomers: [] } }));
  const gap = gaps.find((g) => g.id === "market_price")!;
  assert.equal(gap.estimate!.used, false);
  assert.equal(gap.question, undefined);
  assert.deepEqual(estimatedChecks(gaps), []);
});

test("an assumed market price is shown under the route 'assume' and never used", () => {
  const assumed = scenarios({ basis: "assumed", size_sources: [] });
  const estimates = estimateFacts({ report: report(), comparablePrices: null, scenarios: assumed, minPricePoints: 2 });
  const gaps = collectGaps(facts({ comparablePrices: null, estimates: { ...estimates, targetCustomers: [] }, used: new Set(["market_price"]) }));
  const gap = gaps.find((g) => g.id === "market_price")!;
  assert.deepEqual([gap.route, gap.status, gap.estimate!.grade, gap.estimate!.used], ["assume", "estimated", "assumed", false]);
  assert.deepEqual(estimatedChecks(gaps), []);
});

test("a market price nobody can estimate goes back to the search queue while pricing is still open", () => {
  const open = report({ evidence_coverage: coverage({ pricing: "open", customer_size: "exhausted" }), addressable_customers: null, customer_counts: [] });
  const gap = collectGaps(facts({ report: open, comparablePrices: null }))[0]!;
  assert.deepEqual([gap.id, gap.route, gap.status, gap.estimate], ["market_price", "search", "queued", undefined]);
  assert.deepEqual(gap.links!.evidence_classes, ["pricing", "customer_size"]);
});

test("a proxy count of target customers is listed per geography and lowers confidence when used", () => {
  const r = report();
  const estimates = estimateFacts({ report: r, comparablePrices: { count: 3, min: 18, median: 30, max: 45 }, scenarios: null, minPricePoints: 2 });
  const gaps = collectGaps(facts({ report: r, geographies: ["Finland", "Sweden", "Germany"], estimates, used: new Set(["target_customers:Finland"]) }));
  assert.deepEqual(
    gaps.map((g) => g.id),
    ["target_customers:Finland"],
  );
  assert.deepEqual([gaps[0]!.route, gaps[0]!.estimate!.grade, gaps[0]!.estimate!.used], ["derive", "proxy", true]);
  assert.match(gaps[0]!.fact, /only a broader population/);
  assert.deepEqual(estimatedChecks(gaps), ["market"]);
  assert.equal(restsOnProxy(gaps), true);
});

test("a geography with no count at all, and a report with no counts, are gaps for the research", () => {
  const missing = report({ addressable_customers: { ...report().addressable_customers!, broader_geographies: [], missing_geographies: ["Norway"] } });
  const gap = collectGaps(facts({ report: missing }))[0]!;
  assert.deepEqual([gap.id, gap.route, gap.status], ["target_customers:Norway", "search", "queued"]);
  assert.match(gap.fact, /no count was found/);

  const none = collectGaps(facts({ geographies: ["Finland", "Sweden"] }));
  assert.deepEqual(
    none.map((g) => g.id),
    ["target_customers:Finland", "target_customers:Sweden"],
  );
});

test("the founder's price is asked for, with a suggestion and what is known", () => {
  const gap = collectGaps(facts({ founderPrice: null })).find((g) => g.id === "founder_price")!;
  assert.deepEqual([gap.route, gap.status], ["ask_founder", "asked"]);
  assert.equal(gap.suggestion!.value, 30);
  assert.equal(gap.estimate, undefined);
  assert.match(gap.question!, /^Comparable competitor plans cost about 30 EUR a month, and anything from 11\.67 EUR covers your cost at a 70% margin\. What will you charge/);
  assert.match(gap.question!, /30 EUR would fit both\.$/);
});

test("the suggestion rests on an estimated market price only when the rules read it", () => {
  const estimates = estimateFacts({ report: report(), comparablePrices: null, scenarios: scenarios(), minPricePoints: 2 });
  const base = { comparablePrices: null, founderPrice: null, estimates: { ...estimates, targetCustomers: [] } };
  const read = collectGaps(facts({ ...base, used: new Set(["market_price"]) })).find((g) => g.id === "founder_price")!;
  assert.equal(read.suggestion!.value, 36);
  const notRead = collectGaps(facts(base)).find((g) => g.id === "founder_price")!;
  assert.equal(notRead.suggestion!.value, 12);
  assert.match(notRead.suggestion!.formula, /No competitor price/);
  // The price no rule read is still put to the founder, with the assumption it rests on.
  assert.match(notRead.question!, /12 EUR would be a starting point\. If a typical customer has 8 people, competitor plans would cost about 20 to 54 EUR a month\.$/);
  assert.doesNotMatch(read.question!, /If a typical customer/);

  const assumed = estimateFacts({ report: report(), comparablePrices: null, scenarios: scenarios({ basis: "assumed", size_sources: [] }), minPricePoints: 2 });
  const defaulted = collectGaps(facts({ ...base, estimates: { ...assumed, targetCustomers: [] } })).find((g) => g.id === "founder_price")!;
  assert.match(defaulted.question!, /If a typical customer has 8 people, which no source states, competitor plans would cost/);
});

test("what only the founder knows is asked, never estimated", () => {
  const gaps = collectGaps(
    facts({
      hasUnitCosts: false,
      unitCost: null,
      priceFloor: null,
      unsettled: { founder_fit: "The profile does not say what edge the founder has.", differentiation: "The profile does not say what makes this different." },
    }),
  );
  assert.deepEqual(
    gaps.map((g) => [g.id, g.route, g.status]),
    [
      ["unit_cost", "ask_founder", "asked"],
      ["stated_difference", "ask_founder", "asked"],
      ["founder_edge", "ask_founder", "asked"],
    ],
  );
  assert.ok(gaps.every((g) => g.estimate === undefined && g.question));

  const usage = collectGaps(facts({ unitCost: null, priceFloor: null }));
  assert.deepEqual(
    usage.map((g) => g.id),
    ["units_per_customer"],
  );
});

test("what only the research can find is routed by how the evidence stands", () => {
  const unsettled = { market: "No sourced market-size figure.", competition: "No competitors found.", willingness_to_pay: "No sign of customers paying." };
  const route = (r: MarketReport) => collectGaps(facts({ report: r, unsettled })).map((g) => [g.id, g.route, g.status]);
  const bare = { addressable_customers: null, customer_counts: [] };

  assert.deepEqual(route(report({ ...bare, evidence_coverage: coverage({ market_size: "open", competitors: "exhausted", willingness_to_pay: "not_searchable" }) })), [
    ["market_figure", "search", "queued"],
    ["competitors_found", "open", "open"],
    ["payment_sign", "test_with_customers", "asked"],
  ]);
  // A report from before the evidence was graded: the next round searches again.
  assert.deepEqual(route(report(bare)), [
    ["market_figure", "search", "queued"],
    ["competitors_found", "search", "queued"],
    ["payment_sign", "search", "queued"],
  ]);
});

test("a gap points at the research's own open questions and unsettled claims", () => {
  const r = report({
    addressable_customers: null,
    customer_counts: [],
    open_questions: [
      { id: "oq1", fact: "What cafés pay for rota tools", evidence_class: "willingness_to_pay", searchable: true },
      { id: "oq2", fact: "Notice rules for shift changes", evidence_class: "regulation", searchable: true },
    ],
    claims: [
      {
        id: "c4",
        claim: "Cafés would pay a flat price per location",
        decision_check: "willingness_to_pay",
        required_evidence: [],
        evidence_classes: ["willingness_to_pay"],
        minimum_sources: 2,
        independent_sources_required: 1,
        searchable: false,
        status: "not_searchable",
        supporting: 0,
        contradicting: 0,
        independent_sources: 0,
        missing: "",
        sources: [],
      },
    ],
  });
  const gap = collectGaps(facts({ report: r, unsettled: { willingness_to_pay: "No sign of customers paying." } }))[0]!;
  assert.deepEqual(gap.links, { evidence_classes: ["willingness_to_pay"], open_question_ids: ["oq1"], claim_ids: ["c4"] });
});
