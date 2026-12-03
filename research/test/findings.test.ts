import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultConfig } from "../src/config";
import type { MarketReport } from "../src/contracts";
import { Findings, type CompetitorInput } from "../src/findings";
import { EvidenceLedger } from "../src/ledger";
import { addressableCustomers, applyMergePlan, type MergePlan } from "../src/report";

/** What every page in these tests "says", unless a test gives a page its own text. */
const PAGE_TEXT = "Pro plan: $29 per location per month, or $4.50 per user. The market was worth USD 4.2 billion in 2025. A raised a round.";
const QUOTE = "worth USD 4.2 billion in 2025";

function setup(urls: string[], text: string = PAGE_TEXT) {
  const ledger = new EvidenceLedger();
  for (const url of urls) ledger.add(url, { via: "search" }, { shown: text, page: text });
  return { ledger, findings: new Findings(ledger, defaultConfig.coverage) };
}

const competitor = (name: string, over: Partial<CompetitorInput> = {}): CompetitorInput => ({
  name,
  url: `https://${name.toLowerCase()}.com`,
  positioning: `${name} does scheduling`,
  sources: [`https://${name.toLowerCase()}.com`],
  ...over,
});

const pricing = (source: string, price = 29) => ({
  model: "subscription" as const,
  tiers: [{ name: "Pro", price, currency: "USD", billing_period: "monthly" as const, unit: "per location" }],
  source,
});

test("a record citing a URL that was never retrieved is rejected", () => {
  const { findings } = setup(["https://deputy.com"]);
  const result = findings.recordCompetitor(competitor("Deputy", { sources: ["https://deputy.com", "https://invented.com/report"] }));
  assert.equal(result.ok, false);
  assert.match(result.message, /invented\.com/);
  assert.equal(findings.competitors.length, 0);

  assert.equal(findings.recordMarketSize({ metric: "TAM", value: 1e9, currency: "USD", year: 2025, scope: "x", source: "https://nope.com", quote: QUOTE }).ok, false);
  assert.equal(findings.recordSignal({ claim: "x", source: "https://nope.com", quote: QUOTE }).ok, false);
  assert.equal(findings.recordCompetitor(competitor("Deputy", { sources: [] })).ok, false);
});

test("prices are only accepted with a retrieved pricing page", () => {
  const { findings } = setup(["https://deputy.com"]);
  assert.equal(findings.recordCompetitor(competitor("Deputy", { pricing: pricing("https://deputy.com/pricing") })).ok, false);
  assert.equal(findings.competitors.length, 0);
});

test("recording the same competitor again updates it instead of duplicating", () => {
  const { findings } = setup(["https://deputy.com", "https://deputy.com/pricing", "https://g2.com/deputy"]);
  assert.equal(findings.recordCompetitor(competitor("Deputy")).ok, true);
  assert.equal(findings.competitors[0]!.pricing.model, "unknown");

  const again = findings.recordCompetitor(
    competitor("Deputy Inc", { url: "https://www.deputy.com/", pricing: pricing("https://deputy.com/pricing"), sources: ["https://g2.com/deputy"] }),
  );
  assert.equal(again.ok, true);
  assert.equal(findings.competitors.length, 1);
  assert.equal(findings.competitors[0]!.pricing.tiers[0]!.price, 29);
  assert.deepEqual(findings.competitors[0]!.sources.sort(), ["https://deputy.com", "https://deputy.com/pricing", "https://g2.com/deputy"]);

  // A later record without pricing does not wipe the pricing already found.
  findings.recordCompetitor(competitor("Deputy"));
  assert.equal(findings.competitors[0]!.pricing.model, "subscription");
});

test("coverage is counted by code and met only when every criterion is", () => {
  const names = ["A", "B", "C", "D", "E"];
  const { findings } = setup([
    ...names.flatMap((n) => [`https://${n.toLowerCase()}.com`, `https://${n.toLowerCase()}.com/pricing`]),
    "https://report.com",
    "https://www.reddit.com/r/cafe/1",
    "https://trade-magazine.com/rotas",
  ]);

  names.forEach((name, i) =>
    findings.recordCompetitor(competitor(name, i < 2 ? { pricing: pricing(`https://${name.toLowerCase()}.com/pricing`) } : {})),
  );
  let coverage = findings.coverage();
  assert.equal(coverage.competitors, 5);
  assert.equal(coverage.competitors_with_pricing, 2);
  assert.equal(coverage.met, false);
  // Pricing, the market figure, and the three criteria counted in signals.
  assert.equal(coverage.gaps.length, 5);

  // Sales-quoted pricing counts as pricing found.
  findings.recordCompetitor(competitor("C", { pricing: { model: "custom", tiers: [], source: "https://c.com/pricing" } }));
  findings.recordMarketSize({ metric: "TAM", value: 4.2e9, currency: "USD", year: 2025, scope: "workforce scheduling", source: "https://report.com", quote: QUOTE });
  coverage = findings.coverage();
  assert.equal(coverage.competitors_with_pricing, 3);
  // Block A's three criteria are counted too: a substitute, a buyer paying, and independent sources naming the category.
  assert.equal(coverage.met, false);
  assert.deepEqual(coverage.gaps, [
    "0 of 1 documented substitutes",
    "0 of 1 accounts of a buyer paying, from a source that is not a vendor",
    "0 of 2 independent sources using the category's name",
  ]);

  const signal = (kind: "substitute" | "payment" | "category", source: string, claim: string) =>
    findings.recordSignal({ kind, claim, subject: kind === "substitute" ? "WhatsApp group" : null, claims: [], publisher: "media", source, quote: QUOTE });
  signal("substitute", "https://www.reddit.com/r/cafe/1", "Owners run the rota in a WhatsApp group.");
  // A vendor saying its customers pay is not a buyer paying: A's own site does not count, whatever the model called it.
  signal("payment", "https://a.com", "A's customers pay $29 a month.");
  signal("category", "https://a.com", "A calls it staff scheduling software.");
  signal("category", "https://www.reddit.com/r/cafe/1", "Owners call it rota software.");
  coverage = findings.coverage();
  assert.deepEqual([coverage.substitutes, coverage.buyer_payment_observations, coverage.category_sources], [1, 0, 1]);
  assert.equal(coverage.met, false);

  signal("payment", "https://www.reddit.com/r/cafe/1", "A café owner says they pay about $30 a month for a rota app.");
  signal("category", "https://trade-magazine.com/rotas", "The trade press calls it rota software.");
  coverage = findings.coverage();
  assert.deepEqual([coverage.substitutes, coverage.buyer_payment_observations, coverage.category_sources], [1, 1, 2]);
  assert.equal(coverage.met, true);
  assert.match(findings.coverageLine(), /competitors 5\/5, with pricing 3\/3, market size 1\/1, substitutes 1\/1, buyers paying 1\/1, category sources 2\/2 \(met\)/);
});

test('"no direct competitors" needs enough searches, then relaxes the competitor criteria', () => {
  // The three criteria counted in signals are set aside here: this is about the competitor criteria.
  const ledger = new EvidenceLedger();
  for (const url of ["https://report.com", "https://a.com", "https://a.com/pricing"]) ledger.add(url, { via: "search" }, { shown: PAGE_TEXT, page: PAGE_TEXT });
  const findings = new Findings(ledger, { ...defaultConfig.coverage, minSubstitutes: 0, minPaymentObservations: 0, minCategorySources: 0 });
  assert.equal(findings.declareSpaceEmpty("nothing found", 2, 4).ok, false);
  assert.equal(findings.coverage().space_declared_empty, false);

  findings.recordCompetitor(competitor("A", { pricing: pricing("https://a.com/pricing") }));
  findings.recordMarketSize({ metric: "SAM", value: 4.2e9, currency: "USD", year: 2025, scope: "x", source: "https://report.com", quote: QUOTE });
  assert.equal(findings.coverage().met, false);
  assert.equal(findings.declareSpaceEmpty("only adjacent tools", 5, 4).ok, true);
  assert.equal(findings.coverage().met, true);
});

test("a previous round's report is carried forward and its sources stay citable", () => {
  const first = setup(["https://a.com", "https://report.com"]);
  first.findings.recordCompetitor(competitor("A"));
  first.findings.recordMarketSize({ metric: "TAM", value: 4.2e9, currency: "USD", year: 2025, scope: "x", source: "https://report.com", quote: QUOTE });
  const empty: MergePlan = { competitor_groups: [], excluded: [], conflicts: [], reasoning_summary: "" };
  const report: MarketReport = applyMergePlan(first.findings, empty, first.ledger, defaultConfig.coverage);

  const second = setup([]);
  second.findings.seed(report);
  assert.equal(second.findings.competitors.length, 1);
  assert.equal(second.findings.isEmpty, false);
  assert.equal(second.ledger.has("https://report.com"), true);
  // A source carried over from an earlier round has no text to check a quote against, so it is taken on trust.
  assert.equal(second.findings.recordSignal({ claim: "A raised a round", source: "https://a.com", quote: "A raised a round" }).ok, true);
});

test("a price is only accepted when the cited pages state that number", () => {
  const { findings } = setup(["https://deputy.com", "https://deputy.com/pricing"], "Lite $5 per user per month. Core $6.50. Enterprise 1 295 kr.");
  const tiers = (...prices: number[]) => ({
    model: "seat" as const,
    tiers: prices.map((price, i) => ({ name: `T${i}`, price, currency: "USD", billing_period: "monthly" as const, unit: "per user" })),
    source: "https://deputy.com/pricing",
  });
  assert.equal(findings.recordCompetitor(competitor("Deputy", { pricing: tiers(5, 6.5, 1295) })).ok, true);

  // 60 is a yearly total worked out from $5 a month; 6 is "6.50" rounded. Neither is on the page.
  const rejected = findings.recordCompetitor(competitor("Deputy", { pricing: tiers(5, 60, 6) }));
  assert.equal(rejected.ok, false);
  assert.match(rejected.message, /60 \(T1\), 6 \(T2\) not found in the text retrieved/);
  assert.deepEqual(findings.competitors[0]!.pricing.tiers.map((t) => t.price), [5, 6.5, 1295]);

  // A free tier and a tier with no public number need nothing on the page.
  const free = { ...tiers(0), tiers: [{ name: "Free", price: 0, currency: "USD", billing_period: "monthly" as const, unit: null }, { name: "Enterprise", price: null, currency: null, billing_period: "unknown" as const, unit: null }] };
  assert.equal(findings.recordCompetitor(competitor("Deputy", { pricing: free })).ok, true);
});

test("a market-size figure or a signal needs a quote that is in the retrieved text", () => {
  const { findings } = setup(["https://report.com"]);
  const size = { metric: "TAM" as const, value: 4.2e9, currency: "USD", year: 2025, scope: "scheduling", source: "https://report.com" };

  const invented = findings.recordMarketSize({ ...size, quote: "the market will reach USD 9 billion" });
  assert.equal(invented.ok, false);
  assert.match(invented.message, /quote is not in the text of https:\/\/report\.com/);
  assert.equal(findings.marketSize.length, 0);

  // Case, spacing and markdown marks do not matter; the words do.
  assert.equal(findings.recordMarketSize({ ...size, quote: "  The market was **worth USD 4.2 billion** in 2025." }).ok, true);
  assert.equal(findings.marketSize[0]!.quote, "  The market was **worth USD 4.2 billion** in 2025.".trim());
  assert.equal(findings.marketSize[0]!.evidence, "page");
  // The quote is on the page, but it states 4.2 billion, not the 9 billion recorded.
  const wrongFigure = findings.recordMarketSize({ ...size, value: 9e9, quote: "worth USD 4.2 billion in 2025" });
  assert.match(wrongFigure.message, /does not state 9000000000 in digits/);
  // A quote shortened with an ellipsis is accepted when each part is there, in order.
  assert.equal(findings.recordSignal({ claim: "x", source: "https://report.com", quote: "Pro plan: $29 ... worth USD 4.2 billion" }).ok, true);
  assert.equal(findings.recordSignal({ claim: "y", source: "https://report.com", quote: "worth USD 4.2 billion … Pro plan" }).ok, false);
});

test("the merge plan groups duplicates without touching prices, and never loses a record", () => {
  const { ledger, findings } = setup([
    "https://deputy.com", "https://deputy.com/pricing", "https://getdeputy.io", "https://7shifts.com",
    "https://g2.com", "https://homebase.com", "https://r1.com", "https://r2.com",
  ]);
  findings.recordCompetitor(competitor("Deputy", { pricing: pricing("https://deputy.com/pricing", 4.5) })); // 0
  findings.recordCompetitor(competitor("Deputy App", { url: "https://getdeputy.io", sources: ["https://getdeputy.io"] })); // 1
  findings.recordCompetitor(competitor("7shifts")); // 2
  findings.recordCompetitor(competitor("G2")); // 3
  findings.recordCompetitor(competitor("Homebase")); // 4
  findings.noteUnknown("Homebase pricing in EUR");

  const plan: MergePlan = {
    competitor_groups: [
      { member_ids: [1, 0, 99], canonical_name: "Deputy", positioning: "Scheduling for shift work", pricing_from_id: 0 },
      { member_ids: [2, 0], canonical_name: "7shifts", positioning: "", pricing_from_id: null },
    ],
    excluded: [{ id: 3, reason: "review site" }],
    conflicts: [
      { claim: "Market size differs", sources: ["https://r1.com", "https://r2.com", "https://invented.com"] },
      { claim: "Only one real source", sources: ["https://r1.com", "https://invented.com"] },
    ],
    reasoning_summary: "Crowded.",
  };
  const report = applyMergePlan(findings, plan, ledger, defaultConfig.coverage);

  assert.deepEqual(report.competitors.map((c) => c.name), ["Deputy", "7shifts", "Homebase"]);
  const deputy = report.competitors[0]!;
  assert.equal(deputy.pricing.tiers[0]!.price, 4.5);
  assert.deepEqual(deputy.sources.sort(), ["https://deputy.com", "https://deputy.com/pricing", "https://getdeputy.io"]);
  assert.equal(report.competitors[1]!.positioning, "7shifts does scheduling");
  assert.deepEqual(report.conflicts, [{ claim: "Market size differs", sources: ["https://r1.com", "https://r2.com"] }]);
  assert.deepEqual(report.unknowns, ["Homebase pricing in EUR"]);
  assert.equal(report.coverage_met, false);
  assert.equal(report.coverage.competitors, 3);
});

test("a customer count needs its number in the quote, and code adds one count per geography", () => {
  const text = "Germany had 11.614 Cafés in 2024. Our base has 22,500 cafés in Germany. Suomessa on 3 662 kahvilaa. 117.805 Restaurants, Cafés und Imbissstuben.";
  const urls = ["https://dehoga.de/stats", "https://directory.com/de", "https://directory.fi/cafes"];
  const ledger = new EvidenceLedger();
  for (const url of urls) ledger.add(url, { via: "search" }, { shown: text, page: text });
  const findings = new Findings(ledger, defaultConfig.coverage, ["Finland", "Sweden", "Germany"]);
  const count = (over: Partial<Parameters<Findings["recordCustomerCount"]>[0]>) =>
    findings.recordCustomerCount({
      segment: "cafés", match: "target_segment", geography: "Germany", count: 11614, year: 2024,
      kind: "industry_body", source: "https://dehoga.de/stats", quote: "Germany had 11.614 Cafés in 2024", ...over,
    });

  // 12,000 is a rounding of what the page says; the count must be the number in the quote.
  assert.match(count({ count: 12000 }).message, /does not state 12000 in digits/);
  assert.equal(count({}).ok, true);
  assert.equal(count({ count: 22500, year: 2026, kind: "commercial_directory", source: "https://directory.com/de", quote: "22,500 cafés in Germany" }).ok, true);
  assert.equal(count({ geography: "finland", count: 3662, year: 2026, kind: "commercial_directory", source: "https://directory.fi/cafes", quote: "3 662 kahvilaa" }).ok, true);
  assert.equal(count({ segment: "restaurants, cafés and snack bars", match: "broader", count: 117805, quote: "117.805 Restaurants, Cafés und Imbissstuben" }).ok, true);
  assert.deepEqual(findings.geographiesWithoutCount(), ["Sweden"]);
  assert.match(findings.coverageLine(), /customer counts 2\/3 target geographies$/);

  const market = addressableCustomers(findings.customerCounts, ["Finland", "Sweden", "Germany"])!;
  // Germany: the trade body's 11,614, not the directory's 22,500 and not the broader 117,805.
  assert.equal(market.total, 11614 + 3662);
  assert.deepEqual(market.by_geography.map((c) => [c.geography, c.count]), [["finland", 3662], ["Germany", 11614]]);
  assert.deepEqual(market.broader_geographies, []);
  assert.deepEqual(market.missing_geographies, ["Sweden"]);

  // Where nothing counts the target on its own, the smallest broader count stands in and is marked as such.
  const sweden = { ...findings.customerCounts[0]!, geography: "Sweden", match: "broader" as const };
  const ceiling = addressableCustomers(
    [...findings.customerCounts, { ...sweden, count: 29716, segment: "restaurants, catering and bars" }, { ...sweden, count: 6675, segment: "cafés and bakeries" }],
    ["Finland", "Sweden", "Germany"],
  )!;
  assert.equal(ceiling.total, 11614 + 3662 + 6675);
  // The floor leaves the broader count out: only what was counted as the target segment itself.
  assert.equal(ceiling.target_segment_total, 11614 + 3662);
  assert.deepEqual(ceiling.broader_geographies, ["Sweden"]);
  assert.deepEqual(ceiling.missing_geographies, []);
  assert.equal(addressableCustomers(findings.customerCounts.filter((c) => c.match === "narrower")), null);

  const empty: MergePlan = { competitor_groups: [], excluded: [], conflicts: [], reasoning_summary: "" };
  const report = applyMergePlan(findings, empty, ledger, defaultConfig.coverage, ["Finland", "Sweden", "Germany"]);
  assert.equal(report.customer_counts!.length, 4);
  assert.equal(report.addressable_customers!.total, 15276);

  // A geography with only a broader count is named in the status line, so the model looks for a count of the target type.
  assert.equal(count({ geography: "Sweden", segment: "restaurants incl. cafés", match: "broader", count: 117805, quote: "117.805 Restaurants, Cafés und Imbissstuben" }).ok, true);
  assert.deepEqual(findings.geographiesWithOnlyBroaderCount(), ["Sweden"]);
  assert.match(findings.coverageLine(), /customer counts 3\/3 target geographies \(only a broader count for Sweden\)$/);
});

test("whether a competitor already offers the founder's difference is recorded with the page's own words", () => {
  const text = "Basic plan: shift swaps between employees, approved by a manager. Open shifts. Time tracking.";
  const { ledger, findings } = setup(["https://shiftbase.com", "https://shiftbase.com/pricing", "https://quinyx.com"], text);
  findings.statedDifference = "Staff swap shifts among themselves and the owner only approves";
  const offers = (answer: "yes" | "no", quote: string | null, source = "https://shiftbase.com/pricing") => ({ offers_difference: { answer, quote, source } });

  // A "yes" decides the verdict, so it is refused without words that are on the page.
  assert.match(findings.recordCompetitor(competitor("Shiftbase", offers("yes", null))).message, /needs the page's own words/);
  assert.match(findings.recordCompetitor(competitor("Shiftbase", offers("yes", "employees trade shifts freely"))).message, /quote is not in the text/);
  assert.match(findings.recordCompetitor(competitor("Shiftbase", offers("yes", "shift swaps", "https://invented.com"))).message, /invented\.com/);
  assert.equal(findings.competitors.length, 0);

  assert.equal(findings.recordCompetitor(competitor("Shiftbase", offers("yes", "shift swaps between employees, approved by a manager"))).ok, true);
  assert.deepEqual(findings.competitors[0]!.offers_difference, {
    answer: "yes", quote: "shift swaps between employees, approved by a manager", source: "https://shiftbase.com/pricing", evidence: "page",
  });
  // A later update without it keeps it; a "no" needs no quote.
  findings.recordCompetitor(competitor("Shiftbase"));
  assert.equal(findings.competitors[0]!.offers_difference!.answer, "yes");
  assert.equal(findings.recordCompetitor(competitor("Quinyx", offers("no", null, "https://quinyx.com"))).ok, true);
  assert.deepEqual(findings.competitors[1]!.offers_difference, { answer: "no", quote: null, source: "https://quinyx.com" });
  assert.match(findings.coverageLine(), /founder's difference checked for 2\/2 competitors$/);

  // Merged records of one product keep the "yes".
  findings.recordCompetitor(competitor("Shiftbase NL", { url: "https://shiftbase.nl", ...offers("no", null, "https://shiftbase.com") }));
  const plan: MergePlan = {
    competitor_groups: [{ member_ids: [2, 0], canonical_name: "Shiftbase", positioning: "", pricing_from_id: null }],
    excluded: [], conflicts: [], reasoning_summary: "",
  };
  const report = applyMergePlan(findings, plan, ledger, defaultConfig.coverage);
  assert.deepEqual(report.competitors.map((c) => [c.name, c.offers_difference?.answer]), [["Shiftbase", "yes"], ["Quinyx", "no"]]);
});

// --- Between rounds ------------------------------------------------------------

const earlierReport = (): MarketReport => {
  const { findings } = setup(["https://alpha.com", "https://beta.com"], "Staff can swap shifts with each other. Flat price per location.");
  findings.recordCompetitor(
    competitor("Alpha", { offers_difference: { answer: "yes", quote: "Staff can swap shifts with each other", source: "https://alpha.com" } }),
  );
  findings.recordCompetitor(competitor("Beta", { offers_difference: { answer: "no", quote: null, source: "https://beta.com" } }));
  return {
    competitors: findings.competitors,
    market_size: [],
    signals: [],
    conflicts: [],
    coverage_met: false,
    coverage: findings.coverage(),
    unknowns: [],
    reasoning_summary: "",
    stated_difference: "Staff swap shifts among themselves.",
  };
};

test("answers about the founder's difference carry over only while the difference is the same", () => {
  const carried = (difference: string | null, report = earlierReport()) => {
    const findings = new Findings(new EvidenceLedger(), defaultConfig.coverage);
    findings.seed(report);
    findings.setStatedDifference(difference, report.stated_difference);
    return findings.competitors.map((c) => c.offers_difference?.answer ?? null);
  };

  // The same difference, whatever its case and punctuation: nothing is checked twice.
  assert.deepEqual(carried("staff swap shifts among themselves"), ["yes", "no"]);
  // The founder repositioned: "Alpha already offers it" was about the old difference.
  assert.deepEqual(carried("One flat price per location, no per-user fees"), [null, null]);
  // The profile no longer states a difference.
  assert.deepEqual(carried(null), [null, null]);
  // A report from before the difference was recorded: what its answers were about is not known.
  const { stated_difference: _, ...older } = earlierReport();
  assert.deepEqual(carried("Staff swap shifts among themselves.", older), [null, null]);
  // The rest of the record stays.
  const findings = new Findings(new EvidenceLedger(), defaultConfig.coverage);
  findings.seed(earlierReport());
  findings.setStatedDifference("Something new");
  assert.deepEqual(findings.competitors.map((c) => c.name), ["Alpha", "Beta"]);
});

test("in the first round setting the difference changes nothing recorded", () => {
  const { findings } = setup(["https://alpha.com"]);
  findings.setStatedDifference("Staff swap shifts among themselves");
  assert.equal(findings.statedDifference, "Staff swap shifts among themselves");
  assert.equal(findings.competitors.length, 0);
});

// --- A difference offered in part ------------------------------------------------

test("a competitor that offers part of the difference is recorded as partly, with the page's words", () => {
  const text = "One flat price per location, whatever the size of your team. Prices are reviewed every year.";
  const { findings } = setup(["https://alpha.com"], text);

  // Like a "yes", a "partly" decides the verdict, so it needs the page's own words.
  const unquoted = findings.recordCompetitor(competitor("Alpha", { offers_difference: { answer: "partly", quote: null, source: "https://alpha.com" } }));
  assert.equal(unquoted.ok, false);
  assert.match(unquoted.message, /"partly" needs the page's own words/);
  const invented = findings.recordCompetitor(
    competitor("Alpha", { offers_difference: { answer: "partly", quote: "a price that never changes", covers: "price lock", source: "https://alpha.com" } }),
  );
  assert.equal(invented.ok, false);

  const recorded = findings.recordCompetitor(
    competitor("Alpha", {
      offers_difference: { answer: "partly", quote: "One flat price per location, whatever the size of your team", covers: " flat price per location ", source: "https://alpha.com" },
    }),
  );
  assert.equal(recorded.ok, true);
  assert.deepEqual(findings.competitors[0]!.offers_difference, {
    answer: "partly",
    quote: "One flat price per location, whatever the size of your team",
    covers: "flat price per location",
    source: "https://alpha.com",
    evidence: "page",
  });
});

test("of two records of one product, the one with the page's words on the difference is kept", () => {
  const text = "One flat price per location, whatever the size of your team.";
  const { ledger, findings } = setup(["https://alpha.com", "https://alpha.io"], text);
  findings.recordCompetitor(competitor("Alpha", { offers_difference: { answer: "no", quote: null, source: "https://alpha.com" } }));
  findings.recordCompetitor(
    competitor("Alpha Scheduling", {
      url: "https://alpha.io",
      sources: ["https://alpha.io"],
      offers_difference: { answer: "partly", quote: "One flat price per location", covers: "flat price", source: "https://alpha.io" },
    }),
  );
  const plan: MergePlan = {
    competitor_groups: [{ canonical_name: "Alpha", member_ids: [0, 1], positioning: "", pricing_from_id: null }],
    excluded: [],
    conflicts: [],
    reasoning_summary: "",
  };
  const report = applyMergePlan(findings, plan, ledger, defaultConfig.coverage);
  assert.equal(report.competitors.length, 1);
  assert.equal(report.competitors[0]!.offers_difference?.answer, "partly");
});
