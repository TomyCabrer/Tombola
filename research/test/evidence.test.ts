import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultConfig, loadConfig, stageCap } from "../src/config";
import type { Competitor, CustomerCount, CustomerSize, Signal } from "../src/contracts";
import {
  NO_SEARCH_STATE,
  annotateSignals,
  claimLedger,
  confidenceOf,
  coverageOf,
  criteriaCounts,
  dimensionEvidence,
  gradeEvidence,
  openClasses,
  publisherOf,
  type EvidenceInput,
  type PlannedClaim,
} from "../src/evidence";
import { chargedPer, monthlyCost, priceScenarios, teamSizes } from "../src/normalize";
import { YieldLog } from "../src/yield";

// --- Who published a source --------------------------------------------------------

const competitor = (name: string, over: Partial<Competitor> = {}): Competitor => ({
  name,
  url: `https://${name.toLowerCase()}.com`,
  positioning: `${name} does rotas`,
  target_customer: null,
  pricing: { model: "unknown", tiers: [] },
  sources: [`https://${name.toLowerCase()}.com`],
  ...over,
});

test("code decides who published a page where the address tells: a vendor's own site, a review site, a forum", () => {
  const vendors = new Set(["alpha.com"]);
  // The model called the vendor's blog "media": the address says otherwise.
  assert.equal(publisherOf("https://blog.alpha.com/why-rotas-hurt", "media", vendors), "vendor");
  assert.equal(publisherOf("https://www.capterra.fi/software/1/alpha", "vendor", vendors), "review_site");
  assert.equal(publisherOf("https://www.g2.com/products/alpha/reviews", undefined, vendors), "review_site");
  assert.equal(publisherOf("https://www.reddit.com/r/restaurateur/1", "media", vendors), "buyer_or_user");
  // Anything else is as the model read it, and "other" when it did not say.
  assert.equal(publisherOf("https://stat.fi/cafes", "official", vendors), "official");
  assert.equal(publisherOf("https://pos-vendor.com/blog", "vendor", vendors), "vendor");
  assert.equal(publisherOf("https://somewhere.org/x", undefined, vendors), "other");

  const [own, review] = annotateSignals(
    [
      { claim: "Owners lose hours to swaps", source: "https://alpha.com/blog/swaps", kind: "pain", publisher: "media" },
      { claim: "Too expensive for a small team", source: "https://www.g2.com/products/alpha/reviews", kind: "competitor_weakness" },
    ],
    [competitor("Alpha")],
  );
  assert.deepEqual([own!.publisher, own!.independent], ["vendor", false]);
  assert.deepEqual([review!.publisher, review!.independent], ["review_site", true]);
});

// --- Grading -------------------------------------------------------------------------

const signal = (kind: Signal["kind"], source: string, over: Partial<Signal> = {}): Signal => ({ claim: `${kind} at ${source}`, source, kind, ...over });
const count = (geography: string, match: CustomerCount["match"]): CustomerCount => ({
  segment: "cafés",
  match,
  geography,
  count: 1000,
  year: 2025,
  kind: "official_statistic",
  source: `https://stat.example/${geography}`,
  quote: "1,000 cafés",
});

function grade(over: Partial<EvidenceInput> = {}) {
  const input: EvidenceInput = {
    competitors: [],
    marketSize: [],
    customerCounts: [],
    customerSizes: [],
    signals: [],
    geographies: ["Finland", "Sweden"],
    statedDifference: "One flat price per location",
    differenceSearches: 0,
    spaceDeclaredEmpty: false,
    ...over,
  };
  const graded = gradeEvidence({ ...input, signals: annotateSignals(input.signals, input.competitors) }, defaultConfig);
  return Object.fromEntries(graded.map((g) => [g.evidence_class, g]));
}

test("with nothing recorded every kind of evidence is unknown", () => {
  const graded = grade();
  assert.deepEqual([...new Set(Object.values(graded).map((g) => g.level))], ["unknown"]);
  assert.equal(Object.keys(graded).length, 11);
});

test("what customers suffer and pay needs someone other than a vendor saying it", () => {
  const alpha = competitor("Alpha");
  // Two facts, both from the vendor's own pages: recorded, but weak.
  const vendorOnly = grade({
    competitors: [alpha],
    signals: [signal("pain", "https://alpha.com/blog/1"), signal("pain", "https://alpha.com/blog/2")],
  });
  assert.equal(vendorOnly.customer_pain!.level, "weak");
  assert.equal(vendorOnly.customer_pain!.independent_sources, 0);
  assert.match(vendorOnly.customer_pain!.note, /2 facts from 0 independent sites and 1 vendor site/);

  // One of them from a forum: covered.
  const mixed = grade({
    competitors: [alpha],
    signals: [signal("pain", "https://alpha.com/blog/1"), signal("competitor_weakness", "https://www.reddit.com/r/cafe/1")],
  });
  assert.equal(mixed.customer_pain!.level, "medium");

  // Four facts from two independent sites: more of the same would not change it.
  const strong = grade({
    competitors: [alpha],
    signals: [
      signal("pain", "https://www.reddit.com/r/cafe/1"),
      signal("pain", "https://www.reddit.com/r/cafe/2"),
      signal("competitor_weakness", "https://www.g2.com/products/alpha/reviews"),
      signal("competitor_weakness", "https://www.g2.com/products/beta/reviews"),
    ],
  });
  assert.equal(strong.customer_pain!.level, "strong");
});

test("a price list shows a price exists, not that a customer pays it", () => {
  const priced = competitor("Alpha", { pricing: { model: "subscription", tiers: [{ name: "Pro", price: 29, currency: "EUR", billing_period: "monthly", unit: "per location" }] } });
  const graded = grade({ competitors: [priced] });
  assert.equal(graded.pricing!.level, "medium");
  assert.equal(graded.willingness_to_pay!.level, "weak");
  assert.match(graded.willingness_to_pay!.note, /vendors charge for it, but no source shows a customer paying/);

  const paying = grade({
    competitors: [priced],
    signals: [signal("payment", "https://www.reddit.com/r/cafe/1"), signal("traction", "https://alpha.com/about")],
  });
  assert.equal(paying.willingness_to_pay!.level, "medium");
});

test("the founder's difference is covered by having looked: searches for who offers it, and the products checked", () => {
  const products = ["Alpha", "Beta", "Gamma", "Delta"].map((name) => competitor(name));
  const checked = (c: Competitor): Competitor => ({ ...c, offers_difference: { answer: "no", quote: null, source: c.url } });

  assert.equal(grade({ competitors: products }).differentiation!.level, "unknown");
  assert.equal(grade({ competitors: products, differenceSearches: 3 }).differentiation!.level, "weak");
  assert.equal(grade({ competitors: [...products.slice(0, 2).map(checked), ...products.slice(2)], differenceSearches: 3 }).differentiation!.level, "medium");
  assert.equal(grade({ competitors: products.map(checked), differenceSearches: 3 }).differentiation!.level, "strong");
  // A substitute is not a product to check for the difference.
  const withSubstitute = grade({ competitors: [...products.map(checked), competitor("Sheets", { role: "substitute" })], differenceSearches: 3 });
  assert.equal(withSubstitute.differentiation!.level, "strong");

  // No difference stated: nothing to look for, and it is not counted as open.
  const none = grade({ statedDifference: null });
  assert.equal(none.differentiation!.applies, false);
  const coverage = coverageOf(Object.values(none), NO_SEARCH_STATE);
  assert.equal(coverage.find((c) => c.evidence_class === "differentiation")!.status, "not_applicable");
  assert.equal(openClasses(coverage).includes("differentiation"), false);
});

test("market size is strong only with the target customers counted in every geography", () => {
  assert.equal(grade({ customerCounts: [count("Finland", "target_segment"), count("Sweden", "target_segment")] }).market_size!.level, "strong");
  const broader = grade({ customerCounts: [count("Finland", "target_segment"), count("Sweden", "broader")] });
  assert.equal(broader.market_size!.level, "medium");
  assert.match(broader.market_size!.note, /counted in 1 of 2 geographies, only a broader count in Sweden/);
  assert.equal(grade({ customerCounts: [count("Sweden", "broader")] }).market_size!.level, "weak");
});

test("block A's three criteria: a substitute, a buyer who is not a vendor, independent sources naming the category", () => {
  const competitors = [competitor("Alpha"), competitor("Sheets", { role: "substitute" })];
  const counted = criteriaCounts(
    [
      signal("substitute", "https://www.reddit.com/r/cafe/1", { subject: "WhatsApp group" }),
      signal("substitute", "https://trade.example/rotas", { subject: "whatsapp group" }),
      signal("payment", "https://alpha.com/case-study"),
      signal("payment", "https://www.reddit.com/r/cafe/2"),
      signal("category", "https://trade.example/rotas"),
      signal("category", "https://trade.example/tools"),
      signal("category", "https://alpha.com"),
    ],
    competitors,
  );
  // The same substitute named twice counts once; the spreadsheet recorded as a competitor is one too.
  assert.equal(counted.substitutes, 2);
  // The vendor's case study is not a buyer speaking.
  assert.equal(counted.buyer_payment_observations, 1);
  // Two pages of one publisher count once, and the vendor's own page not at all.
  assert.equal(counted.category_sources, 1);
});

// --- Coverage and stopping ------------------------------------------------------------

test("a kind of evidence that is not covered is open until it is searched out or cannot be searched", () => {
  const graded = Object.values(grade({ competitors: [competitor("Alpha")] }));
  const status = (state = NO_SEARCH_STATE) => Object.fromEntries(coverageOf(graded, state).map((c) => [c.evidence_class, c.status]));
  assert.equal(status().regulation, "open");
  assert.equal(status({ searches: { regulation: 2 }, exhausted: new Set(["regulation"]), notSearchable: new Set() }).regulation, "exhausted");
  assert.equal(status({ searches: {}, exhausted: new Set(), notSearchable: new Set(["distribution"]) }).distribution, "not_searchable");
  // A covered kind stays covered whatever the searching says.
  const covered = coverageOf(Object.values(grade({ competitors: ["A", "B", "C", "D", "E"].map((n) => competitor(n)) })), {
    searches: { competitors: 9 },
    exhausted: new Set(["competitors"]),
    notSearchable: new Set(),
  }).find((c) => c.evidence_class === "competitors")!;
  assert.deepEqual([covered.level, covered.status, covered.searches], ["strong", "covered", 9]);
});

// --- The evidence matrix --------------------------------------------------------------

const claim = (id: string, over: Partial<PlannedClaim> = {}): PlannedClaim => ({
  id,
  claim: `claim ${id}`,
  decision_check: "willingness_to_pay",
  required_evidence: ["complaints from small businesses"],
  evidence_classes: ["customer_pain"],
  minimum_sources: 2,
  independent_sources_required: 1,
  searchable: true,
  ...over,
});

test("a claim stands as its recorded sources say, counted by code", () => {
  const tied = (id: string, stance: "supports" | "contradicts", source: string, independent = true): Signal => ({
    claim: "x",
    source,
    kind: "pain",
    claims: [{ id, stance }],
    independent,
  });
  const ledger = claimLedger(
    [claim("C1"), claim("C2"), claim("C3"), claim("C4"), claim("C5"), claim("C6", { searchable: false }), claim("C7", { independent_sources_required: 0 })],
    [
      // C1: two pages, one of them independent.
      tied("C1", "supports", "https://www.reddit.com/r/cafe/1"),
      tied("C1", "supports", "https://alpha.com/blog", false),
      // C2: two facts from one vendor page are one source, and not an independent one.
      tied("C2", "supports", "https://alpha.com/blog", false),
      { ...tied("C2", "supports", "https://alpha.com/blog", false), claim: "y" },
      // C3: one page shows otherwise.
      tied("C3", "contradicts", "https://beta.com/features", false),
      // C4: sources on both sides.
      tied("C4", "supports", "https://www.reddit.com/r/cafe/2"),
      tied("C4", "contradicts", "https://beta.com/features", false),
      // C7: about what vendors sell, so their own pages are the source.
      tied("C7", "supports", "https://alpha.com/pricing", false),
      tied("C7", "supports", "https://beta.com/pricing", false),
    ],
  );
  const by = Object.fromEntries(ledger.map((c) => [c.id, c]));
  assert.equal(by.C1!.status, "supported");
  assert.deepEqual([by.C2!.status, by.C2!.supporting, by.C2!.missing], ["under_evidenced", 1, "1 of 2 sources, 0 of 1 independent source"]);
  assert.equal(by.C3!.status, "contradicted");
  assert.deepEqual([by.C4!.status, by.C4!.missing], ["mixed", "1 source for it and 1 against"]);
  assert.equal(by.C5!.status, "no_evidence");
  assert.equal(by.C6!.status, "not_searchable");
  assert.equal(by.C7!.status, "supported");
  assert.deepEqual(by.C4!.sources, ["https://www.reddit.com/r/cafe/2", "https://beta.com/features"]);
});

test("confidence follows how well the evidence behind each check was covered", () => {
  const coverage = (levels: Record<string, "strong" | "medium" | "weak" | "unknown">) => ({
    classes: coverageOf(Object.values(grade()), NO_SEARCH_STATE).map((c) => ({
      ...c,
      level: levels[c.evidence_class] ?? "strong",
      status: "covered" as const,
    })),
    open: [],
    stop_reason: "covered" as const,
    stages: ["scout"],
  });

  const all = dimensionEvidence(coverage({}));
  assert.equal(confidenceOf(all), "high");
  // The founder's fit rests on the profile: it is listed, but not counted for or against.
  assert.deepEqual(all.find((e) => e.dimension === "founder_fit")!.classes, []);

  // Thin supporting evidence takes a strong reading down one step, which alone does not lower the confidence.
  const thinSupport = dimensionEvidence(coverage({ customer_size: "unknown" }));
  assert.equal(thinSupport.find((e) => e.dimension === "unit_economics")!.level, "medium");
  assert.equal(confidenceOf(thinSupport), "high");
  assert.equal(confidenceOf(dimensionEvidence(coverage({ customer_size: "unknown", substitutes: "weak", customer_pain: "weak" }))), "medium");

  assert.equal(confidenceOf(dimensionEvidence(coverage({ willingness_to_pay: "weak" }))), "medium");
  assert.equal(confidenceOf(dimensionEvidence(coverage({ willingness_to_pay: "weak", market_size: "unknown" }))), "low");
});

// --- Yield: what each search brought in -----------------------------------------------

test("a recorded fact is credited to the search that first returned the page it cites", () => {
  const log = new YieldLog();
  log.stage = "scout";
  const first = log.noteSearch("rota software", ["https://alpha.com", "https://beta.com/a"], { family: "competitors", by: "program" });
  const second = log.noteSearch("työvuorosuunnittelu", ["https://alpha.com", "https://beta.com/b", "https://gamma.fi"], { family: "competitors", language: "fi" });
  assert.deepEqual([first.new_urls, first.new_sites, second.new_urls, second.new_sites], [2, 2, 2, 1]);
  assert.deepEqual([second.stage, second.by, second.language], ["scout", "model", "fi"]);

  log.noteRead("https://gamma.fi/");
  log.noteRead("https://gamma.fi");
  log.noteRead("https://never-searched.com");
  assert.equal(second.pages_read, 1);

  // One record citing two pages of the same search counts once; a page no search returned earns no credit.
  log.credit(["https://alpha.com", "https://beta.com/a"], "competitor:Alpha");
  log.credit(["https://alpha.com"], "competitor:Alpha");
  log.credit(["https://gamma.fi", "https://never-searched.com"], "competitor:Gamma");
  assert.deepEqual([first.facts, second.facts], [1, 1]);

  const [family] = log.families(3);
  assert.deepEqual([family!.searches, family!.new_sites, family!.pages_read, family!.facts, family!.units_per_fact], [2, 3, 1, 2, 1.5]);
});

test("a family that keeps returning the same pages is repeating", () => {
  const log = new YieldLog();
  log.noteSearch("a", ["https://one.com", "https://two.com"], { family: "regulation" });
  assert.equal(log.isRepeating("regulation", 3), false);
  log.noteSearch("b", ["https://one.com", "https://two.com"], { family: "regulation" });
  log.noteSearch("c", ["https://one.com", "https://three.com"], { family: "regulation" });
  // Three new pages across the last three searches.
  assert.equal(log.isRepeating("regulation", 3), false);
  log.noteSearch("d", ["https://two.com"], { family: "regulation" });
  assert.equal(log.isRepeating("regulation", 3), true);
});

test("at the end of a stage, a family searched enough without a fact is exhausted, unless its evidence got covered", () => {
  const giveUpAfter = { ...defaultConfig.evidence.giveUpAfter, regulation: 2, distribution: 2, category: 2 };
  const log = new YieldLog();
  for (const family of ["regulation", "distribution", "category"] as const) {
    log.noteSearch(`${family} 1`, [`https://${family}.example/1`], { family });
    log.noteSearch(`${family} 2`, [`https://${family}.example/2`], { family });
  }
  log.noteSearch("pricing 1", ["https://pricing.example/1"], { family: "pricing" });
  log.credit(["https://distribution.example/2"], "signal:pos marketplaces");

  // Regulation: two searches, nothing recorded, still unknown. Distribution yielded a fact. Category got covered
  // from pages other searches found. Pricing has not been searched enough to give up on.
  const levels = { regulation: "unknown", distribution: "weak", category: "medium", pricing: "unknown" } as const;
  assert.deepEqual(log.closeStage(levels, giveUpAfter, 3), ["regulation"]);
  assert.equal(log.isExhausted("regulation"), true);
  // Marked once.
  assert.deepEqual(log.closeStage(levels, giveUpAfter, 3), []);
});

// --- Prices on one basis ---------------------------------------------------------------

const tier = (over: Partial<Competitor["pricing"]["tiers"][number]> = {}) => ({
  name: "Pro",
  price: 4 as number | null,
  currency: "EUR" as string | null,
  billing_period: "monthly" as const,
  unit: "per user" as string | null,
  ...over,
});

test("a price per user and a flat price are told apart, in the languages vendors write in", () => {
  for (const unit of ["per user", "per employee", "pro Mitarbeiter", "per användare", "per käyttäjä", "per active staff member"]) assert.equal(chargedPer(unit), "per_head", unit);
  for (const unit of ["per location", "per account", "pro Standort", "per toimipaikka", null, ""]) assert.equal(chargedPer(unit), "flat", String(unit));
  assert.equal(chargedPer("per 1,000 SMS"), null);
});

test("what a plan costs a customer a month: headcount, minimum seats, base fee, annual prices", () => {
  assert.deepEqual(monthlyCost(tier(), 8), { amount: 32, charged: "per_head" });
  // A minimum of ten users is what a team of eight is billed for.
  assert.deepEqual(monthlyCost(tier({ minimum_units: 10 }), 8), { amount: 40, charged: "per_head" });
  assert.deepEqual(monthlyCost(tier({ base_fee: 15 }), 8), { amount: 47, charged: "per_head" });
  assert.deepEqual(monthlyCost(tier({ price: 39, unit: "per location" }), 8), { amount: 39, charged: "flat" });
  assert.deepEqual(monthlyCost(tier({ price: 480, unit: "per location", billing_period: "yearly" }), 8), { amount: 40, charged: "flat" });
  assert.match((monthlyCost(tier({ unit: "per shift" }), 8) as { reason: string }).reason, /per shift/);
  assert.match((monthlyCost(tier({ price: null }), 8) as { reason: string }).reason, /no public price/);
});

const size = (people: number, over: Partial<CustomerSize> = {}): CustomerSize => ({
  what: "employees per café",
  geography: "Finland",
  people,
  kind: "official_statistic",
  source: `https://stat.example/size-${people}`,
  quote: `${people} employees`,
  ...over,
});

test("team sizes come from sourced customer sizes, and are an assumption that says so when there are none", () => {
  assert.deepEqual(teamSizes([], [4, 8, 12]), { team_sizes: { small: 4, typical: 8, large: 12 }, basis: "assumed", size_sources: [] });
  // One figure with a range.
  assert.deepEqual(teamSizes([size(6, { low: 3, high: 15 })], [4, 8, 12]).team_sizes, { small: 3, typical: 6, large: 15 });
  // One figure without a range: half and one and a half times it stand in.
  const single = teamSizes([size(6)], [4, 8, 12]);
  assert.deepEqual([single.team_sizes, single.basis, single.size_sources], [{ small: 3, typical: 6, large: 9 }, "sourced", ["https://stat.example/size-6"]]);
  // Several: the median, and the widest range they give.
  assert.deepEqual(teamSizes([size(5), size(7), size(12)], [4, 8, 12]).team_sizes, { small: 5, typical: 7, large: 12 });
});

test("each competitor's entry plan is priced for a small, a typical and a large team", () => {
  const priced = (name: string, tiers: Competitor["pricing"]["tiers"]): Competitor => competitor(name, { pricing: { model: "subscription", tiers } });
  const scenarios = priceScenarios({
    competitors: [
      { competitor: priced("PerUser", [tier({ name: "Starter", price: 3, minimum_units: 5 }), tier({ name: "Pro", price: 5 })]) },
      { competitor: priced("Flat", [tier({ name: "Location", price: 39, unit: "per location", currency: "USD" })]) },
      // The fact sheet names the plan that does what the idea does: it is taken over a cheaper one.
      { competitor: priced("Named", [tier({ name: "Lite", price: 1 }), tier({ name: "Teams", price: 6 })]), plan: "Teams" },
      { competitor: priced("Usage", [tier({ name: "PayG", price: 0.1, unit: "per shift" })]) },
      { competitor: competitor("NoPrice") },
    ],
    sizes: [size(8, { low: 4, high: 12 })],
    defaultTeamSizes: [4, 8, 12],
    currency: "EUR",
    convert: (value, from, to) => (from === to ? value : from === "USD" && to === "EUR" ? value * 0.9 : null),
  })!;

  assert.deepEqual([scenarios.basis, scenarios.team_sizes], ["sourced", { small: 4, typical: 8, large: 12 }]);
  assert.deepEqual(
    scenarios.plans.map((p) => [p.competitor, p.plan, p.charged, p.monthly.small, p.monthly.typical, p.monthly.large]),
    [
      // Five users are billed even for a team of four.
      ["PerUser", "Starter", "per_head", 15, 24, 36],
      ["Flat", "Location", "flat", 35.1, 35.1, 35.1],
      ["Named", "Teams", "per_head", 24, 48, 72],
    ],
  );
  assert.deepEqual(scenarios.typical, { count: 3, min: 24, median: 35.1, max: 48 });
  assert.deepEqual(scenarios.not_normalized.map((p) => p.competitor), ["Usage"]);

  assert.equal(priceScenarios({ competitors: [{ competitor: competitor("NoPrice") }], sizes: [], defaultTeamSizes: [4, 8, 12], currency: "EUR", convert: (v) => v }), null);
});

// --- Stage budgets ----------------------------------------------------------------------

test("each stage may spend up to its share of the budget, added to what the earlier ones had", () => {
  const { keenable } = defaultConfig;
  assert.deepEqual([stageCap(keenable, "scout"), stageCap(keenable, "validate"), stageCap(keenable, "deep")], [25, 65, 100]);
  // Block A's queued searches are paid on top, from the first stage on.
  const queued = { ...keenable, budget: 109, queuedSearches: 9 };
  assert.deepEqual([stageCap(queued, "scout"), stageCap(queued, "validate"), stageCap(queued, "deep")], [34, 74, 109]);

  assert.equal(loadConfig({}, { RESEARCH_DEPTH: "Validate", KEENABLE_BUDGET: "60" }).keenable.depth, "validate");
  assert.equal(loadConfig({}, { RESEARCH_DEPTH: "Validate", KEENABLE_BUDGET: "60" }).keenable.budget, 60);
  assert.equal(loadConfig({}, { RESEARCH_DEPTH: "everything" }).keenable.depth, "scout");
  assert.equal(defaultConfig.keenable.depth, "scout");
  // An explicit override (the --depth flag) wins over the environment.
  assert.equal(loadConfig({ keenable: { depth: "deep" } }, { RESEARCH_DEPTH: "validate" }).keenable.depth, "deep");
});
