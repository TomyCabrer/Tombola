import { readFileSync } from "node:fs";
import { operateClient, OperateRequestError } from "./client";

/**
 * Hands a company to a running Operate server.
 *
 *   npm run operate:onboard -- <block-b-result.json> [--landing <block-c-response.json>] [--url http://127.0.0.1:8788]
 *
 * The first file is what block B returned (`profile`, `report`, `decision`, and `trace` for the watched plans).
 * `--landing` is what block C's /api/generate-landing answered: its `creem` (store and products) and the page's
 * id and URL are passed on. Without a Creem key for that store Operate makes a test store of its own.
 */

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
const file = args.find((arg, i) => !arg.startsWith("--") && !args[i - 1]?.startsWith("--"));
if (!file) {
  console.error("Usage: npm run operate:onboard -- <block-b-result.json> [--landing <block-c-response.json>] [--url http://127.0.0.1:8788]");
  process.exit(2);
}

try {
  process.loadEnvFile(".env");
} catch {
  // No .env file.
}

const result = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
const landingFile = flag("--landing");
if (landingFile) {
  const landing = JSON.parse(readFileSync(landingFile, "utf8")) as { id?: string; page_id?: string; url?: string; public_url?: string; creem?: unknown };
  result.landing = { id: landing.id ?? landing.page_id ?? null, url: landing.url ?? landing.public_url ?? null };
  if (landing.creem) result.creem = landing.creem;
}

const url = flag("--url") ?? `http://127.0.0.1:${process.env.OPERATE_PORT ?? 8788}`;
const operate = operateClient(url, process.env.OPERATE_SERVER_TOKEN ? { token: process.env.OPERATE_SERVER_TOKEN } : {});
try {
  const { company_id, created, snapshot } = await operate.onboard(result);
  console.log(`${created ? "Took on" : "Already had"} ${snapshot.name} as ${company_id} (${snapshot.mode}, Creem ${snapshot.creem.env}${snapshot.creem.own_sandbox ? ", own test store" : ""}).`);
  for (const product of snapshot.products) console.log(`  ${product.tier_name}: ${product.price} ${product.currency}  ${product.buy_url ?? ""}`);
  console.log(`  ${snapshot.competitors.length} competitors, ${snapshot.competitors.filter((competitor) => competitor.pricing_url && competitor.watched_tier).length} with a pricing page to watch.`);
  if (snapshot.creem.claim_url) console.log(`  Claim the test store: ${snapshot.creem.claim_url}`);
  console.log(`  ${url}/companies/${company_id}`);
} catch (error) {
  console.error(error instanceof OperateRequestError ? `${error.code}: ${error.message}` : error instanceof Error ? `Could not reach ${url}: ${error.message}` : error);
  process.exit(1);
}
