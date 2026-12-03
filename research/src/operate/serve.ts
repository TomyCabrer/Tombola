import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createAnthropic } from "../llm";
import { CreemClient, createSandbox } from "./creem";
import { createDemo } from "./demo";
import { KeenableWatch } from "./keenable";
import { DEFAULT_OPERATE_ORIGINS, createOperateHandler, listen } from "./server";
import { OperateService, type PlanOffer } from "./service";
import { OperateStore } from "./store";

/**
 * Starts the Operate server.
 *
 *   npm run operate
 *
 * Settings, all optional, from `research/.env` or the environment:
 *   OPERATE_MODE             auto (default) | live | demo. auto is live when KEENABLE_API_KEY is set.
 *                            A demo company with two months of history is always served as well, unless OPERATE_DEMO=off.
 *   OPERATE_PORT             8788
 *   OPERATE_HOST             127.0.0.1 (this machine only)
 *   OPERATE_DATA_DIR         where live companies are kept; default out/operate
 *   OPERATE_ALLOWED_ORIGINS  browser origins allowed to call, comma-separated; default http://localhost:3000
 *   OPERATE_SERVER_TOKEN     when set, calls must send it as a bearer token
 *   OPERATE_TICK_SECONDS     how often due checks are started for live companies; default 60
 *   OPERATE_TM_MAX_FETCHES   past copies one Time Machine backfill may read; default 40
 *   OPERATE_MODEL            the model that reads plans out of past copies; default RESEARCH_MODEL's
 *   OPERATE_ALLOW_LIVE_CREEM 1 to let Operate change prices in a live Creem store (test stores need nothing)
 *   CREEM_API_KEY            the Creem key of the store to run, when onboarding does not bring one
 *   CREEM_WEBHOOK_SECRET     the signing secret of the webhook registered in Creem for /webhooks/creem/<company_id>
 *   OPERATE_KEENABLE_MONITORS on: new companies start with Keenable Monitors watching their competitors
 *   OPERATE_PLAN             on: sell the plan for the agent team. With no OPERATE_PLAN_CREEM_KEY, in a Creem test store made for it.
 *   OPERATE_PLAN_CREEM_KEY   the platform's own Creem key, where the plan is sold
 *   OPERATE_PLAN_PRICE, OPERATE_PLAN_CURRENCY   29, EUR (per month)
 *   OPERATE_PLAN_PRODUCT_ID  the plan's product, when it already exists
 *   OPERATE_PLAN_SUCCESS_URL where Creem sends the founder after paying
 *   OPERATE_REQUIRE_PLAN     1: checks, the operator and the backfill only run for companies with an active plan
 *   KEENABLE_API_KEY, ANTHROPIC_API_KEY  as for block B
 */

try {
  process.loadEnvFile(".env");
} catch {
  // No .env file: settings come from the environment.
}

const env = process.env;
const port = Number(env.OPERATE_PORT ?? 8788);
const host = env.OPERATE_HOST ?? "127.0.0.1";
const origins = env.OPERATE_ALLOWED_ORIGINS?.split(",").map((origin) => origin.trim()).filter(Boolean);
const wanted = env.OPERATE_MODE === "live" || env.OPERATE_MODE === "demo" ? env.OPERATE_MODE : env.KEENABLE_API_KEY ? "live" : "demo";

/** The plan's store: the platform's Creem key, or a Creem test store made once and kept next to the companies. */
async function planOffer(dataDir: string): Promise<PlanOffer | null> {
  if (env.OPERATE_PLAN !== "on" && !env.OPERATE_PLAN_CREEM_KEY && env.OPERATE_REQUIRE_PLAN !== "1") return null;
  const file = join(dataDir, "_plan.json");
  let saved: { api_key?: string; product_id?: string; product_of?: string; claim_url?: string | null } = {};
  try {
    saved = JSON.parse(readFileSync(file, "utf8")) as typeof saved;
  } catch {
    // Nothing saved yet.
  }
  const save = () => {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, JSON.stringify(saved, null, 2), { mode: 0o600 });
    chmodSync(file, 0o600);
  };
  let key = env.OPERATE_PLAN_CREEM_KEY ?? saved.api_key;
  if (!key) {
    const sandbox = await createSandbox();
    key = sandbox.apiKey;
    saved = { api_key: key, claim_url: sandbox.claimUrl };
    save();
  }
  // A product belongs to the store it was made in: one saved under another key is not used.
  const tail = key.slice(-8);
  return {
    creem: new CreemClient({ apiKey: key, allowLive: env.OPERATE_ALLOW_LIVE_CREEM === "1" }),
    price: Number(env.OPERATE_PLAN_PRICE) > 0 ? Number(env.OPERATE_PLAN_PRICE) : 29,
    currency: env.OPERATE_PLAN_CURRENCY === "USD" ? "USD" : "EUR",
    productId: env.OPERATE_PLAN_PRODUCT_ID ?? (saved.product_of === tail ? (saved.product_id ?? null) : null),
    onProduct: (productId) => {
      saved = { ...saved, product_id: productId, product_of: tail };
      save();
    },
    required: env.OPERATE_REQUIRE_PLAN === "1",
    ...(env.OPERATE_PLAN_SUCCESS_URL ? { successUrl: env.OPERATE_PLAN_SUCCESS_URL } : {}),
  };
}

const services: OperateService[] = [];
let planNote = "";
if (wanted === "live") {
  const dataDir = env.OPERATE_DATA_DIR ?? "out/operate";
  let plan: PlanOffer | null = null;
  try {
    plan = await planOffer(dataDir);
    if (plan) planNote = `plan: ${plan.price} ${plan.currency} a month in Creem (${plan.creem.env})${plan.required ? ", required" : ""}`;
  } catch (error) {
    planNote = `plan: off, its Creem store could not be set up (${error instanceof Error ? error.message : String(error)})`;
  }
  const live = new OperateService({
    store: new OperateStore(dataDir),
    mode: "live",
    plan,
    watch: new KeenableWatch({ env }),
    creemFor: (_company, secrets) => (secrets.creem_api_key ? new CreemClient({ apiKey: secrets.creem_api_key, allowLive: env.OPERATE_ALLOW_LIVE_CREEM === "1" }) : null),
    createSandbox: () => createSandbox(),
    anthropic: env.ANTHROPIC_API_KEY ? createAnthropic() : null,
    env,
  });
  live.start(Number(env.OPERATE_TICK_SECONDS) > 0 ? Number(env.OPERATE_TICK_SECONDS) : 60);
  services.push(live);
}
let demoCompany: string | null = null;
if (wanted === "demo" || env.OPERATE_DEMO !== "off") {
  try {
    const demo = await createDemo({ anthropic: env.ANTHROPIC_API_KEY ? createAnthropic() : null });
    demoCompany = demo.companyId;
    services.push(demo.service);
  } catch (error) {
    console.error(`  demo company not made: ${error instanceof Error ? error.message : String(error)}`);
  }
}

const handler = createOperateHandler({
  services,
  allowedOrigins: origins && origins.length > 0 ? origins : DEFAULT_OPERATE_ORIGINS,
  ...(env.OPERATE_SERVER_TOKEN ? { token: env.OPERATE_SERVER_TOKEN } : {}),
});

listen(handler, { port, host }).on("listening", () => {
  console.error(`Operate is listening on http://${host}:${port} (${wanted})`);
  console.error(`  GET /companies   POST /companies   GET /companies/:id   POST /companies/:id/tick   POST /search`);
  if (demoCompany) console.error(`  demo company: http://${host}:${port}/companies/${demoCompany}`);
  if (wanted === "live") {
    console.error(`  live companies: ${services[0]!.store.listCompanies().length} | Keenable key: ${env.KEENABLE_API_KEY ? "set" : "MISSING"} | Anthropic key: ${env.ANTHROPIC_API_KEY ? "set" : "missing (no operator, no Time Machine backfill, no competitor discovery)"}`);
    if (planNote) console.error(`  ${planNote}`);
  }
});
