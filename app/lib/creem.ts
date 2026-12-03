import { createHash, createHmac, timingSafeEqual } from "crypto";
import type { CreemFeature, CreemTier, LandingContent } from "@/app/types";

// Test mode only: this app never handles live keys.
const BASE = "https://test-api.creem.io";

export interface Sandbox {
  apiKey: string;
  storeId: string;
  claimToken: string;
  expiresAt: string;
}

export async function creem<T>(apiKey: string | null, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(BASE + path, {
    method,
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "founder-copilot/1.0",
      ...(apiKey && { "x-api-key": apiKey }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  if (!res.ok) {
    throw new Error(`Creem ${method} ${path.split("?")[0]} failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  }
  return (await res.json()) as T;
}

export const createSandbox = () => creem<Sandbox>(null, "POST", "/v1/sandboxes");

export interface CheckoutInput {
  product_id: string;
  request_id: string;
  success_url: string;
  units?: number;
  discount_code?: string;
  metadata?: Record<string, string>;
}

export const createCheckout = (apiKey: string, input: CheckoutInput) =>
  creem<{ id: string; checkout_url: string }>(apiKey, "POST", "/v1/checkouts", input);

const FEED_EVENTS = [
  "checkout.completed", "subscription.active", "subscription.trialing", "subscription.paid",
  "subscription.update", "subscription.past_due", "subscription.scheduled_cancel",
  "subscription.canceled", "subscription.expired", "refund.created", "dispute.created",
];

type Product = { id: string };

async function createProduct(apiKey: string, id: string, content: LandingContent, i: number) {
  const tier = content.tiers[i];
  const recurring = tier.billing_period !== "one_time";
  const base = {
    name: `${content.product_name} — ${tier.name}`,
    description: tier.description,
    price: Math.round(tier.price * 100),
    currency: content.currency,
    billing_type: recurring ? "recurring" : "onetime",
    ...(recurring && { billing_period: tier.billing_period === "yearly" ? "every-year" : "every-month" }),
    external_id: `${id}-tier-${i}`, // needed to promote the catalog to live
    metadata: { landing_id: id, tier: String(i) },
    tax_mode: "inclusive",
    tax_category: "saas",
    abandoned_cart_recovery_enabled: true,
    // Creem allows net pricing for businesses on one-time products only.
    ...(recurring ? { cancel_reason_email_enabled: true } : { business_net_pricing: true }),
  };
  try {
    const product = await creem<Product>(apiKey, "POST", "/v1/products", {
      ...base,
      features: [{
        type: "licenseKey",
        external_id: `${id}-access-${i}`,
        description: "Access key",
        license_key: { activation_limit: 5, expiry: null },
      }],
    });
    return { product, keyed: true };
  } catch (err) {
    console.error("License key product failed, creating without it:", err);
    return { product: await creem<Product>(apiKey, "POST", "/v1/products", base), keyed: false };
  }
}

/** Products are required; extras are recorded only if Creem accepted them. */
export async function buildCatalog(apiKey: string, id: string, content: LandingContent) {
  const products = await Promise.all(content.tiers.map((_, i) => createProduct(apiKey, id, content, i)));
  const tiers: CreemTier[] = products.map(({ product }, i) => ({
    tier_name: content.tiers[i].name,
    product_id: product.id,
    // Opens a fresh checkout per visit, needs no key and works in Creem's pop-up.
    checkout_url: `https://creem.io/test/payment/${product.id}`,
    price: content.tiers[i].price,
    billing_period: content.tiers[i].billing_period,
  }));
  const plans = tiers.filter((t) => t.billing_period !== "one_time");

  const features: CreemFeature[] = [
    { name: "Merchant of record", detail: "Creem is the seller and works out tax at checkout" },
    { name: "Products", detail: `${tiers.length} with tax-inclusive prices, keyed for promoting to live` },
    { name: "Abandoned cart recovery", detail: "On for every product" },
  ];
  if (products.every((p) => p.keyed)) features.push({ name: "License keys", detail: "Each purchase issues an access key" });
  if (plans.length) features.push({ name: "Cancel reason emails", detail: "Asks customers who cancel why" });

  if (plans.length > 1) {
    try {
      await creem(apiKey, "POST", "/v1/product-groups", {
        name: `${content.product_name} plans`,
        external_id: `${id}-plans`,
        products: plans.map((t) => ({ id: t.product_id })),
        upgrades_enabled: true,
        upsells_enabled: true,
        upgrade_behavior: "proration-charge-immediately",
      });
      features.push({ name: "Product bundle", detail: "Self-service upgrades and checkout upsells" });
    } catch (err) {
      console.error("Creem product group failed:", err);
    }
  }

  let webhook: { id: string; secret: string } | null = null;
  try {
    webhook = await creem<{ id: string; secret: string }>(apiKey, "POST", "/v1/webhooks", {
      name: "Founder dashboard",
      delivery_mode: "cli", // polled, so it works without a public URL
      events: FEED_EVENTS,
    });
    features.push({ name: "Webhooks", detail: `${FEED_EVENTS.length} signed event types feed this dashboard` });
  } catch (err) {
    console.error("Creem webhook failed:", err);
  }
  return { tiers, features, webhook };
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Creem signs the redirect's parameters in the order they arrive. */
export function verifyRedirect(query: URLSearchParams, apiKey: string): boolean {
  const signature = query.get("signature");
  if (!signature) return false;
  const data = [...query]
    .filter(([k, v]) => k !== "signature" && v !== "" && v !== "null")
    .map(([k, v]) => `${k}=${v}`)
    .concat(`salt=${apiKey}`)
    .join("|");
  return safeEqual(signature, createHash("sha256").update(data).digest("hex"));
}

export function verifyWebhook(body: string, signature: string, secret: string): boolean {
  return safeEqual(signature, createHmac("sha256", secret).update(body).digest("hex"));
}

export const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");
export const keyMatches = (key: string, hash: string) => safeEqual(hashKey(key), hash);
