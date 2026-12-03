import { ToolError } from "@anthropic-ai/sdk/lib/tools/ToolError";
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultConfig, loadConfig } from "../src/config";
import { Findings } from "../src/findings";
import { readFileSync } from "node:fs";
import { parseIdeaProfile } from "../src/contracts";
import type { ResearchPlan } from "../src/plan";
import { brief, buildTools, searchForDifference } from "../src/research";
import { NOT_ON_PAGE, ResearchSession, type ResearchEvent } from "../src/session";
import { FakeKeenable, hit } from "./helpers";

/** The research tools exactly as the model gets them, driven by hand instead of by the model. */
function setup(budget = 10, keenable = new FakeKeenable(() => [hit("https://deputy.com", "Deputy"), hit("https://7shifts.com", "7shifts")])) {
  const config = loadConfig({ keenable: { budget } }, {});
  const events: ResearchEvent[] = [];
  const onEvent = (event: ResearchEvent) => events.push(event);
  const session = new ResearchSession(keenable, config.keenable, onEvent);
  const findings = new Findings(session.ledger, config.coverage);
  const tools = buildTools(session, findings, config, onEvent);
  const call = async (name: string, input: unknown): Promise<string> => {
    // Each tool is typed to its own input; driving them by name needs the common shape.
    const tool = tools.find((t) => t.name === name) as
      | { parse(input: unknown): unknown; run(input: unknown): unknown }
      | undefined;
    assert.ok(tool, `no tool named ${name}`);
    return String(await tool.run(tool.parse(input)));
  };
  return { call, session, findings, events, keenable };
}

const flatProfile = () => JSON.parse(readFileSync(new URL("../fixtures/idea-profile.json", import.meta.url), "utf8"));

const toolError = (pattern: RegExp) => (error: unknown) => {
  assert.ok(error instanceof ToolError, `expected a ToolError, got ${error}`);
  assert.match(String(error.content), pattern);
  return true;
};

test("the model gets the twelve research tools", () => {
  const session = new ResearchSession(new FakeKeenable(), defaultConfig.keenable);
  const names = buildTools(session, new Findings(session.ledger, defaultConfig.coverage), defaultConfig, () => {}).map((t) => t.name);
  assert.deepEqual(names, [
    "web_search", "read_pages", "read_prices", "find_on_page", "record_competitor", "record_market_size", "record_customer_count",
    "record_customer_size", "record_signal", "note_unknown", "resolve_unknown", "declare_no_direct_competitors",
  ]);
});

test("every tool result says which turn the loop is on, so the model can pace itself", async () => {
  const config = loadConfig({ keenable: { budget: 10 } }, {});
  const session = new ResearchSession(new FakeKeenable(() => [hit("https://deputy.com", "Deputy")]), config.keenable);
  const tools = buildTools(session, new Findings(session.ledger, config.coverage), config, () => {}, () => 3);
  const search = tools.find((t) => t.name === "web_search") as unknown as { run(input: unknown): Promise<string> };
  assert.match(await search.run({ query: "shift scheduling", family: "competitors" }), /\| budget: 9 of 10 units left \| turn 3 of 30\]$/);
});

test("search results come back numbered with URLs, coverage and budget", async () => {
  const { call } = setup();
  const out = await call("web_search", { query: "shift scheduling software", family: "competitors" });
  assert.match(out, /\[1\] Deputy\nhttps:\/\/deputy\.com\nsnippet/);
  // The status under every result: the criteria counted, the kinds of evidence still open, and the budget.
  assert.match(out, /\[coverage: competitors 0\/5, with pricing 0\/3, market size 0\/1, substitutes 0\/1, buyers paying 0\/1, category sources 0\/2 \| still open: /);
  assert.match(out, /still open: competitors \(none\), pricing \(none\), customer pain \(none\), .*regulation \(none\), category wording \(none\) \| budget: 9 of 10 units left\]$/);
});

test("search, read, record: the path a competitor with pricing takes", async () => {
  const { call, findings, events } = setup(10, new FakeKeenable(
    () => [hit("https://deputy.com", "Deputy")],
    () => ({ content: "Premium | 4.50 | USD | monthly | per user" }),
  ));
  await call("web_search", { query: "shift scheduling software", family: "competitors" });
  const page = await call("read_pages", { urls: ["https://deputy.com/pricing"], question: "List every plan." });
  assert.match(page, /https:\/\/deputy\.com\/pricing\nPremium \| 4\.50/);

  const recorded = await call("record_competitor", {
    name: "Deputy",
    url: "https://deputy.com",
    positioning: "Scheduling for shift workers",
    pricing: {
      model: "seat",
      tiers: [{ name: "Premium", price: 4.5, currency: "USD", billing_period: "monthly", unit: "per user" }],
      source: "https://deputy.com/pricing",
    },
    sources: ["https://deputy.com"],
  });
  assert.match(recorded, /Recorded competitor "Deputy"\./);
  assert.match(recorded, /competitors 1\/5, with pricing 1\/3/);
  assert.equal(findings.competitors[0]!.pricing.tiers[0]!.price, 4.5);
  assert.deepEqual(events.filter((e) => e.type === "record").map((e) => e.type === "record" && e.label), ["Deputy"]);
});

test("a record with an invented source goes back to the model as a tool error", async () => {
  const { call, findings } = setup();
  await call("web_search", { query: "shift scheduling software", family: "competitors" });
  await assert.rejects(
    call("record_market_size", { metric: "TAM", value: 5e9, currency: "USD", year: 2026, scope: "scheduling software", source: "https://invented-report.com", quote: "a market of 5 billion" }),
    toolError(/not returned by web_search, read_pages or read_prices.*invented-report\.com/s),
  );
  assert.equal(findings.marketSize.length, 0);
});

test("read_prices returns the page's own price lines, and a price that is not among them is refused", async () => {
  const page = [
    "# Pricing", "Monthly Annual", "Save 10% with Annual Billing", "Lots of text about scheduling.", "More text.", "Even more text.", "Still more.",
    "## Essentials", "Advanced scheduling.", "$44.99", "$39.99", "Per month/location", "Up to 30 employees",
  ].join("\n");
  const { call, findings, session } = setup(10, new FakeKeenable(() => [hit("https://7shifts.com", "7shifts")], () => ({ content: page })));
  await call("web_search", { query: "restaurant scheduling", family: "competitors" });

  const out = await call("read_prices", { urls: ["https://7shifts.com/pricing"], local_price_words: [] });
  assert.match(out, /Save 10% with Annual Billing/);
  assert.match(out, /## Essentials\nAdvanced scheduling\.\n\$44\.99\n\$39\.99\nPer month\/location/);
  assert.doesNotMatch(out, /Lots of text/);
  assert.equal(session.unitsUsed, 2);

  const record = (prices: number[]) =>
    call("record_competitor", {
      name: "7shifts",
      url: "https://7shifts.com",
      positioning: "Restaurant scheduling",
      pricing: {
        model: "subscription",
        tiers: prices.map((price) => ({ name: `Essentials ${price}`, price, currency: "USD", billing_period: "monthly", unit: "per location" })),
        source: "https://7shifts.com/pricing",
      },
      sources: ["https://7shifts.com"],
    });
  // 479.88 is twelve times the annual-billing price: true, but worked out, not stated.
  await assert.rejects(record([44.99, 479.88]), toolError(/479\.88 \(Essentials 479\.88\) not found in the text retrieved/));
  assert.equal(findings.competitors.length, 0);
  assert.match(await record([44.99, 39.99]), /Recorded competitor "7shifts"/);
});

test("a pricing page with no price in its text says so", async () => {
  const { call } = setup(10, new FakeKeenable(undefined, () => ({ content: "# Pricing\nContact our sales team for a quote." })));
  const out = await call("read_prices", { urls: ["https://planday.com/pricing"], local_price_words: [] });
  assert.match(out, /No price figures in this page's own text/);
  assert.match(out, /No other page of the site was found stating prices/);
});

test("prices built in the browser are read from the vendor's other pages and recorded against the page that states them", async () => {
  const { call, findings } = setup(10, new FakeKeenable(
    () => [hit("https://help.connecteam.com/yearly-plans", "Yearly Plans", "## Basic Yearly\n- Equivalent monthly cost: $29/month\n- Monthly subscription price: $35/month")],
    () => ({ title: "Pricing | Connecteam", content: "| Feature | Basic | Advanced |\n| Time clock | yes | yes |" }),
  ));
  const out = await call("read_prices", { urls: ["https://connecteam.com/pricing/"], local_price_words: ["Preise"] });
  assert.match(out, /No price figures in this page's own text/);
  assert.match(out, /Prices stated on other pages of the same site[\s\S]*https:\/\/help\.connecteam\.com\/yearly-plans\n## Basic Yearly\n- Equivalent monthly cost: \$29\/month/);

  const record = (source: string) =>
    call("record_competitor", {
      name: "Connecteam",
      url: "https://connecteam.com",
      positioning: "Frontline team app",
      pricing: {
        model: "subscription",
        tiers: [{ name: "Basic (billed annually)", price: 29, currency: "USD", billing_period: "monthly", unit: "per account" }],
        source,
      },
      sources: ["https://connecteam.com/pricing/"],
    });
  assert.match(await record("https://help.connecteam.com/yearly-plans"), /Recorded competitor "Connecteam"/);
  assert.equal(findings.competitors[0]!.pricing.tiers[0]!.price, 29);
});

test("read_pages shows the page's own lines under the answer, and a refused record is logged with its reason", async () => {
  const answer = 'Germany has 11,614 cafés, about 45% of all restaurants.';
  const pageText = "Tabelle 4\n| Cafés | 11.614 | 11.153 | 10.679 |\nQuelle: Statistisches Bundesamt";
  const { call, findings, events } = setup(10, new FakeKeenable(undefined, (_url, options) =>
    (options as { prompt?: string }).prompt !== undefined ? { content: answer } : { content: pageText },
  ));
  const out = await call("read_pages", { urls: ["https://dehoga.de/zahlen.pdf"], question: "How many cafés are there in Germany?" });
  assert.match(out, /On the page, word for word \(quote from these lines\):\n\| Cafés \| 11\.614 \| 11\.153 \| 10\.679 \|/);
  assert.match(out, /Not found in the page's text, so do not record it from this page: 45/);

  const count = { segment: "cafés", match: "target_segment", geography: "Germany", count: 11614, year: 2024, kind: "industry_body", source: "https://dehoga.de/zahlen.pdf" };
  // The reader's sentence is not the page's wording.
  await assert.rejects(call("record_customer_count", { ...count, quote: "Germany has 11,614 cafés" }), toolError(/quote is not in the text of/));
  assert.match(await call("find_on_page", { url: "https://dehoga.de/zahlen.pdf", terms: ["Quelle", "11614"] }), /^\| Cafés \| 11\.614 \| 11\.153 \| 10\.679 \|\nQuelle: Statistisches Bundesamt/);
  assert.match(await call("record_customer_count", { ...count, quote: "| Cafés | 11.614 |" }), /Recorded 11614 cafés in Germany/);
  assert.equal(findings.customerCounts[0]!.evidence, "page");

  const rejected = events.filter((e) => e.type === "rejected");
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0]!.type === "rejected" && rejected[0]!.kind, "customer_count");
  assert.match(rejected[0]!.type === "rejected" ? rejected[0]!.reason : "", /quote is not in the text of/);
  assert.deepEqual(events.filter((e) => e.type === "unsupported_answer").map((e) => e.type === "unsupported_answer" && e.missing), [["45"]]);
  await assert.rejects(call("find_on_page", { url: "https://never-read.com", terms: ["x"] }), toolError(/No text of https:\/\/never-read\.com has been retrieved/));
});

test("a signal needs a quote from what was retrieved", async () => {
  const snippet = "Germany had 11,614 café businesses in 2024, up from 9,898 in 2021.";
  const { call, findings } = setup(10, new FakeKeenable(() => [hit("https://dehoga.de/stats", "DEHOGA", snippet)]));
  await call("web_search", { query: "number of cafes in Germany", family: "competitors" });
  const signal = { kind: "trend", claim: "Germany has about 11,600 café businesses.", subject: null, claims: [], publisher: "industry_body", source: "https://dehoga.de/stats" };
  await assert.rejects(call("record_signal", { ...signal, quote: "Germany had 22,500 cafés" }), toolError(/quote is not in the text of/));
  await call("record_signal", { ...signal, quote: "Germany had 11,614 café businesses in 2024" });
  assert.equal(findings.signals[0]!.quote, "Germany had 11,614 café businesses in 2024");
});

test("when the budget is used up the model is told to finish", async () => {
  const { call } = setup(1);
  await call("web_search", { query: "one", family: "competitors" });
  await assert.rejects(call("web_search", { query: "two", family: "competitors" }), toolError(/budget is used up.*budget: 0 of 1 units left/s));
  await assert.rejects(call("read_pages", { urls: ["https://deputy.com"], question: "q" }), toolError(/budget is used up/));
});

test("a page without the answer says so, and extra URLs are skipped", async () => {
  const { call, keenable } = setup(20, new FakeKeenable(undefined, () => ({ content: NOT_ON_PAGE })));
  const urls = Array.from({ length: 7 }, (_, i) => `https://site${i}.com`);
  const out = await call("read_pages", { urls, question: "What is the price?" });
  assert.match(out, /This page does not contain the answer\./);
  assert.match(out, /2 URLs skipped: at most 5 per call/);
  assert.equal(keenable.fetchCalls[0]!.urls.length, 5);
});

test("an empty space cannot be declared before enough searches", async () => {
  const { call, findings } = setup();
  await call("web_search", { query: "one", family: "competitors" });
  await assert.rejects(call("declare_no_direct_competitors", { reason: "nothing" }), toolError(/only 1 searches run/));
  for (const query of ["two", "three", "four"]) await call("web_search", { query, family: "competitors" });
  await call("declare_no_direct_competitors", { reason: "only adjacent tools" });
  assert.equal(findings.coverage().space_declared_empty, true);
});

test("input the schema does not allow is refused before the tool runs", async () => {
  const { call } = setup();
  await assert.rejects(call("record_market_size", { metric: "GDP", value: "big", source: "https://deputy.com" }));
});

// --- The program's own searches for the founder's difference ---------------------

const planWith = (over: Partial<ResearchPlan> = {}): ResearchPlan => ({
  competitor_hypotheses: [],
  queries: [],
  facts_needed: [],
  stated_difference: "One flat price per location, with no per-user fees",
  difference_queries: ["scheduling software flat price per location", "Dienstplan Software Pauschalpreis pro Standort", "  ", "scheduling software flat price per location"],
  reasoning_summary: "",
  ...over,
});

test("the program searches for products that already offer the difference before the model starts", async () => {
  const keenable = new FakeKeenable((query) => (query.startsWith("Dienstplan") ? [hit("https://takt.de/preise", "Takt", "Ein fester Preis je Standort")] : []));
  const { session, findings, events } = setup(10, keenable);
  const config = loadConfig({ keenable: { budget: 10 } }, {});

  const searches = await searchForDifference(session, planWith(), config);
  // Blank and repeated queries are dropped; each search made costs one unit and is reported like any other.
  assert.deepEqual(searches.map((s) => [s.query, s.hits.length]), [
    ["scheduling software flat price per location", 0],
    ["Dienstplan Software Pauschalpreis pro Standort", 1],
  ]);
  assert.equal(session.unitsLeft, 8);
  assert.deepEqual(events.filter((e) => e.type === "search").length, 2);
  assert.match(JSON.stringify(keenable.searchCalls[0]!.options), /Find products that already offer: One flat price per location/);

  // What they found is put before the model, and can be cited.
  const text = brief(parseIdeaProfile(flatProfile()), planWith(), findings, config, session, searches);
  assert.match(text, /Searches already run for products that already offer the founder's stated difference/);
  assert.match(text, /Search: Dienstplan Software Pauschalpreis pro Standort\n\[1\] Takt\nhttps:\/\/takt\.de\/preise\nEin fester Preis je Standort/);
  assert.match(text, /Search: scheduling software flat price per location\nNo results\./);
  assert.equal(findings.recordCompetitor({ name: "Takt", url: "https://takt.de", positioning: "p", sources: ["https://takt.de/preise"] }).ok, true);
});

test("the difference searches keep to their cap and to the budget, and are skipped when no difference is stated", async () => {
  const queries = ["a", "b", "c", "d", "e", "f", "g", "h"];
  const capped = setup(10);
  assert.equal((await searchForDifference(capped.session, planWith({ difference_queries: queries }), loadConfig({}, {}))).length, 6);
  assert.equal(capped.keenable.searchCalls.length, 6);
  // They are filed under the founder's difference, as searches the program made to disprove it.
  assert.deepEqual(capped.session.yields.searches.map((s) => [s.family, s.by, s.intent]), Array(6).fill(["differentiation", "program", "falsify"]));

  // Two units left: two searches, and the run goes on with what there is.
  const tight = setup(2);
  assert.equal((await searchForDifference(tight.session, planWith({ difference_queries: queries }), loadConfig({}, {}))).length, 2);
  assert.equal(tight.session.unitsLeft, 0);

  const none = setup(10);
  assert.deepEqual(await searchForDifference(none.session, planWith({ stated_difference: null }), loadConfig({}, {})), []);
  // A plan saved before the program made these searches has no queries for them.
  const { difference_queries: _, ...older } = planWith();
  assert.deepEqual(await searchForDifference(none.session, older, loadConfig({}, {})), []);
  assert.deepEqual(await searchForDifference(none.session, planWith(), loadConfig({ keenable: { differenceSearches: 0 } }, {})), []);
  assert.equal(none.keenable.searchCalls.length, 0);
  assert.doesNotMatch(brief(parseIdeaProfile(flatProfile()), planWith(), none.findings, loadConfig({}, {}), none.session), /Searches already run/);
});
