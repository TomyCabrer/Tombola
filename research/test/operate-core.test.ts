import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { defaultConfig } from "../src/config";
import type { Company, Settings, TierReading } from "../src/operate/contracts";
import { CreemClient, CreemError, strongEtag, verifyCreemSignature } from "../src/operate/creem";
import { DemoClock, FakeWatch } from "../src/operate/demo";
import { KeenableWatch } from "../src/operate/keenable";
import { convert, floorWithFees, marketPrices, matchTier, roundPrice, watchedPrice } from "../src/operate/money";
import { sameTiers, toTierReadings } from "../src/operate/pricepage";
import { type PricingInput, evaluatePrice } from "../src/operate/pricing";
import { OperateStore } from "../src/operate/store";
import { competitorChanges, competitorStates } from "../src/operate/views";
import { ingestReading, watchCompetitors } from "../src/operate/watch";

const usdPer = defaultConfig.rubric.usdPer;

const company = (id: string): Company =>
  ({
    schema_version: "operate-company/v1",
    company_id: id,
    name: "Test",
    created_at: "2026-01-01T00:00:00.000Z",
    currency: "EUR",
    mode: "live",
    competitors: [],
    creem: { env: "test", store_id: null, claim_url: null, own_sandbox: false, products: [] },
  }) as unknown as Company;

const note = (at: string, text: string, dedupe_key?: string) => ({
  kind: "note" as const,
  at,
  agent: "system" as const,
  source: { type: "agent" as const },
  ...(dedupe_key ? { dedupe_key } : {}),
  data: { text, tags: [] },
});

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

test("the log keeps records in the order they were true, whatever order they arrive in", () => {
  const store = new OperateStore(null);
  store.saveCompany(company("c1"));
  store.append("c1", note("2026-03-02T00:00:00.000Z", "second"));
  store.append("c1", note("2026-03-01T00:00:00.000Z", "first, learned later"));
  store.append("c1", note("2026-03-03T00:00:00.000Z", "third"));
  assert.deepEqual(
    store.of("c1", "note").map((record) => record.data.text),
    ["first, learned later", "second", "third"],
  );
});

test("freezing at a moment leaves out everything that became true after it", () => {
  const store = new OperateStore(null);
  store.saveCompany(company("c1"));
  for (const day of ["01", "02", "03"]) store.append("c1", note(`2026-03-${day}T12:00:00.000Z`, day));
  assert.deepEqual(
    store.records("c1", { until: "2026-03-02T12:00:00.000Z" }).map((record) => record.at.slice(8, 10)),
    ["01", "02"],
  );
  assert.equal(store.records("c1", { since: "2026-03-02T12:00:00.000Z" }).length, 1);
});

test("a record with a dedupe key is stored once", () => {
  const store = new OperateStore(null);
  store.saveCompany(company("c1"));
  assert.ok(store.append("c1", note("2026-03-01T00:00:00.000Z", "webhook", "evt:1")));
  assert.equal(store.append("c1", note("2026-03-01T00:00:00.000Z", "the same webhook again", "evt:1")), null);
  assert.equal(store.records("c1").length, 1);
  assert.equal(store.has("c1", "evt:1"), true);
});

test("a company, its log and its keys come back from disk, and the key file is private", () => {
  const dir = mkdtempSync(join(tmpdir(), "operate-store-"));
  try {
    const store = new OperateStore(dir);
    store.saveCompany(company("c1"));
    store.saveSecrets("c1", { creem_api_key: "creem_test_abc" });
    store.append("c1", note("2026-03-01T00:00:00.000Z", "kept", "k1"));

    const again = new OperateStore(dir);
    assert.equal(again.getCompany("c1")?.name, "Test");
    assert.equal(again.getSecrets("c1").creem_api_key, "creem_test_abc");
    assert.equal(again.records("c1").length, 1);
    assert.equal(again.append("c1", note("2026-03-01T00:00:00.000Z", "duplicate after a restart", "k1")), null);
    assert.equal(statSync(join(dir, "c1", "secrets.json")).mode & 0o777, 0o600);
    assert.ok(!readFileSync(join(dir, "c1", "company.json"), "utf8").includes("creem_test_abc"), "the key is not in company.json");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Money
// ---------------------------------------------------------------------------

test("the floor is the lowest price that keeps the margin after the unit cost and Creem's fee", () => {
  // (3.5 + 0.40) / (1 - 0.039 - 0.7) = 14.94
  assert.equal(floorWithFees(3.5, 0.7), 14.94);
  assert.equal(floorWithFees(null, 0.7), null);
  // A margin the fee makes impossible has no floor.
  assert.equal(floorWithFees(1, 0.97), null);
});

test("prices are compared in one currency with block B's rates", () => {
  assert.equal(convert(30, "EUR", "EUR", usdPer), 30);
  assert.equal(Math.round(convert(44.99, "USD", "EUR", usdPer)! * 100) / 100, 40.9);
  assert.equal(convert(10, "XXX", "EUR", usdPer), null);
});

test("a plan block B named with a billing note is found on a page that names it plainly", () => {
  const tiers: TierReading[] = [
    { name: "Free", price: 0, currency: "EUR", billing_period: "monthly", unit: null, verified: true },
    { name: "Basic", price: 30, currency: "EUR", billing_period: "monthly", unit: "per location", verified: true },
    { name: "Basic", price: 300, currency: "EUR", billing_period: "yearly", unit: "per location", verified: true },
    { name: "Premium", price: 45, currency: "EUR", billing_period: "monthly", unit: null, verified: false },
  ];
  assert.equal(matchTier("Basic (billed monthly)", tiers)?.price, 30);
  assert.equal(matchTier("Basic (billed annually)", tiers)?.price, 300);
  assert.equal(watchedPrice("Basic (billed annually)", tiers, "EUR", usdPer), 25);
  // A price that was not found on the page never counts.
  assert.equal(matchTier("Premium", tiers), null);
  assert.equal(watchedPrice(null, tiers, "EUR", usdPer), null);
});

test("the market's spread needs enough price points", () => {
  assert.deepEqual(marketPrices([24, 30, 30, 31.82, 40.9, 86.4], 2), { count: 6, min: 24, median: 30.91, max: 86.4 });
  assert.equal(marketPrices([24], 2), null);
  assert.equal(roundPrice(18.23), 18);
  assert.equal(roundPrice(7.3), 7.5);
});

// ---------------------------------------------------------------------------
// Reading plans off a page
// ---------------------------------------------------------------------------

test("a price counts only when its figure is on the page", () => {
  const page = "# Pricing\n\n## Basic\n€30 per month per location\n\n## Free\nFree forever";
  const tiers = toTierReadings(
    {
      plans: [
        { name: "Basic", price: 30, currency: "€", billing_period: "monthly", unit: "per location" },
        { name: "Pro", price: 59, currency: "EUR", billing_period: "monthly", unit: null },
        { name: "Free", price: 0, currency: null, billing_period: "monthly", unit: null },
        { name: "Enterprise", price: null, currency: null, billing_period: "nonsense", unit: null },
        { nonsense: true },
      ],
    },
    page,
  );
  assert.deepEqual(
    tiers.map((tier) => [tier.name, tier.price, tier.currency, tier.verified]),
    [
      ["Basic", 30, "EUR", true],
      ["Pro", 59, "EUR", false],
      ["Free", 0, null, true],
      ["Enterprise", null, null, false],
    ],
  );
  assert.equal(tiers[3]!.billing_period, "unknown");
  assert.equal(sameTiers(tiers, [...tiers].reverse()), true);
  assert.equal(sameTiers(tiers, tiers.slice(1)), false);
  assert.deepEqual(toTierReadings("not an answer", page), []);
});

// ---------------------------------------------------------------------------
// The pricing rules
// ---------------------------------------------------------------------------

const settings = (patch: Partial<Settings> = {}, guardrails: Partial<Settings["guardrails"]> = {}): Settings => ({
  pricing_mode: "approve",
  guardrails: { min_price: null, max_price: null, max_step_pct: 0.15, cooldown_hours: 24, ...guardrails },
  position_pct: -0.3,
  target_margin: 0.7,
  watch_interval_minutes: 60,
  sales_interval_minutes: 2,
  keenable_monitors: false,
  ...patch,
});

const input = (patch: Partial<PricingInput> = {}): PricingInput => ({
  now: new Date("2026-06-10T00:00:00.000Z"),
  price: 21,
  currency: "EUR",
  floor: 14.94,
  market: { count: 6, min: 24, median: 30, max: 86.4 },
  settings: settings(),
  lastChange: null,
  demand: null,
  undercutBy: [],
  marketSources: ["https://example.com/pricing"],
  ...patch,
});

test("a price where the rules want it is left alone", () => {
  // Target: 30 * 0.7 = 21.
  const result = evaluatePrice(input());
  assert.equal(result.proposed, null);
  assert.deepEqual(result.rules, []);
  assert.equal(result.metrics.target, 21);
});

test("when the market moves, the price follows it, one limited step at a time", () => {
  // Median 20 -> target 14; one step is 15% of 21 = 3.15, and the floor is 14.94.
  const result = evaluatePrice(input({ market: { count: 6, min: 12, median: 20, max: 40 } }));
  assert.equal(result.rules[0]?.rule, "market_moved");
  assert.equal(result.proposed, 18);
  assert.equal(result.guardrails_applied.length, 1);
  assert.deepEqual(result.rules[0]?.sources, ["https://example.com/pricing"]);

  // With no step limit in the way, the cost floor stops it.
  const free = evaluatePrice(input({ market: { count: 6, min: 12, median: 20, max: 40 }, settings: settings({}, { max_step_pct: 0.5 }) }));
  assert.equal(free.proposed, 15);
  assert.match(free.guardrails_applied.join(" "), /cost floor/);
});

test("a price under the floor is raised to it, even inside the cooldown", () => {
  const result = evaluatePrice(input({ price: 12, lastChange: { at: new Date("2026-06-09T23:00:00.000Z"), from: 14, to: 12 } }));
  assert.equal(result.rules[0]?.rule, "floor");
  assert.equal(result.proposed, 15);
});

test("the founder's limits and the cooldown hold a change back", () => {
  const moved = { market: { count: 6, min: 12, median: 40, max: 60 } };
  // Target 28; the founder's maximum is 22.
  const capped = evaluatePrice(input({ ...moved, settings: settings({}, { max_price: 22 }) }));
  assert.equal(capped.proposed, 22);
  // A maximum that leaves less than 2% to change means no proposal.
  const none = evaluatePrice(input({ ...moved, settings: settings({}, { max_price: 21.2 }) }));
  assert.equal(none.proposed, null);
  assert.ok(none.held);
  // A change an hour ago: wait.
  const waiting = evaluatePrice(input({ ...moved, lastChange: { at: new Date("2026-06-09T23:00:00.000Z"), from: 19, to: 21 } }));
  assert.equal(waiting.proposed, null);
  assert.match(waiting.held ?? "", /24 hours/);
});

test("sales falling after a raise take back half of it; too few sales say nothing", () => {
  const raise = { at: new Date("2026-06-03T00:00:00.000Z"), from: 19, to: 22 };
  const fell = evaluatePrice(input({ price: 22, lastChange: raise, demand: { recent: { days: 7, orders: 8 }, before: { days: 7, orders: 24 } } }));
  assert.equal(fell.rules[0]?.rule, "demand_drop_after_raise");
  assert.equal(fell.proposed, 21); // 22 - 1.5 = 20.5, rounded to a whole price.
  assert.equal(fell.metrics.orders_per_day_before, 3.43);

  const thin = evaluatePrice(input({ price: 22, lastChange: raise, demand: { recent: { days: 7, orders: 1 }, before: { days: 7, orders: 4 } } }));
  assert.ok(!thin.rules.some((rule) => rule.rule === "demand_drop_after_raise"));
});

test("a direct competitor cutting under our price is a reason to move down", () => {
  const result = evaluatePrice(input({ undercutBy: [{ name: "Rival", price: 19, was: 25, source: "https://rival.example/pricing" }] }));
  assert.equal(result.rules[0]?.rule, "undercut");
  assert.ok(result.proposed !== null && result.proposed < 21);
  assert.deepEqual(result.rules[0]?.sources, ["https://rival.example/pricing"]);
});

// ---------------------------------------------------------------------------
// The Creem client
// ---------------------------------------------------------------------------

function fakeFetch(answer: (url: string, init: RequestInit) => { status?: number; body?: unknown; headers?: Record<string, string> }) {
  const calls: Array<{ url: string; method: string; headers: Record<string, string>; body: unknown }> = [];
  const impl = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const reply = answer(String(url), init);
    calls.push({ url: String(url), method: init.method ?? "GET", headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status ?? 200, headers: reply.headers ?? {} });
  }) as typeof fetch;
  return { impl, calls };
}

test("a price change sends the product's ETag in the strong form Creem compares against", async () => {
  assert.equal(strongEtag('W/"af28"'), '"af28"');
  const { impl, calls } = fakeFetch((url, init) =>
    init.method === "GET" ? { body: { id: "prod_1", price: 1900 }, headers: { etag: 'W/"af28"' } } : { body: { id: "prod_1", price: 2100, write_result: { result: "updated", dry_run: url.includes("dry_run") } } },
  );
  const creem = new CreemClient({ apiKey: "creem_test_x", fetch: impl });
  const { etag } = await creem.getProduct("prod_1");
  const dry = await creem.updatePrice("prod_1", 2100, { etag, dryRun: true });
  const real = await creem.updatePrice("prod_1", 2100, { etag });

  assert.equal(dry.write?.dry_run, true);
  assert.equal(real.product.price, 2100);
  assert.ok(calls.every((call) => call.url.startsWith("https://test-api.creem.io/") && call.headers["x-api-key"] === "creem_test_x"));
  assert.match(calls[1]!.url, /dry_run=true$/);
  assert.equal(calls[1]!.headers["if-match"], undefined);
  assert.equal(calls[2]!.headers["if-match"], '"af28"');
  assert.deepEqual(calls[2]!.body, { price: 2100 });
});

test("Creem's errors keep their status and code, so a changed product can be told from a broken call", async () => {
  const { impl } = fakeFetch(() => ({ status: 412, body: { code: "precondition_failed", message: "If-Match failed", details: { etag: '"new"' } } }));
  const creem = new CreemClient({ apiKey: "creem_test_x", fetch: impl });
  await assert.rejects(creem.updatePrice("prod_1", 2100, { etag: '"old"' }), (error: unknown) => error instanceof CreemError && error.status === 412 && error.code === "precondition_failed");
});

test("a live Creem key reads, but changes nothing unless that was switched on", async () => {
  const { impl, calls } = fakeFetch(() => ({ body: { id: "prod_1", price: 1900, items: [] } }));
  const locked = new CreemClient({ apiKey: "creem_live_x", fetch: impl });
  assert.equal(locked.env, "live");
  await locked.getProduct("prod_1");
  await locked.updatePrice("prod_1", 2100, { dryRun: true });
  await assert.rejects(locked.updatePrice("prod_1", 2100), (error: unknown) => error instanceof CreemError && error.code === "live_writes_off");
  await assert.rejects(locked.createCheckout("prod_1"), /live Creem key/);
  assert.equal(calls.length, 2, "the refused calls never left");
  assert.ok(calls.every((call) => call.url.startsWith("https://api.creem.io/")));

  const open = new CreemClient({ apiKey: "creem_live_x", allowLive: true, fetch: impl });
  await open.updatePrice("prod_1", 2100);
  assert.equal(calls.length, 3);
});

test("sales are read page by page", async () => {
  const { impl, calls } = fakeFetch((url) => {
    const page = Number(new URL(url).searchParams.get("page_number"));
    return { body: { items: [{ id: `tran_${page}` }], pagination: { next_page: page < 3 ? page + 1 : null } } };
  });
  const creem = new CreemClient({ apiKey: "creem_test_x", fetch: impl });
  const found = await creem.searchTransactions({ productId: "prod_1", createdAfter: new Date("2026-06-01T00:00:00.000Z") });
  assert.deepEqual(found.map((transaction) => transaction.id), ["tran_1", "tran_2", "tran_3"]);
  assert.match(calls[0]!.url, /product_id=prod_1/);
  assert.match(calls[0]!.url, /created_after=2026-06-01/);
});

test("a Creem webhook is believed only with the right signature", () => {
  const body = JSON.stringify({ id: "evt_1", eventType: "checkout.completed" });
  const signature = createHmac("sha256", "whsec").update(body).digest("hex");
  assert.equal(verifyCreemSignature(body, signature, "whsec"), true);
  assert.equal(verifyCreemSignature(`${body} `, signature, "whsec"), false);
  assert.equal(verifyCreemSignature(body, signature, "another"), false);
  assert.equal(verifyCreemSignature(body, null, "whsec"), false);
  assert.equal(verifyCreemSignature(body, "zz", "whsec"), false);
});

// ---------------------------------------------------------------------------
// Keenable Time Machine
// ---------------------------------------------------------------------------

test("Time Machine switched off is an answer, not a failure", async () => {
  const sdk = {} as never;
  const gated = new KeenableWatch({
    env: { KEENABLE_API_KEY: "k" },
    client: sdk,
    fetch: (async () => new Response(JSON.stringify({ error: "time_machine_not_enabled" }), { status: 403 })) as typeof fetch,
  });
  const versions = await gated.versions("https://example.com/pricing", new Date("2026-01-01"), new Date("2026-06-01"));
  assert.deepEqual([versions.ok, !versions.ok && versions.reason], [false, "gated"]);
  const copy = await gated.pageAt("https://example.com/pricing", "2026-03-01T00:00:00Z");
  assert.equal(!copy.ok && copy.reason, "gated");

  const keyless = new KeenableWatch({ env: {}, client: sdk, fetch: (async () => assert.fail("no call without a key")) as unknown as typeof fetch });
  const answer = await keyless.versions("https://example.com/pricing", new Date("2026-01-01"), new Date("2026-06-01"));
  assert.equal(!answer.ok && answer.reason, "no_key");
});

test("past copies come back with the time they were taken", async () => {
  const seen: Array<{ url: string; body: Record<string, unknown> }> = [];
  const watch = new KeenableWatch({
    env: { KEENABLE_API_KEY: "k" },
    client: {} as never,
    fetch: (async (url: string | URL | Request, init: RequestInit = {}) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      seen.push({ url: String(url), body });
      return String(url).endsWith("/versions")
        ? new Response(JSON.stringify({ versions: [{ acquired_at: "2026-02-03T00:00:00Z" }, { acquired_at: "2026-03-04T00:00:00Z" }] }))
        : new Response(JSON.stringify({ results: [{ url: "https://example.com/pricing", status: "ok", acquired_at: "2026-02-03T00:00:00Z", content: "Basic €27" }] }));
    }) as typeof fetch,
  });
  const versions = await watch.versions("https://example.com/pricing", new Date("2026-01-01"), new Date("2026-06-01"));
  assert.deepEqual(versions.ok && versions.value, ["2026-02-03T00:00:00Z", "2026-03-04T00:00:00Z"]);
  const copy = await watch.pageAt("https://example.com/pricing", "2026-02-10T00:00:00Z");
  assert.equal(copy.ok && copy.value.content, "Basic €27");
  assert.equal(copy.ok && copy.value.acquired_at, "2026-02-03T00:00:00Z");
  assert.equal(seen[0]!.body.collapse, "month");
  assert.equal(seen[1]!.body.as_of, "2026-02-10T00:00:00Z");
  assert.deepEqual(seen[1]!.body.urls, ["https://example.com/pricing"]);
});

// ---------------------------------------------------------------------------
// The scout
// ---------------------------------------------------------------------------

test("the live reader's first reading is a baseline; after it a moved price is a change, and a wild jump waits for a second look", async () => {
  const clock = new DemoClock();
  const watch = new FakeWatch(clock.now);
  const store = new OperateStore(null, clock.now);
  const url = "https://rival.example/pricing";
  const plan = (price: number) => [{ name: "Premium", price, currency: "EUR", billing_period: "monthly" as const, unit: null }];
  const firm = company("c1");
  firm.competitors.push({ competitor_id: "rival", name: "Rival", url: "https://rival.example", pricing_url: url, watched_tier: "Premium (16 seats)", overlap: "direct", status: "tracked", added_at: "2026-03-01T00:00:00.000Z", added_by: "block_b", failures: 0, last_checked_at: null });
  store.saveCompany(firm);
  const ctx = { company: firm, store, usdPer };
  const check = async (at: string) => {
    clock.set(new Date(at));
    return watchCompetitors({ ...ctx, watch, now: clock.now() });
  };
  const state = () => competitorStates(store.records("c1")).get("rival")!;

  // Block B worked the plan out as 86.4; the page itself says 96.
  ingestReading(ctx, firm.competitors[0]!, { tiers: [{ ...plan(86.4)[0]!, name: "Premium (16 seats)", verified: true }], page_url: url, at: "2026-03-01T00:00:00.000Z", source: { type: "block_b", url }, agent: "system", announce: false });
  watch.pages.set(url, { name: "Rival", history: [{ at: 0, plans: plan(96) }] });
  const first = await check("2026-03-01T01:00:00.000Z");
  assert.deepEqual([first.read, first.changes.length], [1, 0]);
  assert.deepEqual([state().comparable?.data.watched_price, state().comparable?.data.baseline, state().previous], [96, true, null]);
  assert.deepEqual(competitorChanges(firm, store.records("c1")), []);

  // Nothing new on the page: nothing new in the log.
  const quiet = await check("2026-03-02T01:00:00.000Z");
  assert.equal(quiet.changes.length, 0);
  assert.equal(store.of("c1", "competitor_price").length, 2);

  watch.change(url, "Premium", 99, Date.parse("2026-03-03T00:00:00.000Z"));
  const moved = await check("2026-03-03T01:00:00.000Z");
  assert.deepEqual(moved.changes.map((change) => [change.data.from, change.data.to, change.data.pct]), [[96, 99, 0.03]]);
  assert.equal(state().previous?.data.watched_price, 96);

  // Three times the price overnight is more likely a page that now counts another way.
  watch.change(url, "Premium", 300, Date.parse("2026-03-04T00:00:00.000Z"));
  const wild = await check("2026-03-04T01:00:00.000Z");
  assert.equal(wild.changes.length, 0);
  assert.deepEqual([state().reading?.data.needs_review, state().comparable?.data.watched_price], [true, 99]);
  // Ten minutes later is the same look; a day later it is a second one.
  assert.equal((await check("2026-03-04T01:10:00.000Z")).changes.length, 0);
  const confirmed = await check("2026-03-05T01:00:00.000Z");
  assert.deepEqual(confirmed.changes.map((change) => [change.data.from, change.data.to]), [[99, 300]]);
  assert.equal(state().comparable?.data.watched_price, 300);
});

test("a page that stops answering three times running is a competitor gone, and a page without plans is not a reading", async () => {
  const clock = new DemoClock();
  clock.set(new Date("2026-03-01T00:00:00.000Z"));
  const watch = new FakeWatch(clock.now);
  const store = new OperateStore(null, clock.now);
  const firm = company("c1");
  const rival = (id: string) => ({ competitor_id: id, name: id, url: `https://${id}.example`, pricing_url: `https://${id}.example/pricing`, watched_tier: null, overlap: "direct" as const, status: "tracked" as const, added_at: "2026-03-01T00:00:00.000Z", added_by: "founder" as const, failures: 0, last_checked_at: null });
  firm.competitors.push(rival("empty"), rival("flaky"));
  store.saveCompany(firm);
  watch.pages.set("https://empty.example/pricing", { name: "Empty", history: [{ at: 0, plans: [] }] });
  const flaky: typeof watch.readPrices = async (urls) => (await FakeWatch.prototype.readPrices.call(watch, urls)).map((reading) => (reading.url.includes("flaky") ? { ...reading, ok: false, gone: false, error: "timeout" } : reading));
  watch.readPrices = flaky;

  for (let round = 1; round <= 3; round++) {
    const outcome = await watchCompetitors({ company: firm, store, usdPer, watch, now: clock.now() });
    assert.deepEqual([outcome.read, outcome.failed, outcome.gone], [0, 2, round === 3 ? ["flaky"] : []]);
  }
  assert.deepEqual(firm.competitors.map((competitor) => competitor.status), ["tracked", "gone"]);
  assert.equal(store.of("c1", "competitor_price").length, 0);
  assert.equal(store.of("c1", "competitor_gone").length, 1);
});
