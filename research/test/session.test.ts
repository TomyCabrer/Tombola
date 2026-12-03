import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultConfig } from "../src/config";
import { EvidenceLedger, normalizeUrl, siteOf } from "../src/ledger";
import { BudgetExhaustedError, NOT_ON_PAGE, ResearchSession, type ResearchEvent } from "../src/session";
import { FakeKeenable, hit } from "./helpers";

const config = (budget: number) => ({ ...defaultConfig.keenable, budget });

test("normalizeUrl ignores scheme, www, trailing slash, fragment and tracking parameters", () => {
  const key = normalizeUrl("https://www.Example.com/pricing/?utm_source=x&plan=pro#top");
  assert.equal(key, "example.com/pricing?plan=pro");
  assert.equal(normalizeUrl("http://example.com/pricing?plan=pro"), key);
  assert.equal(normalizeUrl("not a url"), null);
  assert.equal(normalizeUrl("ftp://example.com/x"), null);
});

test("the ledger matches a URL the model wrote slightly differently, and never holds Keenable cards", () => {
  const ledger = new EvidenceLedger();
  ledger.add("https://www.example.com/pricing/", { via: "search" });
  ledger.add("https://cards.keenable.ai/w/abc", { via: "search" });
  assert.equal(ledger.size, 1);
  assert.equal(ledger.canonical("http://example.com/pricing"), "https://www.example.com/pricing/");
  assert.equal(ledger.has("https://example.com/other"), false);
  assert.equal(ledger.hasHost("https://example.com/other"), true);
  assert.deepEqual(ledger.partition(["http://example.com/pricing", "https://made-up.com"]), {
    valid: ["https://www.example.com/pricing/"],
    invalid: ["https://made-up.com"],
  });
});

test("a search costs one unit, fills the ledger and is free when repeated", async () => {
  const keenable = new FakeKeenable(() => [hit("https://a.com/1"), hit("https://cards.keenable.ai/w/x"), hit("https://b.com/2")]);
  const session = new ResearchSession(keenable, config(5));

  const hits = await session.search("Shift Scheduling");
  assert.deepEqual(hits.map((h) => h.url), ["https://a.com/1", "https://b.com/2"]);
  assert.equal(session.unitsUsed, 1);
  assert.equal(session.ledger.has("https://a.com/1"), true);

  await session.search("shift scheduling ");
  assert.equal(keenable.searchCalls.length, 1);
  assert.equal(session.unitsUsed, 1);
  assert.deepEqual((keenable.searchCalls[0]!.options as { disableCards: boolean }).disableCards, true);
});

test("searching past the budget throws and calls nothing", async () => {
  const keenable = new FakeKeenable(() => [hit("https://a.com/1")]);
  const session = new ResearchSession(keenable, config(1));
  await session.search("one");
  await assert.rejects(session.search("two"), BudgetExhaustedError);
  assert.equal(keenable.searchCalls.length, 1);
  assert.equal(session.unitsLeft, 0);
});

test("reading costs one unit per page, and only what fits the budget is read", async () => {
  const keenable = new FakeKeenable();
  const session = new ResearchSession(keenable, config(2));

  const pages = await session.read(["https://a.com", "https://b.com", "https://c.com"], "What is the price?");
  assert.equal(session.unitsUsed, 2);
  assert.deepEqual(keenable.fetchCalls[0]!.urls, ["https://a.com", "https://b.com"]);
  assert.equal(pages[0]!.content, "answer");
  assert.match(pages[2]!.error ?? "", /budget/);
  assert.equal(session.ledger.has("https://c.com"), false);

  await assert.rejects(session.read(["https://d.com"], "What is the price?"), BudgetExhaustedError);
});

test("a page that fails is not charged and is not evidence; the same question is cached", async () => {
  const keenable = new FakeKeenable(undefined, (url) =>
    url.includes("broken") ? { error: { error: "fetch_failed", message: "page unavailable" } } : { content: "EUR 29 per month" },
  );
  const session = new ResearchSession(keenable, config(10));

  const pages = await session.read(["https://ok.com/pricing", "https://broken.com"], "List the plans");
  assert.equal(pages[1]!.error, "page unavailable");
  assert.equal(session.unitsUsed, 1);
  assert.equal(session.pageCount, 1);
  assert.equal(session.ledger.has("https://broken.com"), false);

  await session.read(["https://ok.com/pricing"], "List the plans");
  // One call for the answers and one for the pages' own text; nothing more for the repeated question.
  assert.equal(keenable.fetchCalls.length, 2);
  assert.equal(session.unitsUsed, 1);
});

test("the page question carries the not-on-page instruction, and redirects are citable", async () => {
  const keenable = new FakeKeenable(undefined, () => ({ url: "https://final.com/pricing", content: NOT_ON_PAGE }));
  const session = new ResearchSession(keenable, config(10));
  const [page] = await session.read(["https://short.link/x"], "List the plans");
  assert.match((keenable.fetchCalls[0]!.options as { prompt: string }).prompt, new RegExp(NOT_ON_PAGE));
  assert.equal(page!.url, "https://final.com/pricing");
  assert.equal(session.ledger.has("https://final.com/pricing"), true);
  assert.equal(session.ledger.has("https://short.link/x"), true);
});

test("more than ten pages are read in batches the keyless endpoint accepts", async () => {
  const keenable = new FakeKeenable();
  const session = new ResearchSession(keenable, config(20));
  const urls = Array.from({ length: 12 }, (_, i) => `https://site${i}.com`);
  const pages = await session.read(urls, "q");
  const asked = keenable.fetchCalls.filter((c) => (c.options as { prompt?: string }).prompt !== undefined);
  assert.deepEqual(asked.map((c) => c.urls.length), [10, 2]);
  assert.deepEqual(pages.map((p) => p.requestedUrl), urls);
  assert.equal(session.unitsUsed, 12);
});

test("a pricing page whose copies agree is read twice and no more", async () => {
  const keenable = new FakeKeenable(undefined, () => ({ content: "## Basic\n$30\nper month\n## Premium\n$75\nper month" }));
  const session = new ResearchSession(keenable, config(5));
  const [page] = await session.readPrices(["https://shiftbase.com/pricing"]);
  assert.equal(page!.priceFigures, 2);
  assert.equal(page!.unstable, undefined);
  assert.equal(page!.elsewhereOnSite, undefined);
  assert.equal(session.requestCount, 2);
  assert.equal(keenable.searchCalls.length, 0);
});

test("a pricing page is read several ways and the copy with the most prices is kept, for one unit", async () => {
  const full = "## Essentials\n$44.99\n$39.99\nPer month/location\n## Pro\n$89.99\n$79.99";
  const addOnsOnly = "## Add-ons\nTask Management\n$12.99";
  const keenable = new FakeKeenable(undefined, (_url, options) => {
    const age = (options as { maxAgeHours?: number }).maxAgeHours;
    // The stored copy is stale and the default read comes back before the page has built its prices.
    return { content: age === -1 ? addOnsOnly : age === 0 ? full : "Loading…" };
  });
  const session = new ResearchSession(keenable, config(5));

  const [page] = await session.readPrices(["https://7shifts.com/pricing"]);
  assert.equal(page!.priceFigures, 4);
  assert.match(page!.content!, /## Essentials\n\$44\.99\n\$39\.99/);
  assert.equal(session.unitsUsed, 1);
  assert.equal(session.pageCount, 1);
  // Two reads, two more because the first two disagreed on whether the page has prices at all, and two
  // searches of the vendor's own site for prices stated on its other pages: in English and by the page's title.
  assert.equal(session.requestCount, 6);
  assert.deepEqual(keenable.searchCalls.map((c) => c.query), ["7shifts pricing plans price per month", "Title of https://7shifts.com/pricing"]);
  assert.equal(page!.unstable, true);
  assert.equal((keenable.searchCalls[0]!.options as { site: string }).site, "7shifts.com");
  // The whole of the kept copy is what a recorded price is checked against, and what the evidence log shows.
  assert.match(session.ledger.pageTextOf("https://www.7shifts.com/pricing/"), /\$89\.99/);
  assert.doesNotMatch(session.ledger.pageTextOf("https://7shifts.com/pricing"), /Task Management/);

  await session.readPrices(["https://7shifts.com/pricing"]);
  assert.equal(session.requestCount, 6);
  assert.equal(session.unitsUsed, 1);
});

test("a pricing page that cannot be read costs nothing", async () => {
  const keenable = new FakeKeenable(undefined, () => ({ error: { status: 404, error: "not_found", code: "not_found", message: "The page does not exist at this URL." } }));
  const session = new ResearchSession(keenable, config(5));
  const [page] = await session.readPrices(["https://gone.example/pricing"]);
  assert.match(page!.error!, /does not exist/);
  assert.equal(session.unitsUsed, 0);
});

test("the ledger keeps what Keenable returned for a source, for the evidence log", async () => {
  const keenable = new FakeKeenable(() => [hit("https://a.com/1", "A", "A costs $9 a month")], () => ({ content: "Starter is $9 per month." }));
  const session = new ResearchSession(keenable, config(5));
  await session.search("a pricing");
  await session.read(["https://a.com/1"], "What does it cost?");
  const [entry] = session.ledger.evidenceFor(["https://a.com/1", "https://never-seen.com"]);
  assert.equal(entry!.texts[0], "A costs $9 a month");
  assert.match(entry!.texts[1]!, /^Asked: What does it cost\?\nAnswer: Starter is \$9 per month\.\nOn the page: Starter is \$9 per month\.$/);
  assert.equal(session.ledger.evidenceFor(["https://never-seen.com"]).length, 0);
});

/** A fake page with one text for "what the reader model answered" and one for "what the page says". */
const readerAndPage = (answer: string, page: string | null) =>
  new FakeKeenable(undefined, (_url, options) =>
    (options as { prompt?: string }).prompt !== undefined
      ? { content: answer }
      : page === null
        ? { error: { error: "fetch_failed", message: "text unavailable" } }
        : { content: page },
  );

test("an answer about a page is checked against the page's own text", async () => {
  const events: ResearchEvent[] = [];
  const keenable = readerAndPage(
    'There are 11,614 cafés ("Cafés | 11.614") and the market is worth 4.2 billion.',
    "# Zahlenspiegel\n| Cafés | 11.614 | 11.153 |\nNothing about market value here.",
  );
  const session = new ResearchSession(keenable, config(5), (event) => events.push(event));
  const [page] = await session.read(["https://dehoga.de/stats"], "How many cafés?");

  assert.equal(page!.checked, true);
  assert.equal(page!.onPage, "| Cafés | 11.614 | 11.153 |");
  assert.deepEqual(page!.notOnPage, ["4.2"]);
  assert.deepEqual(events.filter((e) => e.type === "unsupported_answer"), [{ type: "unsupported_answer", url: "https://dehoga.de/stats", missing: ["4.2"] }]);

  // A quote counts when the page says it; the reader's own wording does not, once the page itself was retrieved.
  const has = (quote: string) => session.ledger.basisOf("https://dehoga.de/stats", (text) => text.includes(quote));
  assert.equal(has("| Cafés | 11.614"), "page");
  assert.equal(has("worth 4.2 billion"), null);
  assert.equal(session.requestCount, 2);
});

test("when a page's own text cannot be retrieved, the answer is marked unchecked and rests on the reader", async () => {
  const session = new ResearchSession(readerAndPage("The plan costs $9.", null), config(5));
  const [page] = await session.read(["https://a.com"], "Price?");
  assert.equal(page!.checked, false);
  assert.equal(page!.onPage, undefined);
  assert.equal(session.ledger.basisOf("https://a.com", (text) => text.includes("costs $9")), "reader");
  assert.match(session.ledger.checkTextOf("https://a.com"), /costs \$9/);
});

test("a pricing page built in the browser falls back to prices stated on the vendor's other pages", async () => {
  const keenable = new FakeKeenable(
    (query) =>
      // The English search, then the search by the page's own title, which reaches the vendor's local pages.
      query === "planday pricing plans price per month"
        ? [
            hit("https://help.planday.com/billing", "Billing FAQ", "Invoices are sent monthly."),
            hit("https://planday.com/how-it-works/scheduling", "Smarter Scheduling", "### Pick your plan\nFind the perfect package, from only £2.99 per user, per month."),
            hit("https://cards.keenable.ai/w/x", "card", "£1 per month"),
          ]
        : [
            hit("https://planday.com/how-it-works/scheduling", "Smarter Scheduling", "### Pick your plan\nFind the perfect package, from only £2.99 per user, per month."),
            hit("https://planday.com/de/hris", "HRIS-Software", "### Starter\n$2.99\nPro Benutzer/Monat\n### Plus\n$4.49\nPro Benutzer/Monat"),
            hit("https://planday.com/de/dokumente", "Dokumentenverwaltung", "### Starter\n$2.99\nPro Benutzer/Monat\n### Plus\n$4.49\nPro Benutzer/Monat"),
          ],
    () => ({ title: "Planday Pricing & Plans | from £2.99", content: "Pricing & Plans\nPer user/month\nPer user/month" }),
  );
  const session = new ResearchSession(keenable, config(5));
  const [page] = await session.readPrices(["https://www.planday.com/uk/pricing/"], ["Preise", " priser ", "Pricing", "hinnat", "tarifs"]);

  assert.equal(page!.priceFigures, 0);
  assert.equal(page!.unstable, undefined);
  assert.equal(page!.content, "Page title: Planday Pricing & Plans | from £2.99");
  // Each page once, and a pricing block the site repeats on several pages once.
  assert.equal(
    page!.elsewhereOnSite,
    "### Smarter Scheduling\nhttps://planday.com/how-it-works/scheduling\n### Pick your plan\nFind the perfect package, from only £2.99 per user, per month." +
      "\n\n### HRIS-Software\nhttps://planday.com/de/hris\n### Starter\n$2.99\nPro Benutzer/Monat\n### Plus\n$4.49\nPro Benutzer/Monat",
  );
  // In English, by the page's title, and by the word for "prices" in up to three of the founder's markets.
  assert.deepEqual(keenable.searchCalls.map((c) => c.query), [
    "planday pricing plans price per month", "Planday Pricing & Plans", "planday Preise", "planday priser", "planday hinnat",
  ]);
  assert.equal((keenable.searchCalls[0]!.options as { site: string }).site, "planday.com");
  assert.match(session.ledger.pageTextOf("https://planday.com/de/hris"), /\$4\.49/);
  assert.equal(session.ledger.has("https://planday.com/de/dokumente"), false);
  // The fallback search is part of reading the page: one unit, and it is not counted as a search of the agent's.
  assert.equal(session.unitsUsed, 1);
  assert.equal(session.searchCount, 0);
  // Both the title and the other page are the vendor's own words, so a price found there can be recorded against them.
  assert.match(session.ledger.pageTextOf("https://planday.com/uk/pricing"), /from £2\.99/);
  assert.match(session.ledger.pageTextOf("https://planday.com/how-it-works/scheduling"), /£2\.99 per user/);
  assert.equal(session.ledger.has("https://help.planday.com/billing"), false);
});

test("siteOf drops subdomains but keeps two-part country suffixes", () => {
  assert.equal(siteOf("https://help.connecteam.com/en/articles/1"), "connecteam.com");
  assert.equal(siteOf("https://www.planday.com/uk/pricing"), "planday.com");
  assert.equal(siteOf("https://shop.example.co.uk/x"), "example.co.uk");
  assert.equal(siteOf("not a url"), null);
});
