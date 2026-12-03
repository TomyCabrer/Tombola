import { randomBytes } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import type { BlockBPayload, DesignBrief, LandingContent, GenerateLandingResponse, OperateHandoff } from "@/app/types";
import { writeBrief } from "@/app/lib/brief";
import { buildCatalog, createSandbox, hashKey } from "@/app/lib/creem";
import { appOrigin } from "@/app/lib/founder";
import { generateJson } from "@/app/lib/llm";
import { generateSite } from "@/app/lib/site";
import { resolveSiteBuilder } from "@/app/lib/site-builder";
import { newLandingId, recentBriefs, saveLanding, saveSecrets } from "@/app/lib/landing-store";
import { startBuild } from "@/app/lib/lovable-build";
import { buildLovablePrompt, lovableHandoff } from "@/app/lib/lovable";
import { checkPricing, grossFor } from "@/app/lib/pricing";

export const runtime = "nodejs";

const OLLAMA_BASE_URL = process.env.OLLAMA_BASE_URL ?? "http://localhost:11434";
const OLLAMA_MODEL = process.env.OLLAMA_MODEL ?? "qwen2.5:7b";

type CopyMode = "claude" | "ollama" | "fallback";

// ── LLM step: generate landing page copy as structured output ─────────

function buildPrompt(payload: BlockBPayload): string {
  const { profile, report, decision } = payload;
  const { metrics } = decision;
  const currency = metrics.currency ?? "USD";

  const competitorLines =
    report?.competitors
      .filter((c) => c.pricing.tiers.some((t) => t.price !== null))
      .map((c) => {
        const tiers = c.pricing.tiers
          .filter((t) => t.price !== null)
          .map((t) => `${t.name ?? "Plan"}: ${t.currency ?? currency} ${t.price}/${t.billing_period}`)
          .join(", ");
        return `  • ${c.name} (${c.positioning}): ${tiers}`;
      })
      .join("\n") ??
    decision.justifications.find((j) => j.dimension === "competition")?.text ??
    "No competitor pricing data available.";

  const marketSizeLines =
    report?.market_size
      .map((m) => `  • ${m.metric} ${m.year}: ${m.currency} ${m.value.toLocaleString()} (${m.scope})`)
      .join("\n") ?? `  • ${profile.founder_expectations.market_size}`;

  const pricingContext = [
    metrics.unit_cost !== null
      ? `Unit cost: ${currency} ${metrics.unit_cost} per ${profile.unit_costs[0]?.unit ?? "customer/month"}`
      : null,
    metrics.price_floor !== null
      ? `Price floor (70% gross margin): ${currency} ${metrics.price_floor.toFixed(2)}`
      : null,
    metrics.market_prices !== null
      ? `Market prices — min: ${currency} ${metrics.market_prices.min}, median: ${currency} ${metrics.market_prices.median}, max: ${currency} ${metrics.market_prices.max}`
      : null,
    `Paid competitors in market: ${metrics.paid_competitors}`,
  ]
    .filter(Boolean)
    .join("\n");

  return `You are a startup copywriter. Write landing page copy for a new product based on market research.

PRODUCT:
- Name: ${profile.name}
- What it does: ${profile.one_liner}
- Problem it solves: ${profile.problem}
- Who it's for: ${profile.target_customer.segment} customers in ${profile.target_customer.geography.join(", ")}
- What they use today: ${profile.current_alternative}
- Business model: ${profile.business_model_guess}

COMPETITORS AND THEIR PRICING:
${competitorLines}

MARKET SIZE:
${marketSizeLines}

PRICING CONTEXT:
${pricingContext}

RULES:
- Tagline: punchy, max 10 words, about the outcome, no "AI-powered" buzzwords
- Written for a busy, skeptical founder — not corporate buyers
- 4 feature cards, each addressing a real pain from the product description
- 1 or 2 pricing tiers in ${currency}, exactly one with is_featured true. Buyers can buy several units at checkout, so never sell a multiple of another tier. For a subscription, make the second tier the same plan billed yearly, cheaper than 12 months but above the yearly floor below; say plainly it is the same plan and promise nothing extra
- ${metrics.founder_price !== null ? `The founder plans to charge ${currency} ${metrics.founder_price}: use it as the entry price` : "Set the entry price below the market median"}
- ${metrics.price_floor !== null ? `No monthly price below ${currency} ${Math.ceil(grossFor(metrics.price_floor))}, which is the floor after VAT and payment fees; yearly prices at least 12 times that` : "Keep prices within the market range"}
- Never invent customer counts, testimonials, compliance claims, support hours, free plans or free trials
- Feature cards and tier features may only describe what PRODUCT states or directly implies. A short list is better than invented capabilities
- If the tiers cannot be told apart from PRODUCT alone, differentiate by who they suit, and repeat the core features
- Keep all copy short and confident`;
}

// Claude structured output requires additionalProperties: false on every object
const LANDING_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    product_name: { type: "string" },
    currency: { type: "string" },
    tagline: { type: "string" },
    hero_subtitle: { type: "string" },
    primary_cta: { type: "string" },
    features: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          emoji: { type: "string" },
          title: { type: "string" },
          description: { type: "string" },
        },
        required: ["emoji", "title", "description"],
      },
    },
    pricing_headline: { type: "string" },
    tiers: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          name: { type: "string" },
          price: { type: "number" },
          billing_period: { type: "string", enum: ["monthly", "yearly", "one_time"] },
          description: { type: "string" },
          features: { type: "array", items: { type: "string" } },
          is_featured: { type: "boolean" },
          cta_text: { type: "string" },
        },
        required: ["name", "price", "billing_period", "description", "features", "is_featured", "cta_text"],
      },
    },
    footer_line: { type: "string" },
  },
  required: [
    "product_name", "currency", "tagline", "hero_subtitle", "primary_cta",
    "features", "pricing_headline", "tiers", "footer_line",
  ],
};

function hasAnthropicKey(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY?.startsWith("sk-ant-"));
}

async function generateOllamaCopy(payload: BlockBPayload): Promise<LandingContent> {
  const res = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: OLLAMA_MODEL,
      messages: [{ role: "user", content: buildPrompt(payload) }],
      format: LANDING_SCHEMA,
      stream: false,
    }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) throw new Error(`Ollama error: ${await res.text()}`);
  const data = await res.json();
  const text: string = data.message?.content ?? data.response ?? "";
  return JSON.parse(text) as LandingContent;
}

function fallbackCopy(payload: BlockBPayload): LandingContent {
  const { profile, decision } = payload;
  const metrics = decision.metrics;
  const currency = metrics.currency ?? "USD";
  const floor = metrics.price_floor;
  const monthlyFloor = floor === null ? 10 : Math.ceil(grossFor(floor) + 1);
  const yearlyFloor = floor === null ? 100 : Math.ceil(grossFor(floor * 12) + 1);
  const founder = metrics.founder_price;
  const monthly = Math.max(monthlyFloor, founder ?? 19);
  const yearly = Math.max(yearlyFloor, monthly * 10);
  const outcomes = [
    `Turns ${profile.current_alternative.toLowerCase()} into a clear approval flow`,
    `Built for ${profile.target_customer.segment} customers`,
    "Owner keeps control while staff coordinate changes",
    "Simple monthly pricing per location",
  ];
  return {
    product_name: profile.name,
    currency,
    tagline: "Shift swaps without the group-chat chaos",
    hero_subtitle: `${profile.one_liner} Built for teams moving away from ${profile.current_alternative}.`,
    primary_cta: "Start now",
    features: [
      { emoji: "🔁", title: "Staff-initiated swaps", description: "Employees arrange coverage themselves instead of escalating every change." },
      { emoji: "✅", title: "Owner approval", description: "The owner approves the final swap without rebuilding the rota manually." },
      { emoji: "📍", title: "Per-location pricing", description: "Flat pricing is designed for small independent operators." },
      { emoji: "🧾", title: "Clear schedule record", description: "A single record replaces scattered spreadsheet and chat updates." },
    ],
    pricing_headline: "Simple pricing for small teams",
    tiers: [
      {
        name: "Monthly",
        price: monthly,
        billing_period: "monthly",
        description: "The core plan for one location, billed monthly.",
        features: outcomes,
        is_featured: false,
        cta_text: "Choose monthly",
      },
      {
        name: "Yearly",
        price: yearly,
        billing_period: "yearly",
        description: "The same plan for one location, billed yearly at a lower effective monthly cost.",
        features: outcomes,
        is_featured: true,
        cta_text: "Choose yearly",
      },
    ],
    footer_line: "Draft copy generated deterministically because no copy model was available.",
  };
}

/** Claude proposes prices; code accepts or refuses them, with one chance to correct. */
async function claudeCopy(payload: BlockBPayload): Promise<LandingContent> {
  const prompt = buildPrompt(payload);
  let content = await generateJson<LandingContent>(prompt, LANDING_SCHEMA);
  let problems = checkPricing(content, payload.decision.metrics);
  if (problems.length) {
    content = await generateJson<LandingContent>(
      `${prompt}\n\nYour last pricing was refused. Fix:\n- ${problems.join("\n- ")}`,
      LANDING_SCHEMA,
    );
    problems = checkPricing(content, payload.decision.metrics);
  }
  if (problems.length) throw new Error(`Pricing refused: ${problems.join("; ")}`);
  return content;
}

function validateCopy(content: LandingContent, payload: BlockBPayload): LandingContent {
  const problems = checkPricing(content, payload.decision.metrics);
  if (problems.length) throw new Error(`Pricing refused: ${problems.join("; ")}`);
  return content;
}

async function writeCopy(payload: BlockBPayload): Promise<{ content: LandingContent; mode: CopyMode }> {
  const strictMode = process.env.TOMBOLA_BLOCKC_COPY_MODE;
  if (strictMode === "claude" && !hasAnthropicKey()) {
    throw new Error("TOMBOLA_BLOCKC_COPY_MODE=claude but ANTHROPIC_API_KEY is missing or invalid");
  }

  if (hasAnthropicKey()) {
    try {
      return { content: await claudeCopy(payload), mode: "claude" };
    } catch (error) {
      if (strictMode === "claude") throw error;
      console.error("Claude landing copy failed; trying local fallback:", error);
    }
  }

  try {
    return { content: validateCopy(await generateOllamaCopy(payload), payload), mode: "ollama" };
  } catch (error) {
    if (strictMode === "ollama") throw error;
    console.error("Ollama landing copy unavailable; using deterministic fallback:", error);
    return { content: validateCopy(fallbackCopy(payload), payload), mode: "fallback" };
  }
}



function operateBaseUrl(): string {
  return (process.env.OPERATE_URL ?? "http://127.0.0.1:8788").replace(/\/$/, "");
}

/**
 * Server-side handoff into the post-launch Operate backend. The Creem key and
 * webhook secret cross only between trusted local server processes; they are
 * never sent to the visitor's browser or stored in the public landing record.
 */
async function onboardOperate(
  req: NextRequest,
  payload: BlockBPayload,
  input: {
    landingId: string;
    tiers: Awaited<ReturnType<typeof buildCatalog>>["tiers"];
    apiKey: string;
    storeId: string;
    webhookSecret: string | null;
  },
): Promise<OperateHandoff | undefined> {
  if (process.env.TOMBOLA_OPERATE_HANDOFF === "off" || !payload.report) return undefined;
  try {
    const response = await fetch(`${operateBaseUrl()}/companies`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(process.env.OPERATE_SERVER_TOKEN ? { authorization: `Bearer ${process.env.OPERATE_SERVER_TOKEN}` } : {}),
      },
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({
        profile: payload.profile,
        report: payload.report,
        decision: payload.decision,
        ...(payload.trace !== undefined ? { trace: payload.trace } : {}),
        landing: { id: input.landingId, url: `${appOrigin(req)}/l/${input.landingId}` },
        creem: {
          store_id: input.storeId,
          api_key: input.apiKey,
          ...(input.webhookSecret ? { webhook_secret: input.webhookSecret } : {}),
          tiers: input.tiers,
        },
      }),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok) throw new Error(body?.error?.message ?? `Operate answered HTTP ${response.status}`);
    return {
      status: "onboarded",
      company_id: body.company_id,
      ...(body.snapshot?.mode === "demo" || body.snapshot?.mode === "live" ? { mode: body.snapshot.mode } : {}),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("Operate onboarding failed:", message);
    return { status: "failed", error: message };
  }
}

// ── Route handler ─────────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  try {
    const payload: BlockBPayload = await req.json();

    if (!payload.profile || !payload.decision) {
      return NextResponse.json(
        { error: "Request must include profile and decision from Block B" },
        { status: 400 }
      );
    }
    if (payload.decision.decision !== "build") {
      return NextResponse.json({ error: "Only a build decision can be built" }, { status: 400 });
    }
    const existing = payload.mode === "existing";
    // Lovable is the default builder. SITE_BUILDER is the explicit new control;
    // TOMBOLA_BLOCKC_SITE_MODE remains as the integration's legacy strict/template control.
    const siteSetting = process.env.TOMBOLA_BLOCKC_SITE_MODE;
    const builder = resolveSiteBuilder(process.env.SITE_BUILDER, siteSetting);
    const claudeSite = !existing && builder === "claude";
    const lovableSite = !existing && builder === "lovable";

    // Step 1: the LLM writes the landing page copy
    // The brief only improves the site, so losing it must not fail the run.
    const [{ content, mode: copyMode }, brief] = await Promise.all([
      writeCopy(payload),
      existing || !hasAnthropicKey()
        ? Promise.resolve(null)
        : recentBriefs().then((recent) => writeBrief(payload, recent)).catch((err): DesignBrief | null => {
            console.error("Design brief failed:", err);
            return null;
          }),
    ]);

    // Step 2: Creem store, catalog and webhook. Keys stay on the server.
    const id = newLandingId();
    const sandbox = await createSandbox();
    const { tiers, features, webhook } = await buildCatalog(sandbox.apiKey, id, content);
    const founderKey = randomBytes(24).toString("base64url");
    await saveSecrets(id, {
      apiKey: sandbox.apiKey,
      claimToken: sandbox.claimToken,
      expiresAt: sandbox.expiresAt,
      founderKeyHash: hashKey(founderKey),
      webhook: webhook && { id: webhook.id, secret: webhook.secret },
      features,
    });
    const founderUrl = `${appOrigin(req)}/founder/${id}/open?key=${founderKey}`;
    const store = { store_id: sandbox.storeId, tiers };
    const creem = { ...store, claim_url: founderUrl };

    const lovable = lovableHandoff(buildLovablePrompt(payload, content, creem, brief), brief);

    // Step 3: build the site. Claude HTML is a deliberate choice; Lovable is the default.
    // The copy and Creem store are kept if a Claude page cannot be generated.
    let html: string | undefined;
    let siteError: string | undefined;
    if (claudeSite && !hasAnthropicKey()) {
      if (siteSetting === "claude") {
        throw new Error("TOMBOLA_BLOCKC_SITE_MODE=claude but ANTHROPIC_API_KEY is missing or invalid");
      }
      siteError = "ANTHROPIC_API_KEY is missing or invalid; Claude site generation was skipped";
    } else {
      try {
        if (claudeSite) html = await generateSite(payload, content, id, brief);
      } catch (err) {
        if (siteSetting === "claude") throw err;
        siteError = err instanceof Error ? err.message : String(err);
        console.error("Site generation failed:", err);
      }
    }

    const operate = await onboardOperate(req, payload, {
      landingId: id,
      tiers,
      apiKey: sandbox.apiKey,
      storeId: sandbox.storeId,
      webhookSecret: webhook?.secret ?? null,
    });
    await saveLanding({ id, content, creem: store, mode: existing ? "existing" : "new", lovable, html, siteError, ...(operate ? { operate } : {}) });
    // Lovable builds in the background; the founder page follows it. Template mode
    // remains deliberate for credential-free/smoke runs and never starts a credit-spending build.
    if (lovableSite) await startBuild(id);

    const response: GenerateLandingResponse = {
      id,
      founder_url: founderUrl,
      content,
      creem,
      lovable,
      siteError,
      copy_mode: copyMode,
      site_mode: html ? "claude" : lovableSite ? "lovable" : "template",
      ...(operate ? { operate } : {}),
    };
    return NextResponse.json(response);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
