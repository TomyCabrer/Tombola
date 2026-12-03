import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before, test } from "node:test";
import { ToolError } from "@anthropic-ai/sdk/lib/tools/ToolError";
import { type AskStep, briefing, operatorTools } from "../src/operate/agent";
import type { ImpactReport, OperateSnapshot, PrecedentReport, Proposal, SalesReport, SignalsReport, TimelineRecord, TimelineSeries } from "../src/operate/contracts";
import { DemoClock, FakeCreem, FakeWatch, createDemo, demoResult, readDemoPage, type Demo } from "../src/operate/demo";
import type { WatchLike } from "../src/operate/keenable";
import { watchMarket } from "../src/operate/market";
import { createOperateHandler } from "../src/operate/server";
import { OperateService } from "../src/operate/service";
import { OperateStore } from "../src/operate/store";

/**
 * The Operate step end to end, through its HTTP handler, on the demo
 * stand-ins: no network, no keys. The demo's history is made by the real
 * checks, so these tests cover onboarding, the scout, the analyst and the
 * pricer as well as the routes.
 */

let demo: Demo;
let id: string;
let handler: (request: Request) => Promise<Response>;

const call = async <T = Record<string, unknown>>(method: "GET" | "POST", path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: T }> => {
  const response = await handler(new Request(`http://operate.test${path}`, { method, headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
  return { status: response.status, body: (await response.json()) as T };
};

before(async () => {
  demo = await createDemo();
  id = demo.companyId!;
  handler = createOperateHandler({ services: [demo.service] });
});

test("the demo company has a history made by the real checks", async () => {
  const listed = await call<{ companies: Array<{ company_id: string; mode: string }> }>("GET", "/companies");
  assert.deepEqual(listed.body.companies.map((company) => [company.company_id, company.mode]), [[id, "demo"]]);

  const { status, body: snapshot } = await call<OperateSnapshot>("GET", `/companies/${id}`);
  assert.equal(status, 200);
  assert.equal(snapshot.schema_version, "operate-snapshot/v1");
  assert.equal(snapshot.frozen, false);
  assert.equal(snapshot.mode, "demo");
  // The market the scout's readings add up to is the one block B's report gave for the same competitors.
  assert.deepEqual(snapshot.market.prices, { count: 6, min: 24, median: 30.91, max: 86.4 });
  assert.equal(snapshot.market.floor, 14.94);
  // 19 at the start, raised by the founder, half of it taken back when sales fell.
  assert.equal(snapshot.products.length, 1);
  assert.equal(snapshot.products[0]!.price, 21);
  assert.deepEqual(
    snapshot.proposals.map((proposal) => [proposal.status, proposal.current_price, proposal.proposed_price, proposal.rules[0]?.rule]).slice(-2),
    [
      ["applied", 22, 21, "demand_drop_after_raise"],
      ["applied", 19, 22, "manual"],
    ],
  );
  assert.ok(snapshot.sales.last_30d.orders > 20);
  assert.ok(snapshot.sales.active_subscriptions > 50);
  assert.ok(snapshot.events.length > 10 && snapshot.events.length <= 30);
  assert.equal(snapshot.progress, null);
  // A competitor block B found no comparable plan for is listed, and stays out of the market figures.
  const deputy = snapshot.competitors.find((competitor) => competitor.name === "Deputy");
  assert.ok(deputy && deputy.watched_price === null);
  assert.ok(!JSON.stringify(snapshot).includes("api_key"), "no key in what the dashboard reads");
});

test("every demo record says it is demo data", () => {
  const records = demo.service.store.records(id);
  const outside = records.filter((record) => ["sale", "subscription", "competitor_price", "competitor_change", "own_price"].includes(record.kind) && !["demo", "block_b"].includes(record.source.type));
  assert.deepEqual(outside.map((record) => `${record.kind}:${record.source.type}`), []);
});

test("the same view can be frozen at a past moment", async () => {
  const at = new Date(Date.now() - 40 * 86_400_000).toISOString();
  const { body: past } = await call<OperateSnapshot>("GET", `/companies/${id}?at=${encodeURIComponent(at)}`);
  assert.equal(past.frozen, true);
  assert.equal(past.as_of, at);
  assert.equal(past.products[0]!.price, 19, "before the raise");
  assert.equal(past.proposals.length, 0, "no proposal existed yet");
  assert.ok(past.events.every((event) => event.at <= at));
  // Shiftbase had not raised its price to 30 yet... or had only just: either way the frozen view is not today's.
  const now = (await call<OperateSnapshot>("GET", `/companies/${id}`)).body;
  assert.notDeepEqual(past.sales.last_30d, now.sales.last_30d);
  assert.notEqual(past.market.prices?.min, now.market.prices?.min);

  const bad = await call<{ error: { code: string } }>("GET", `/companies/${id}?at=yesterday`);
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, "invalid_request");
});

test("the series for the charts line up day by day", async () => {
  const { body: timeline } = await call<TimelineSeries>("GET", `/companies/${id}/timeline`);
  assert.equal(timeline.schema_version, "operate-timeline/v1");
  const days = timeline.days.length;
  assert.ok(days >= 60);
  for (const series of [timeline.our_price, timeline.market_median, timeline.orders, timeline.revenue, ...timeline.competitors.map((line) => line.prices)]) assert.equal(series.length, days);
  assert.deepEqual([...new Set(timeline.our_price)], [19, 22, 21]);
  assert.deepEqual(timeline.markers.filter((marker) => marker.kind === "own_price").map((marker) => [marker.from, marker.to]), [
    [19, 22],
    [22, 21],
  ]);
  assert.equal(timeline.markers.filter((marker) => marker.kind === "competitor_change").length, 3);

  const { body: sales } = await call<SalesReport>("GET", `/companies/${id}/sales`);
  assert.deepEqual(sales.by_price.map((row) => row.price), [19, 22, 21]);
  assert.ok(sales.by_price[0]!.orders_per_day > sales.by_price[2]!.orders_per_day, "the demo's customers buy less at a higher price");
  assert.equal(sales.by_price.reduce((sum, row) => sum + row.orders, 0), timeline.orders.reduce((sum, orders) => sum + orders, 0));

  const { body: impact } = await call<ImpactReport>("GET", `/companies/${id}/impact?window_days=7`);
  assert.equal(impact.entries.length, 5);
  assert.ok(impact.entries.every((entry) => entry.summary.length > 0 && ["ok", "low"].includes(entry.confidence)));
});

test("competitors cutting prices becomes a proposal, and approving it changes the price in Creem", async () => {
  const before = (await call<OperateSnapshot>("GET", `/companies/${id}`)).body;
  const { status, body } = await call<{ tick: { jobs: Array<{ job: string; status: string; detail: string }> }; snapshot: OperateSnapshot }>("POST", `/companies/${id}/tick`, {});
  assert.equal(status, 200);
  assert.deepEqual(body.tick.jobs.map((job) => [job.job, job.status]), [
    ["sales", "ok"],
    ["watch", "ok"],
    ["pricing", "ok"],
  ]);
  assert.match(body.tick.jobs[1]!.detail, /3 price changes/);
  assert.ok(body.snapshot.market.prices!.median < before.market.prices!.median);

  const open = body.snapshot.proposals.filter((proposal) => proposal.status === "proposed");
  assert.equal(open.length, 1);
  const proposal = open[0]!;
  assert.equal(proposal.rules[0]!.rule, "market_moved");
  assert.equal(proposal.current_price, 21);
  assert.equal(proposal.proposed_price, 18);
  assert.ok(proposal.rules[0]!.sources.length > 0, "the proposal names the pages it rests on");
  assert.equal(body.snapshot.products[0]!.price, 21, "approve mode: nothing changes until the founder says so");

  // Checking again changes nothing: the same proposal stays open.
  const again = await call<{ snapshot: OperateSnapshot }>("POST", `/companies/${id}/tick`, { jobs: ["pricing"] });
  assert.deepEqual(again.body.snapshot.proposals.filter((p) => p.status === "proposed").map((p) => p.proposal_id), [proposal.proposal_id]);

  const patches = demo.creem.calls.filter((entry) => entry.startsWith("updatePrice")).length;
  const approved = await call<{ proposal: Proposal; snapshot: OperateSnapshot }>("POST", `/companies/${id}/proposals/${proposal.proposal_id}/approve`, {});
  assert.equal(approved.status, 200);
  assert.equal(approved.body.proposal.status, "applied");
  assert.ok(approved.body.proposal.applied?.price_id);
  assert.equal(approved.body.snapshot.products[0]!.price, 18);
  // A dry run, then the change itself.
  assert.deepEqual(demo.creem.calls.filter((entry) => entry.startsWith("updatePrice")).slice(patches).map((entry) => entry.split(" ").slice(2).join(" ")), ["1800 dry", "1800"]);
  assert.equal((await demo.creem.listPrices(approved.body.snapshot.products[0]!.product_id))[0]!.price, 1800);

  const twice = await call<{ error: { code: string } }>("POST", `/companies/${id}/proposals/${proposal.proposal_id}/approve`, {});
  assert.equal(twice.status, 409);
  assert.equal(twice.body.error.code, "proposal_state");

  const reverted = await call<{ proposal: Proposal; snapshot: OperateSnapshot }>("POST", `/companies/${id}/proposals/${proposal.proposal_id}/revert`, {});
  assert.equal(reverted.body.proposal.status, "reverted");
  assert.equal(reverted.body.snapshot.products[0]!.price, 21);
});

test("automatic pricing needs the founder's limits, and then applies inside them", async () => {
  const refused = await call<{ error: { code: string } }>("POST", `/companies/${id}/settings`, { pricing_mode: "auto", guardrails: { max_price: null } });
  assert.equal(refused.status, 422);
  assert.equal(refused.body.error.code, "auto_needs_limits");

  const set = await call<OperateSnapshot>("POST", `/companies/${id}/settings`, { pricing_mode: "auto", guardrails: { min_price: 17, max_price: 30, cooldown_hours: 0 } });
  assert.equal(set.status, 200);
  assert.equal(set.body.settings.pricing_mode, "auto");
  assert.equal(set.body.settings.guardrails.max_step_pct, 0.15, "what was not sent stays as it was");

  const { body } = await call<{ proposal: Proposal | null; detail: string; snapshot: OperateSnapshot }>("POST", `/companies/${id}/pricing/evaluate`, {});
  assert.equal(body.proposal?.status, "applied", body.detail);
  assert.equal(body.proposal?.decided_by, "auto");
  assert.equal(body.snapshot.products[0]!.price, 18);

  const bad = await call<{ error: { code: string } }>("POST", `/companies/${id}/settings`, { pricing_mode: "sometimes" });
  assert.equal(bad.status, 422);
  await call("POST", `/companies/${id}/settings`, { pricing_mode: "approve" });
});

test("the founder can set the price by hand, and the rules keep that place against the market", async () => {
  const { status, body } = await call<{ proposal: Proposal; snapshot: OperateSnapshot }>("POST", `/companies/${id}/pricing/set`, { price: 20, reason: "Round number." });
  assert.equal(status, 200);
  assert.equal(body.proposal.rules[0]!.rule, "manual");
  assert.equal(body.snapshot.products[0]!.price, 20);
  assert.equal(body.snapshot.market.target, round(body.snapshot.market.prices!.median * (1 + body.snapshot.settings.position_pct)));
  assert.ok(Math.abs(body.snapshot.market.target! - 20) < 0.5);
  assert.equal((await call("POST", `/companies/${id}/pricing/set`, { price: 20 })).status, 409);
  assert.equal((await call("POST", `/companies/${id}/pricing/set`, { price: "20" })).status, 422);
});

const round = (value: number) => Math.round(value * 100) / 100;

test("past prices are filled in from the Time Machine, once", async () => {
  const first = await call<{ status: string; readings_added: number; fetches: number; pages: unknown[] }>("POST", `/companies/${id}/backfill`, { months: 18, points: 4 });
  assert.equal(first.status, 200);
  assert.equal(first.body.status, "done");
  assert.ok(first.body.readings_added > 0);
  assert.equal(first.body.pages.length, 6);
  const { body: snapshot } = await call<OperateSnapshot>("GET", `/companies/${id}`);
  assert.equal(snapshot.capabilities.time_machine, "ok");

  const second = await call<{ readings_added: number; fetches: number }>("POST", `/companies/${id}/backfill`, { months: 18, points: 4 });
  assert.deepEqual([second.body.readings_added, second.body.fetches], [0, 0], "copies already read are not read again");

  // The view frozen a year back now has a market, from the past copies alone.
  const yearAgo = new Date(Date.now() - 300 * 86_400_000).toISOString();
  const { body: past } = await call<OperateSnapshot>("GET", `/companies/${id}?at=${encodeURIComponent(yearAgo)}`);
  assert.ok(past.market.prices && past.market.prices.count >= 2);
  assert.equal(past.products[0]?.price ?? null, null, "we were not selling yet");
});

test("the shared log can be read and written by anyone with access", async () => {
  const added = await call<{ record: TimelineRecord }>("POST", `/companies/${id}/memory`, { text: "Landing page headline changed to lead with the price.", tags: ["landing"], agent: "operator" });
  assert.equal(added.status, 201);
  assert.equal(added.body.record.kind, "note");

  const notes = await call<{ records: TimelineRecord[] }>("GET", `/companies/${id}/memory?kind=note&limit=5`);
  assert.ok(notes.body.records.length <= 5 && notes.body.records.every((record) => record.kind === "note"));
  assert.equal(notes.body.records[0]!.kind === "note" && notes.body.records[0]!.data.text, "Landing page headline changed to lead with the price.");
  assert.equal((await call("POST", `/companies/${id}/memory`, {})).status, 422);

  const found = await call<{ results: Array<{ url: string }>; as_of: string | null }>("POST", "/search", { query: "shift scheduling pricing", company_id: id });
  assert.equal(found.status, 200);
  assert.ok(found.body.results.length > 0);
  const remembered = await call<{ records: TimelineRecord[] }>("GET", `/companies/${id}/memory?kind=note&limit=1`);
  assert.match(remembered.body.records[0]!.kind === "note" ? remembered.body.records[0]!.data.text : "", /Searched "shift scheduling pricing"/);
  assert.equal((await call("POST", "/search", {})).status, 422);
});

test("a competitor can be added and is read on the next check", async () => {
  const url = "https://newrival.example";
  demo.watch.pages.set(`${url}/pricing`, { name: "NewRival", history: [{ at: 0, plans: [{ name: "Team", price: 15, currency: "EUR", billing_period: "monthly", unit: null }] }] });
  const added = await call<OperateSnapshot>("POST", `/companies/${id}/competitors`, { action: "add", name: "NewRival", url, pricing_url: `${url}/pricing` });
  assert.equal(added.status, 200);
  assert.equal((await call("POST", `/companies/${id}/competitors`, { action: "add", name: "NewRival", url })).status, 409);

  const { body } = await call<{ snapshot: OperateSnapshot }>("POST", `/companies/${id}/tick`, { jobs: ["watch"] });
  const rival = body.snapshot.competitors.find((competitor) => competitor.name === "NewRival")!;
  assert.equal(rival.watched_tier, "Team");
  assert.equal(rival.watched_price, 15);
  assert.equal(body.snapshot.market.prices!.min, 15);

  const untracked = await call<OperateSnapshot>("POST", `/companies/${id}/competitors`, { action: "untrack", competitor_id: rival.competitor_id });
  assert.notEqual(untracked.body.market.prices!.min, 15, "a competitor no longer watched leaves the market figures");
});

test("the scout finds a competitor nobody listed; it is a candidate until the founder has it watched", async () => {
  const { body } = await call<{ tick: { jobs: Array<{ job: string; status: string; detail: string }> }; snapshot: OperateSnapshot }>("POST", `/companies/${id}/tick`, { jobs: ["discover"] });
  assert.deepEqual(body.tick.jobs.map((job) => [job.job, job.status]), [["discover", "ok"]]);
  assert.match(body.tick.jobs[0]!.detail, /RotaPilot/);
  const found = body.snapshot.competitors.find((competitor) => competitor.name === "RotaPilot")!;
  assert.deepEqual([found.status, found.pricing_url, found.watched_price], ["candidate", "https://rotapilot.example/pricing", null]);
  const appeared = body.snapshot.events.find((event) => event.kind === "competitor_appeared" && event.title.includes("RotaPilot"))!;
  assert.equal(appeared.agent, "scout");
  assert.equal(appeared.url, "https://rotapilot.example/", "the find links to the page it was found on");
  const before = body.snapshot.market.prices!;

  // Looking again finds nothing new, and a candidate is not read or counted.
  const again = await call<{ tick: { jobs: Array<{ detail: string }> }; snapshot: OperateSnapshot }>("POST", `/companies/${id}/tick`, { jobs: ["discover", "watch"] });
  assert.match(again.body.tick.jobs.find((job) => job.detail.includes("searches"))!.detail, /no competitor that is not already on the list/);
  assert.deepEqual(again.body.snapshot.market.prices, before);

  await call("POST", `/companies/${id}/competitors`, { action: "track", competitor_id: found.competitor_id });
  const watched = await call<{ snapshot: OperateSnapshot }>("POST", `/companies/${id}/tick`, { jobs: ["watch"] });
  const tracked = watched.body.snapshot.competitors.find((competitor) => competitor.name === "RotaPilot")!;
  assert.deepEqual([tracked.status, tracked.watched_tier, tracked.watched_price], ["tracked", "Team", 17]);
  assert.equal(watched.body.snapshot.market.prices!.count, before.count + 1);
  await call("POST", `/companies/${id}/competitors`, { action: "untrack", competitor_id: found.competitor_id });
});

test("errors have one shape, and unbuilt routes say so", async () => {
  const missing = await call<{ error: { code: string; message: string } }>("GET", "/companies/nobody");
  assert.deepEqual([missing.status, missing.body.error.code], [404, "no_such_company"]);
  assert.equal((await call("GET", `/companies/${id}/nothing`)).status, 404);
  assert.equal((await call("POST", `/companies/${id}/proposals/prop_missing/approve`, {})).status, 404);
  assert.equal((await call("POST", "/webhooks/keenable", {})).status, 501);
  assert.equal((await call("POST", "/webhooks/creem/nobody", {})).status, 404);
  // The operator needs a model; without one it says so instead of failing.
  const ask = await call<{ error: { code: string } }>("POST", `/companies/${id}/ask`, { question: "Why did sales drop?" });
  assert.deepEqual([ask.status, ask.body.error.code], [503, "no_llm"]);
  assert.equal((await call("POST", `/companies/${id}/ask`, {})).status, 422);
  assert.equal((await call("POST", "/companies", { profile: {} })).status, 422);
  const health = await call<{ ok: boolean; modes: string[] }>("GET", "/health");
  assert.deepEqual([health.body.ok, health.body.modes], [true, ["demo"]]);
});

test("only allowed origins and holders of the token get in", async () => {
  const guarded = createOperateHandler({ services: [demo.service], token: "s3cret", allowedOrigins: ["http://localhost:3000"] });
  const ask = (headers: Record<string, string>, method = "GET", path = "/companies") => guarded(new Request(`http://operate.test${path}`, { method, headers }));
  assert.equal((await ask({})).status, 401);
  assert.equal((await ask({ authorization: "Bearer s3cret" })).status, 200);
  assert.equal((await ask({}, "GET", "/health")).status, 200);
  assert.equal((await ask({ origin: "http://evil.example", authorization: "Bearer s3cret" })).status, 403);
  const preflight = await ask({ origin: "http://localhost:3000" }, "OPTIONS");
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "http://localhost:3000");
});

// ---------------------------------------------------------------------------
// Taking a company on outside demo mode
// ---------------------------------------------------------------------------

test("a company with no Creem key gets a test store of its own, and survives a restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "operate-live-"));
  try {
    const clock = new DemoClock();
    const creem = new FakeCreem(clock.now);
    const watch = new FakeWatch(clock.now);
    let sandboxes = 0;
    const make = () =>
      new OperateService({
        store: new OperateStore(dir),
        mode: "live",
        watch,
        creemFor: (_company, secrets) => (secrets.creem_api_key ? creem : null),
        createSandbox: async () => {
          sandboxes += 1;
          return { apiKey: "creem_test_made", storeId: "sto_made", claimUrl: "https://creem.io/claim/x", expiresAt: null };
        },
        extract: readDemoPage,
        env: {},
      });
    const service = make();
    const live = createOperateHandler({ services: [service] });
    const post = async (path: string, body: unknown) => {
      const response = await live(new Request(`http://operate.test${path}`, { method: "POST", body: JSON.stringify(body) }));
      return { status: response.status, body: (await response.json()) as { company_id: string; created: boolean; snapshot: OperateSnapshot } };
    };

    const result = demoResult(new URL("../examples", import.meta.url).pathname);
    const first = await post("/companies", result);
    assert.equal(first.status, 201);
    assert.equal(sandboxes, 1);
    const snapshot = first.body.snapshot;
    assert.equal(snapshot.mode, "live");
    assert.ok(!first.body.company_id.startsWith("demo-"));
    assert.deepEqual([snapshot.creem.own_sandbox, snapshot.creem.store_id, snapshot.creem.claim_url], [true, "sto_made", "https://creem.io/claim/x"]);
    // One product at the price the founder named, in the currency the research was in.
    assert.deepEqual(snapshot.products.map((product) => [product.tier_name, product.price, product.currency, product.primary]), [["Standard", 19, "EUR", true]]);
    assert.equal(snapshot.competitors.length, 10);
    // The pricing page is one on the competitor's own site, or none: never a review site or a help article.
    for (const competitor of snapshot.competitors) {
      if (competitor.pricing_url) assert.equal(new URL(competitor.pricing_url).hostname.replace(/^www\./, "").endsWith(new URL(competitor.url).hostname.replace(/^www\./, "")), true, competitor.pricing_url);
    }
    assert.deepEqual(snapshot.market.prices, { count: 6, min: 24, median: 30.91, max: 86.4 });
    assert.equal(snapshot.settings.pricing_mode, "approve");
    assert.equal(snapshot.settings.guardrails.min_price, 14.94);

    // The same company again is the same company.
    const second = await post("/companies", result);
    assert.deepEqual([second.status, second.body.created, second.body.company_id, sandboxes], [200, false, first.body.company_id, 1]);

    // A new process finds it on disk, key included, and the key is nowhere a route returns.
    const restarted = make();
    const again = restarted.snapshot(first.body.company_id);
    assert.equal(again.products[0]!.price, 19);
    assert.equal(restarted.store.getSecrets(first.body.company_id).creem_api_key, "creem_test_made");
    assert.ok(!readFileSync(join(dir, first.body.company_id, "company.json"), "utf8").includes("creem_test_made"));
    assert.ok(!readFileSync(join(dir, first.body.company_id, "timeline.jsonl"), "utf8").includes("creem_test_made"));
    assert.ok(!JSON.stringify(again).includes("creem_test_made"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a Creem webhook is believed only when signed, makes the sales be read at once, and counts once", async () => {
  const send = async (body: string, signature: string | null) => {
    const response = await handler(new Request(`http://operate.test/webhooks/creem/${id}`, { method: "POST", body, headers: signature ? { "creem-signature": signature } : {} }));
    return { status: response.status, body: (await response.json()) as { duplicate?: boolean; event?: string; error?: { code: string } } };
  };
  const body = JSON.stringify({ id: "evt_demo_1", eventType: "checkout.completed", object: { note: "päivää" } });
  assert.deepEqual([(await send(body, "00")).status, (await send(body, "00")).body.error?.code], [409, "no_webhook_secret"]);

  demo.service.store.saveSecrets(id, { ...demo.service.store.getSecrets(id), creem_webhook_secret: "whsec_demo" });
  const signature = createHmac("sha256", "whsec_demo").update(body).digest("hex");
  assert.equal((await send(body, null)).status, 401);
  assert.equal((await send(`${body} `, signature)).status, 401);

  const syncs = () => demo.creem.calls.filter((entry) => entry.startsWith("searchTransactions")).length;
  const before = syncs();
  const first = await send(body, signature);
  assert.deepEqual([first.status, first.body.duplicate, first.body.event], [200, false, "checkout.completed"]);
  // The check runs behind the answer; the next call to the company waits for it.
  await demo.service.tick(id, ["pricing"]);
  assert.equal(syncs(), before + 1, "the sales were read from Creem's API, not from the webhook's body");
  assert.equal(demo.service.snapshot(id).capabilities.webhooks, "ok");

  const again = await send(body, signature);
  assert.deepEqual([again.status, again.body.duplicate], [200, true]);
  await demo.service.tick(id, ["pricing"]);
  assert.equal(syncs(), before + 1, "a retried webhook starts nothing");
  assert.ok(!JSON.stringify(demo.service.snapshot(id)).includes("whsec_demo"));
});

// ---------------------------------------------------------------------------
// The operator's tools (the model itself is not called here)
// ---------------------------------------------------------------------------

test("the operator's tools read the shared data, and can suggest a price but never apply one", async () => {
  const steps: AskStep[] = [];
  const tools = operatorTools(demo.service, id, steps);
  assert.deepEqual(tools.map((tool) => tool.name), ["sales_report", "price_moves_and_effects", "company_at", "check_now", "search_web", "suggest_price", "market_watch", "read_notes", "remember"]);
  const use = async (name: string, input: unknown): Promise<string> => {
    const tool = tools.find((t) => t.name === name) as unknown as { parse(input: unknown): unknown; run(input: unknown): unknown };
    return String(await tool.run(tool.parse(input)));
  };

  const sales = JSON.parse(await use("sales_report", {})) as { by_price: Array<{ price: number }>; totals: { orders: number } };
  assert.ok(sales.by_price.length >= 3 && sales.totals.orders > 0);
  const moves = JSON.parse(await use("price_moves_and_effects", { window_days: 7 })) as Array<{ summary: string; confidence: string }>;
  assert.ok(moves.some((move) => /Our price: 19 → 22/.test(move.summary)));
  const past = JSON.parse(await use("company_at", { at: new Date(Date.now() - 40 * 86_400_000).toISOString() })) as { our_product: { price: number } };
  assert.equal(past.our_product.price, 19);
  await assert.rejects(use("company_at", { at: "last tuesday" }), ToolError);

  const before = demo.service.snapshot(id);
  const price = before.products[0]!.price;
  // In automatic mode too, a price from the chat only waits.
  await call("POST", `/companies/${id}/settings`, { pricing_mode: "auto", guardrails: { min_price: 16, max_price: 30 } });
  const suggested = JSON.parse(await use("suggest_price", { price: price + 2, reason: "Sales held up after the last raise." })) as { proposal_id: string; status: string };
  assert.equal(suggested.status, "proposed");
  const after = demo.service.snapshot(id);
  assert.equal(after.products[0]!.price, price, "the price did not move");
  const waiting = after.proposals.find((proposal) => proposal.proposal_id === suggested.proposal_id)!;
  assert.deepEqual([waiting.status, waiting.proposed_price, waiting.rules[0]!.rule], ["proposed", price + 2, "manual"]);
  assert.match(waiting.rules[0]!.reason, /^Suggested by the operator: Sales held up/);
  await assert.rejects(use("suggest_price", { price: 99, reason: "Too high." }), (error: unknown) => error instanceof ToolError && /over the founder's maximum/.test(String(error.content)));
  await assert.rejects(use("suggest_price", { price: 5, reason: "Too low." }), (error: unknown) => error instanceof ToolError && /under the/.test(String(error.content)));
  await call("POST", `/companies/${id}/proposals/${suggested.proposal_id}/reject`, {});
  await call("POST", `/companies/${id}/settings`, { pricing_mode: "approve" });

  assert.equal(await use("remember", { text: "The founder wants to stay the cheapest flat-price option.", url: "https://example.com/notes" }), "Noted.");
  const notes = JSON.parse(await use("read_notes", { limit: 3 })) as Array<{ who: string; text: string }>;
  assert.deepEqual([notes[0]!.who, notes[0]!.text], ["operator", "The founder wants to stay the cheapest flat-price option."]);
  const found = JSON.parse(await use("search_web", { query: "shift swap app pricing" })) as { results: unknown[] };
  assert.ok(found.results.length > 0);
  // Every call is kept for the answer's trace, failed ones included.
  assert.equal(steps.length, 10);
  assert.ok(steps.some((step) => step.result.startsWith("failed:")));

  const view = JSON.parse(briefing(demo.service.snapshot(id))) as { company: string; mode: string; competitors: Array<{ source: string }> };
  assert.deepEqual([view.company, view.mode], ["ShiftSwap", "demo"]);
  assert.ok(view.competitors.every((competitor) => competitor.source.startsWith("http")), "every competitor in the briefing has a URL");
});

// ---------------------------------------------------------------------------
// Keenable Monitors
// ---------------------------------------------------------------------------

test("with Keenable monitors on, pages are read again only when a monitor saw them change; switching off pauses them", async () => {
  const monitors = () => [...demo.watch.monitored.values()];
  const reads = () => demo.watch.calls.filter((entry) => entry.startsWith("readPrices")).map((entry) => Number(entry.split(" ")[1]));
  assert.equal(demo.service.snapshot(id).settings.keenable_monitors, false, "off until switched on");
  assert.equal(monitors().length, 0);

  const on = await call<OperateSnapshot>("POST", `/companies/${id}/settings`, { keenable_monitors: true });
  assert.equal(on.body.settings.keenable_monitors, true);
  // A check someone asks for makes the monitors and still reads every page.
  const first = await call<{ tick: { jobs: Array<{ detail: string }> }; snapshot: OperateSnapshot }>("POST", `/companies/${id}/tick`, { jobs: ["watch"] });
  const watched = first.body.snapshot.competitors.filter((competitor) => competitor.monitored);
  assert.ok(watched.length >= 6);
  assert.match(first.body.tick.jobs[0]!.detail, new RegExp(`Keenable monitors watch ${watched.length} of ${watched.length} pricing pages \\(${watched.length} new\\)`));
  assert.equal(first.body.snapshot.capabilities.page_monitors, "ok");
  assert.equal(reads().at(-1), watched.length);
  assert.equal(monitors().filter((monitor) => monitor.kind === "page").length, watched.length);

  // The scheduler's own check, nothing changed: no page is read.
  const before = reads().length;
  const quiet = await demo.service.tick(id, ["watch"], { scheduled: true });
  assert.match(quiet.jobs[0]!.detail, /nothing to read again/);
  assert.equal(reads().length, before);

  // One page changes. The monitor says so in its own words, and only that page is read and checked.
  const shiftbase = first.body.snapshot.competitors.find((competitor) => competitor.name === "Shiftbase")!;
  const was = shiftbase.watched_price!;
  // (The stand-in's clock is in milliseconds: the change must fall after the monitor's last run.)
  await new Promise((resolve) => setTimeout(resolve, 5));
  demo.watch.change(shiftbase.pricing_url!, "Basic (billed monthly)", was + 2, Date.now());
  await new Promise((resolve) => setTimeout(resolve, 5));
  const noticed = await demo.service.tick(id, ["watch"], { scheduled: true });
  assert.match(noticed.jobs[0]!.detail, /1 saw a change.*Read 1 of 1 pricing pages; 1 price change/);
  assert.equal(reads().at(-1), 1);
  const after = demo.service.snapshot(id);
  assert.equal(after.competitors.find((competitor) => competitor.name === "Shiftbase")!.watched_price, was + 2);
  const signal = after.events.find((event) => event.kind === "market_signal")!;
  assert.match(signal.title, /Keenable's monitor saw Shiftbase's pricing page change/);
  assert.match(signal.detail ?? "", new RegExp(`${was} → ${was + 2}`));

  // The market watch gets one search monitor for each thing it watches.
  const market = await call<{ tick: { jobs: Array<{ job: string; detail: string }> }; snapshot: OperateSnapshot }>("POST", `/companies/${id}/tick`, { jobs: ["signals"] });
  const topics = market.body.snapshot.topics;
  assert.equal(topics.length, 4);
  assert.ok(topics.every((topic) => topic.monitored));
  assert.match(market.body.tick.jobs[0]!.detail, /Watching 4 things that could move this market, 4 with a Keenable monitor/);
  assert.equal(monitors().filter((monitor) => monitor.kind === "search").length, 4);

  // A competitor no longer watched has its monitor paused; switching monitors off pauses the rest.
  await call("POST", `/companies/${id}/competitors`, { action: "untrack", competitor_id: shiftbase.competitor_id });
  await demo.service.tick(id, ["pricing"]);
  assert.equal(monitors().filter((monitor) => monitor.status === "paused").length, 1);
  const off = await call<OperateSnapshot>("POST", `/companies/${id}/settings`, { keenable_monitors: false });
  await demo.service.tick(id, ["pricing"]);
  assert.ok(monitors().every((monitor) => monitor.status === "paused"));
  assert.ok(off.body.competitors.every((competitor) => !competitor.monitored));

  const removed = await call<{ affected: number; snapshot: OperateSnapshot }>("POST", `/companies/${id}/monitors`, { action: "delete" });
  assert.equal(removed.body.affected, watched.length + 4);
  assert.ok(removed.body.snapshot.topics.every((topic) => !topic.monitored));
  assert.equal(monitors().length, 0);
  assert.equal((await call("POST", `/companies/${id}/monitors`, { action: "explode" })).status, 422);
  await call("POST", `/companies/${id}/competitors`, { action: "track", competitor_id: shiftbase.competitor_id });
});

// ---------------------------------------------------------------------------
// The plan for the agent team
// ---------------------------------------------------------------------------

test("the founder subscribes to the agent team through Creem, and the plan follows what Creem says", async () => {
  demo.planCreem.autoPay = false;
  const start = demo.service.snapshot(id).plan;
  assert.deepEqual(start, { offered: true, required: false, status: "none", price: 29, currency: "EUR", checkout_url: null, since: null });

  const asked = await call<{ plan: OperateSnapshot["plan"]; snapshot: OperateSnapshot }>("POST", `/companies/${id}/plan/subscribe`, {});
  assert.equal(asked.body.plan.status, "pending");
  assert.match(asked.body.plan.checkout_url ?? "", /^https:\/\/creem\.example\/demo\/checkout\//);
  assert.deepEqual(demo.planCreem.calls.filter((entry) => entry.startsWith("createProduct")), ["createProduct Founder Copilot Operate"]);
  // Asking again while unpaid gives the same link, not a second checkout or a second product.
  const again = await call<{ plan: OperateSnapshot["plan"] }>("POST", `/companies/${id}/plan/subscribe`, {});
  assert.equal(again.body.plan.checkout_url, asked.body.plan.checkout_url);
  assert.equal(demo.planCreem.checkouts.size, 1);
  assert.equal((await call<{ plan: OperateSnapshot["plan"] }>("GET", `/companies/${id}/plan`)).body.plan.status, "pending");

  const [checkoutId] = [...demo.planCreem.checkouts.keys()];
  demo.planCreem.payCheckout(checkoutId!);
  const paid = await call<{ plan: OperateSnapshot["plan"]; snapshot: OperateSnapshot }>("POST", `/companies/${id}/plan/refresh`, {});
  assert.equal(paid.body.plan.status, "active");
  assert.ok(paid.body.plan.since);
  assert.equal(paid.body.plan.checkout_url, null);
  assert.equal(paid.body.snapshot.plan.status, "active");
  assert.ok(paid.body.snapshot.events.some((event) => /plan is active/.test(event.title + (event.detail ?? ""))));

  demo.planCreem.cancelCheckout(checkoutId!);
  assert.equal((await call<{ plan: OperateSnapshot["plan"] }>("POST", `/companies/${id}/plan/refresh`, {})).body.plan.status, "canceled");
  // Not required here: the team keeps working without a plan.
  assert.equal((await call("POST", `/companies/${id}/tick`, { jobs: ["pricing"] })).status, 200);
});

test("where a plan is required, the team works only once it is paid", async () => {
  const gated = await createDemo({ history: false, planRequired: true });
  gated.planCreem.autoPay = false;
  const guarded = createOperateHandler({ services: [gated.service] });
  const send = async (method: "GET" | "POST", path: string, body?: unknown) => {
    const response = await guarded(new Request(`http://operate.test${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
    return { status: response.status, body: (await response.json()) as { company_id?: string; error?: { code: string }; plan?: OperateSnapshot["plan"]; snapshot?: OperateSnapshot } };
  };
  const taken = await send("POST", "/companies", demoResult(new URL("../examples", import.meta.url).pathname));
  const company = taken.body.company_id!;
  assert.deepEqual([taken.status, taken.body.snapshot!.plan.required, taken.body.snapshot!.plan.status], [201, true, "none"]);

  for (const path of ["tick", "backfill", "ask"]) {
    const refused = await send("POST", `/companies/${company}/${path}`, { question: "Anything new?" });
    assert.deepEqual([refused.status, refused.body.error?.code], [402, "plan_required"], path);
  }
  // Reading stays open: the founder can see the company and the price of the plan.
  assert.equal((await send("GET", `/companies/${company}`)).status, 200);

  await send("POST", `/companies/${company}/plan/subscribe`, {});
  gated.planCreem.payCheckout([...gated.planCreem.checkouts.keys()][0]!);
  assert.equal((await send("POST", `/companies/${company}/plan/refresh`, {})).body.plan!.status, "active");
  assert.equal((await send("POST", `/companies/${company}/tick`, {})).status, 200);
});

// ---------------------------------------------------------------------------
// The market watch: what could move this market, and what followed last time
// ---------------------------------------------------------------------------

test("the scout watches the web for what could move this market, dates what it finds, and shows what followed earlier events", async () => {
  const fresh = await createDemo();
  const company = fresh.companyId!;
  const serve = createOperateHandler({ services: [fresh.service] });
  const ask = async <T>(method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; body: T }> => {
    const response = await serve(new Request(`http://operate.test/companies/${company}${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
    return { status: response.status, body: (await response.json()) as T };
  };
  const DAY = 86_400_000;

  // The list was written for this market on the first check, and two months of news were found under it.
  const start = (await ask<OperateSnapshot>("GET", "")).body;
  assert.deepEqual(start.topics.map((topic) => [topic.area, topic.added_by, topic.status, topic.signals]), [["costs", "scout", "active", 3], ["demand", "scout", "active", 1], ["rules", "scout", "active", 0], ["competitors", "scout", "active", 0]]);
  assert.equal(start.jobs.signals.last_status, "ok");
  const costs = start.topics[0]!;
  assert.equal(start.signals.length, 4);
  // Each signal carries its page, its topic, a rating, and what to check; a page with no event in it was left out.
  for (const signal of start.signals) {
    assert.match(signal.url, /^https:\/\/news\.example\//);
    assert.equal(signal.source, "demo");
    assert.ok((signal.importance ?? 0) >= 4);
  }
  assert.ok(!start.signals.some((signal) => /guide/i.test(signal.title)));
  assert.deepEqual([...new Set(start.signals.map((signal) => signal.hint))].sort(), ["check_unit_cost", "watch_demand"]);
  // A signal sits on the timeline where it was published, not where it was found.
  const oldest = start.signals.at(-1)!;
  assert.ok(Math.abs(Date.now() - Date.parse(oldest.at) - 47 * DAY) < DAY);
  const frozen = (await ask<OperateSnapshot>("GET", `?at=${new Date(Date.now() - 40 * DAY).toISOString()}`)).body;
  assert.equal(frozen.signals.length, 2);
  const series = (await ask<TimelineSeries>("GET", "/timeline")).body;
  assert.equal(series.markers.filter((marker) => marker.kind === "signal").length, 4);
  assert.ok(series.markers.filter((marker) => marker.kind === "signal").every((marker) => marker.url && marker.topic_id));

  // What followed the earlier events on a topic: counted from the log, and said to be few.
  const before = (await ask<PrecedentReport>("GET", `/precedents?topic=${costs.topic_id}`)).body;
  assert.equal(before.window_days, 14);
  assert.equal(before.events.length, 2, "two reports a day apart are one event");
  assert.deepEqual(before.events.map((event) => [event.complete, event.reports]), [[true, 0], [true, 1]]);
  assert.deepEqual(before.events[1]!.competitor_moves.map((move) => move.name), ["7shifts", "Shiftbase"]);
  assert.deepEqual(before.events[0]!.competitor_moves.map((move) => [move.name, move.from, move.to, move.days_after]), [["Työvuorolista", 22, 24, 2]]);
  assert.deepEqual([before.expectation.based_on, before.expectation.confidence, before.expectation.competitor_direction, before.expectation.competitors_moved], [2, "low", "up", 1.5]);
  assert.ok(before.expectation.competitor_change_pct! > 0.05);
  assert.match(before.summary, /after 2 earlier events like this.*3 competitors raised a price.*2 events are too few to expect the same again.*not necessarily caused/);

  // A check asked for by hand finds today's news. News of a newcomer has the scout look for new competitors at once.
  const tick = (await ask<{ tick: { jobs: Array<{ job: string; detail: string }> } }>("POST", "/tick", { jobs: ["signals"] })).body.tick;
  assert.deepEqual(tick.jobs.map((job) => job.job), ["signals", "discover"]);
  assert.match(tick.jobs[0]!.detail, /Watching 4 things that could move this market\. 2 new signals: Carriers announce another business SMS fee rise/);
  assert.match(tick.jobs[1]!.detail, /RotaPilot/);
  const after = (await ask<PrecedentReport>("GET", `/precedents?topic=${costs.topic_id}`)).body;
  assert.equal(after.events.length, 3);
  assert.equal(after.events[0]!.complete, false, "the new event's window has only begun");
  assert.equal(after.expectation.based_on, 2, "an event still inside its window is not counted");
  assert.match((await ask<{ tick: { jobs: Array<{ detail: string }> } }>("POST", "/tick", { jobs: ["signals"] })).body.tick.jobs[0]!.detail, /Nothing new\./);
  // An area with nothing found says so.
  const rules = (await ask<PrecedentReport>("GET", "/precedents?area=rules")).body;
  assert.deepEqual([rules.events.length, rules.expectation.direction, rules.expectation.confidence], [0, "unknown", "none"]);

  // The founder edits the list.
  const added = await ask<OperateSnapshot>("POST", "/topics", { action: "add", query: "Minimum wage changes for restaurant staff in Finland", area: "rules", why: "Dearer staff makes owners watch every shift." });
  assert.equal(added.status, 200);
  const mine = added.body.topics.at(-1)!;
  assert.deepEqual([mine.added_by, mine.area, mine.status, mine.signals], ["founder", "rules", "active", 0]);
  assert.equal((await ask<{ error: { code: string } }>("POST", "/topics", { action: "add", query: "Minimum wage changes for restaurant staff in Finland" })).body.error.code, "invalid_topic");
  assert.equal((await ask<{ error: { code: string } }>("POST", "/topics", { action: "add", query: "wages" })).body.error.code, "invalid_topic");
  assert.equal((await ask("POST", "/topics", { action: "pause", topic_id: "nope" })).status, 404);
  assert.equal((await ask("POST", "/topics", { action: "explode" })).status, 422);
  const paused = (await ask<OperateSnapshot>("POST", "/topics", { action: "pause", topic_id: costs.topic_id })).body;
  assert.equal(paused.topics[0]!.status, "paused");
  const searches = () => fresh.watch.calls.filter((entry) => entry === `search ${costs.query}`).length;
  const searched = searches();
  await fresh.service.tick(company, ["signals"]);
  assert.equal(searches(), searched, "a paused topic is not searched");
  const removed = (await ask<OperateSnapshot>("POST", "/topics", { action: "remove", topic_id: costs.topic_id })).body;
  assert.ok(!removed.topics.some((topic) => topic.topic_id === costs.topic_id));
  // What was found under a removed topic stays in the log.
  const all = (await ask<SignalsReport>("GET", "/signals?area=costs")).body;
  assert.equal(all.signals.length, 4);
  assert.ok(all.signals.every((signal) => signal.area === "costs"));
  // `suggest` asks for the list again: here it puts back the one that was removed.
  const again = (await ask<OperateSnapshot>("POST", "/topics", { action: "suggest" })).body;
  assert.ok(again.topics.some((topic) => topic.topic_id === costs.topic_id));
  assert.equal((await ask("GET", "/precedents?area=weather")).status, 422);
  assert.equal((await ask("GET", "/precedents?topic=nope")).status, 404);
});

test("the market watch keeps only dated, rated news, and uses a Keenable monitor per topic when they are on", async () => {
  const base = await createDemo({ history: false });
  const { company } = await base.service.onboard(demoResult(new URL("../examples", import.meta.url).pathname));
  const store = base.service.store;
  const now = new Date("2026-12-01T12:00:00Z");
  const searched: Array<{ query: string; publishedAfter?: string }> = [];
  const made: string[] = [];
  const page = (slug: string, publishedAt?: string) => ({ title: `News ${slug}`, url: `https://news.example/${slug}`, snippet: `About ${slug}.`, ...(publishedAt ? { publishedAt } : {}) });
  let results = [page("big", "2026-11-20T08:00:00Z"), page("minor", "2026-11-21T08:00:00Z"), page("undated"), page("ancient", "2025-01-01T00:00:00Z"), page("tomorrow", "2026-12-05T00:00:00Z")];
  const watch = {
    search: async (query: string, options: { publishedAfter?: string } = {}) => {
      searched.push({ query, ...options });
      return { ok: true as const, value: results };
    },
    monitors: {
      ensureSearch: async (query: string) => {
        made.push(query);
        return { ok: true as const, value: { id: `mon_${made.length}` } };
      },
      results: async (_id: string, minImportance?: number) => ({ ok: true as const, value: [{ id: "r1", url: "https://news.example/from-monitor", title: "Seen by the monitor", summary: "It happened.", importance: minImportance ?? 0, published_at: "2026-12-01T09:00:00Z" }] }),
    },
  } as unknown as WatchLike;
  const write = async () => [{ query: "Glass producers in Europe going bankrupt or closing plants", area: "supply", why: "They make what we sell." }];
  const rate = async ({ items }: { items: Array<{ ref: number; url: string }> }) => items.map((item) => ({ ref: item.ref, importance: item.url.endsWith("/big") ? 5 : 3, summary: "A plant closed." }));
  const signals = () => store.of(company.company_id, "market_signal").map((record) => [record.data.title, record.at, record.data.importance, record.source.type]);

  // First check: the list is written (with new entrants always on it), and each topic is searched three months back.
  const first = await watchMarket({ company, store, watch, now, write, rate });
  assert.deepEqual(company.topics!.map((topic) => [topic.area, topic.added_by]), [["supply", "scout"], ["competitors", "scout"]]);
  assert.equal(first.listed, 2);
  assert.deepEqual(searched.map((entry) => entry.publishedAfter), ["2026-09-02", "2026-09-02"]);
  // Kept: the one page with a date inside the window that was rated to matter. Each is stored once per topic.
  assert.deepEqual(signals(), [["News big", "2026-11-20T08:00:00.000Z", 5, "demo"], ["News big", "2026-11-20T08:00:00.000Z", 5, "demo"]]);
  assert.equal(made.length, 0, "monitors are off");

  // The scheduler's next check an hour later searches nothing; one asked for by hand does.
  const later = new Date(now.getTime() + 3_600_000);
  await watchMarket({ company, store, watch, now: later, write, rate });
  assert.equal(searched.length, 2);
  results = [page("big", "2026-11-20T08:00:00Z"), page("fresh-undated")];
  const forced = await watchMarket({ company, store, watch, now: later, write, rate: null, force: true });
  assert.equal(searched.length, 4);
  // Nothing is stored twice. With no model to rate, an undated page found since the last check is kept, unrated, dated when found.
  assert.equal(forced.found.length, 2);
  assert.deepEqual(signals().slice(-1), [["News fresh-undated", later.toISOString(), null, "demo"]]);

  // Monitors on: one Keenable search monitor per topic, asked only for what matters, and no search while it watches.
  company.settings.keenable_monitors = true;
  const watched = await watchMarket({ company, store, watch, now: new Date(later.getTime() + 86_400_000 * 2), write, rate });
  assert.deepEqual(made, company.topics!.map((topic) => topic.query));
  assert.equal(watched.monitored, 2);
  assert.equal(searched.length, 4);
  // The monitor's find is dated when it was published, so it sorts into the log there. One per topic.
  assert.deepEqual(signals().filter((signal) => signal[0] === "Seen by the monitor"), [["Seen by the monitor", "2026-12-01T09:00:00Z", 4, "demo"], ["Seen by the monitor", "2026-12-01T09:00:00Z", 4, "demo"]]);
  assert.match(watched.detail, /Watching 2 things that could move this market, 2 with a Keenable monitor\. 2 new signals/);
});
