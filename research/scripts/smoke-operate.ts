import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAnthropic } from "../src/llm";
import { CreemClient, createSandbox } from "../src/operate/creem";
import { demoResult } from "../src/operate/demo";
import { KeenableWatch } from "../src/operate/keenable";
import { OperateService } from "../src/operate/service";
import { OperateStore } from "../src/operate/store";

/**
 * The Operate step against the real services, once, on a throwaway company.
 *
 *   npm run smoke:operate
 *
 * It makes a keyless Creem test store, reads the example's competitor pricing pages live with Keenable,
 * changes the product's price in Creem and puts it back, reads a few past copies from Keenable Time Machine,
 * and runs one search. Cost: about 10 Keenable requests, up to 6 Time Machine reads, and as many short LLM
 * calls when ANTHROPIC_API_KEY is set. Nothing is kept: the company lives in a temporary folder.
 *
 * Needs KEENABLE_API_KEY. Prints what worked and what did not; exits 1 when a core step failed.
 */

try {
  process.loadEnvFile(".env");
} catch {
  // No .env file.
}
const env: NodeJS.ProcessEnv = { ...process.env, OPERATE_TM_MAX_FETCHES: process.env.OPERATE_TM_MAX_FETCHES ?? "6" };
if (!env.KEENABLE_API_KEY) {
  console.error("KEENABLE_API_KEY is not set (research/.env).");
  process.exit(2);
}

const dir = mkdtempSync(join(tmpdir(), "operate-smoke-"));
let failed = 0;
const step = async (name: string, core: boolean, run: () => Promise<string>) => {
  const started = Date.now();
  try {
    console.log(`ok    ${name}: ${await run()} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  } catch (error) {
    if (core) failed += 1;
    console.log(`${core ? "FAIL " : "skip "} ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
};

const service = new OperateService({
  store: new OperateStore(dir),
  mode: "live",
  watch: new KeenableWatch({ env }),
  creemFor: (_company, secrets) => (secrets.creem_api_key ? new CreemClient({ apiKey: secrets.creem_api_key }) : null),
  createSandbox: () => createSandbox(),
  anthropic: env.ANTHROPIC_API_KEY ? createAnthropic() : null,
  env,
});

let id = "";
try {
  await step("take the example company on, with a Creem test store of its own", true, async () => {
    const { company } = await service.onboard(demoResult());
    id = company.company_id;
    const product = company.creem.products[0]!;
    return `${id}; ${product.name} at ${product.price} ${product.currency}; ${company.competitors.filter((c) => c.pricing_url && c.watched_tier).length} pricing pages to watch`;
  });
  if (!id) throw new Error("no company");

  await step("read sales from Creem and competitor prices live with Keenable", true, async () => {
    const tick = await service.tick(id, ["sales", "watch"]);
    const bad = tick.jobs.filter((job) => job.status !== "ok");
    if (bad.length > 0) throw new Error(bad.map((job) => `${job.job}: ${job.detail}`).join("; "));
    const snapshot = service.snapshot(id);
    const read = snapshot.competitors.filter((competitor) => competitor.source?.type === "keenable_fetch");
    const lines = snapshot.competitors
      .filter((competitor) => competitor.pricing_url && competitor.watched_tier)
      .map((competitor) => `\n        ${competitor.name}: ${competitor.watched_tier} = ${competitor.watched_price ?? "not found"}${competitor.needs_review ? " (needs review)" : ""} [${competitor.source?.type}; ${competitor.tiers.filter((tier) => tier.verified).length}/${competitor.tiers.length} plans checked on the page]`);
    return `${tick.jobs.map((job) => job.detail).join(" ")} ${read.length} competitors now rest on a live read. Market: ${JSON.stringify(snapshot.market.prices)}${lines.join("")}`;
  });

  await step("change the price in Creem (dry run, then If-Match) and put it back", true, async () => {
    const before = service.snapshot(id).products[0]!;
    const raised = await service.setPrice(id, before.price + 1, "Smoke test.");
    if (raised.status !== "applied") throw new Error(raised.error ?? raised.status);
    const creem = new CreemClient({ apiKey: service.store.getSecrets(id).creem_api_key! });
    const live = (await creem.getProduct(before.product_id)).product.price;
    const reverted = await service.decide(id, raised.proposal_id, "revert");
    const versions = await creem.listPrices(before.product_id);
    const after = (await creem.getProduct(before.product_id)).product.price;
    if (live !== Math.round((before.price + 1) * 100) || after !== Math.round(before.price * 100)) throw new Error(`Creem shows ${live} then ${after}`);
    return `${before.price} -> ${before.price + 1} -> ${before.price}; Creem holds ${versions.length} price versions; proposal ended "${reverted.status}"; ${raised.applied?.subscriptions_on_older_prices ?? 0} subscribers stayed on the old price`;
  });

  await step("fill in past prices from Keenable Time Machine", false, async () => {
    const report = await service.backfill(id, { months: 18, points: 2 });
    if (report.status !== "done") throw new Error(`${report.status}: ${report.message}`);
    return `${report.message} ${report.pages.map((page) => `${page.competitor_id} ${page.with_prices}/${page.read} of ${page.captures} copies`).join("; ")}`;
  });

  await step("search with Keenable, now and as the web stood a year ago", false, async () => {
    const now = await service.search({ query: "shift swap app for restaurants pricing", max_results: 3 });
    const then = await service.search({ query: "shift swap app for restaurants pricing", max_results: 3, as_of: new Date(Date.now() - 365 * 86_400_000).toISOString() }).catch((error: Error) => error.message);
    return `${now.results.length} results now (${now.results[0]?.url ?? "none"}); a year ago: ${typeof then === "string" ? then : `${then.results.length} results (${then.results[0]?.url ?? "none"})`}`;
  });

  await step("the pricing rules run on what was read", true, async () => {
    const outcome = await service.evaluate(id);
    return outcome.detail;
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(failed === 0 ? "\nOperate works against Creem and Keenable." : `\n${failed} core step(s) failed.`);
process.exit(failed === 0 ? 0 : 1);
