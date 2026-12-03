import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Creem over plain HTTP, the way block C calls it: `x-api-key`, snake_case
 * bodies, prices in cents. Only what the Operate step needs.
 *
 * Test keys (`creem_test_...`) go to the test API. A live key is refused for
 * anything that writes unless `allowLive` is set (README: guard sandbox against live).
 */

export const CREEM_TEST_URL = "https://test-api.creem.io";
export const CREEM_LIVE_URL = "https://api.creem.io";

export interface CreemProduct {
  id: string;
  name: string;
  description?: string | null;
  /** Cents. */
  price: number;
  currency: string;
  billing_type: "recurring" | "onetime" | (string & {});
  billing_period?: string | null;
  status?: string;
  /** A page where the product is bought at its current price. */
  product_url?: string | null;
}

export interface CreemWrite {
  result: string;
  dry_run: boolean;
  changes: Array<{ path: string; from: unknown; to: unknown }>;
  warnings: unknown[];
  price_version?: {
    previous_price_id?: string | null;
    new_price_id?: string | null;
    subscriptions_on_older_prices?: { total?: number };
  };
}

export interface CreemPrice {
  id: string;
  price: number;
  currency: string;
  created_at: string;
  current: boolean;
  subscriptions?: { total?: number };
}

export interface CreemTransaction {
  id: string;
  /** Cents, before tax. */
  amount: number;
  amount_paid?: number | null;
  tax_amount?: number | null;
  refunded_amount?: number | null;
  currency: string;
  /** payment: one-time. invoice: a subscription payment. */
  type?: string;
  status: string;
  /** Epoch milliseconds, or an ISO time. */
  created_at: number | string;
  customer?: unknown;
  subscription?: unknown;
  order?: unknown;
}

export interface CreemSubscription {
  id: string;
  status: string;
  customer?: unknown;
  product?: unknown;
  created_at?: number | string;
  canceled_at?: number | string | null;
}

export interface NewProduct {
  name: string;
  description: string;
  price: number;
  currency: string;
  billing_type: "recurring" | "onetime";
  billing_period?: string;
  external_id?: string;
}

/** The part of Creem the Operate step uses. Demo mode and the tests pass a stand-in. */
export interface CreemLike {
  readonly env: "demo" | "test" | "live";
  getProduct(id: string): Promise<{ product: CreemProduct; etag: string | null }>;
  createProduct(body: NewProduct): Promise<CreemProduct>;
  /** Changes the price, which makes a new price version: new buyers get it, running subscriptions keep theirs. */
  updatePrice(id: string, priceCents: number, options?: { etag?: string | null; dryRun?: boolean }): Promise<{ product: CreemProduct; write: CreemWrite | null }>;
  listPrices(id: string): Promise<CreemPrice[]>;
  /** A checkout link for one buyer. `requestId` and `metadata` come back on the checkout, so a payment can be tied to what it was for. */
  createCheckout(productId: string, options?: { successUrl?: string; requestId?: string; metadata?: Record<string, string> }): Promise<{ id: string; checkout_url: string }>;
  /** A checkout's state: "pending" until paid, then "completed" with the subscription it started. */
  getCheckout(id: string): Promise<{ status: string; subscription_id: string | null }>;
  getSubscription(id: string): Promise<{ status: string }>;
  searchTransactions(query: { productId: string; createdAfter?: Date }): Promise<CreemTransaction[]>;
  searchSubscriptions(query: { productId: string }): Promise<CreemSubscription[]>;
}

export class CreemError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "CreemError";
  }
}

/** The id of something Creem returns either as an id or as the object itself. */
export function idOf(value: unknown): string | null {
  if (typeof value === "string") return value || null;
  if (value && typeof value === "object" && typeof (value as { id?: unknown }).id === "string") return (value as { id: string }).id;
  return null;
}

export const isTestKey = (apiKey: string): boolean => apiKey.startsWith("creem_test_");

/**
 * Creem sends a weak ETag (`W/"abc"`) on reads and compares `If-Match` with the strong form (`"abc"`),
 * so the prefix is dropped before it is sent back.
 */
export const strongEtag = (etag: string): string => etag.replace(/^W\//, "");

export class CreemClient implements CreemLike {
  readonly env: "test" | "live";
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: { apiKey: string; allowLive?: boolean; fetch?: typeof fetch; baseUrl?: string }) {
    this.env = isTestKey(options.apiKey) ? "test" : "live";
    this.baseUrl = options.baseUrl ?? (this.env === "test" ? CREEM_TEST_URL : CREEM_LIVE_URL);
    this.fetchImpl = options.fetch ?? fetch;
  }

  private async call<T>(method: string, path: string, init: { body?: unknown; headers?: Record<string, string>; writes?: boolean } = {}): Promise<{ json: T; etag: string | null }> {
    if (init.writes && this.env === "live" && !this.options.allowLive) {
      throw new CreemError("This is a live Creem key. Set OPERATE_ALLOW_LIVE_CREEM=1 to let Operate change a live store.", 403, "live_writes_off");
    }
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers: { "content-type": "application/json", "x-api-key": this.options.apiKey, ...init.headers },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await response.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      // Not JSON: reported below with the status.
    }
    if (!response.ok) {
      const body = (json ?? {}) as { code?: string; message?: unknown; error?: string; details?: Record<string, unknown> };
      const message = Array.isArray(body.message) ? body.message.join(" ") : typeof body.message === "string" ? body.message : (body.error ?? text.slice(0, 200));
      throw new CreemError(`Creem ${method} ${path.split("?")[0]} failed (${response.status}): ${message}`, response.status, body.code ?? "creem_error", body.details);
    }
    return { json: json as T, etag: response.headers.get("etag") };
  }

  async getProduct(id: string) {
    const { json, etag } = await this.call<CreemProduct>("GET", `/v1/products/${encodeURIComponent(id)}`);
    return { product: json, etag };
  }

  async createProduct(body: NewProduct) {
    return (await this.call<CreemProduct>("POST", "/v1/products", { body, writes: true })).json;
  }

  async updatePrice(id: string, priceCents: number, options: { etag?: string | null; dryRun?: boolean } = {}) {
    const { json } = await this.call<CreemProduct & { write_result?: CreemWrite }>("PATCH", `/v1/products/${encodeURIComponent(id)}${options.dryRun ? "?dry_run=true" : ""}`, {
      body: { price: priceCents },
      writes: !options.dryRun,
      ...(options.etag && !options.dryRun ? { headers: { "if-match": strongEtag(options.etag) } } : {}),
    });
    const { write_result, ...product } = json;
    return { product, write: write_result ?? null };
  }

  async listPrices(id: string) {
    return (await this.call<{ items?: CreemPrice[] }>("GET", `/v1/products/${encodeURIComponent(id)}/prices`)).json.items ?? [];
  }

  async createCheckout(productId: string, options: { successUrl?: string; requestId?: string; metadata?: Record<string, string> } = {}) {
    const { json } = await this.call<{ id: string; checkout_url?: string }>("POST", "/v1/checkouts", {
      body: {
        product_id: productId,
        ...(options.successUrl ? { success_url: options.successUrl } : {}),
        ...(options.requestId ? { request_id: options.requestId } : {}),
        ...(options.metadata ? { metadata: options.metadata } : {}),
      },
      writes: true,
    });
    return { id: json.id, checkout_url: json.checkout_url ?? "" };
  }

  async getCheckout(id: string) {
    const { json } = await this.call<{ status?: string; subscription?: unknown }>("GET", `/v1/checkouts?checkout_id=${encodeURIComponent(id)}`);
    return { status: json.status ?? "pending", subscription_id: idOf(json.subscription) };
  }

  async getSubscription(id: string) {
    const { json } = await this.call<{ status?: string }>("GET", `/v1/subscriptions?subscription_id=${encodeURIComponent(id)}`);
    return { status: json.status ?? "unknown" };
  }

  private async pages<T>(path: string, params: Record<string, string>): Promise<T[]> {
    const items: T[] = [];
    for (let page = 1; page <= 20; page++) {
      const query = new URLSearchParams({ ...params, page_number: String(page), page_size: "50" });
      const { json } = await this.call<{ items?: T[]; pagination?: { next_page?: number | null } }>("GET", `${path}?${query}`);
      items.push(...(json.items ?? []));
      if (!json.pagination?.next_page) break;
    }
    return items;
  }

  searchTransactions(query: { productId: string; createdAfter?: Date }) {
    return this.pages<CreemTransaction>("/v1/transactions/search", {
      product_id: query.productId,
      ...(query.createdAfter ? { created_after: query.createdAfter.toISOString() } : {}),
    });
  }

  searchSubscriptions(query: { productId: string }) {
    return this.pages<CreemSubscription>("/v1/subscriptions/search", { product_id: query.productId });
  }
}

export interface CreemSandbox {
  apiKey: string;
  storeId: string;
  claimUrl: string;
  expiresAt: string | null;
}

/** A keyless test store, as block C makes one. It expires after seven days unless the founder claims it. */
export async function createSandbox(fetchImpl: typeof fetch = fetch): Promise<CreemSandbox> {
  const response = await fetchImpl(`${CREEM_TEST_URL}/v1/sandboxes`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "founder-copilot/1.0" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new CreemError(`Creem sandbox failed (${response.status}): ${(await response.text()).slice(0, 200)}`, response.status, "sandbox_failed");
  const body = (await response.json()) as { apiKey: string; storeId: string; claimToken?: string; expiresAt?: string };
  return {
    apiKey: body.apiKey,
    storeId: body.storeId,
    claimUrl: body.claimToken ? `https://creem.io/claim?token=${body.claimToken}` : "https://creem.io/claim",
    expiresAt: body.expiresAt ?? null,
  };
}

/** Creem signs a webhook with the hex HMAC-SHA256 of the raw body, in the `creem-signature` header. */
export function verifyCreemSignature(rawBody: string | Uint8Array, signature: string | null, secret: string): boolean {
  if (!signature) return false;
  const expected = Buffer.from(createHmac("sha256", secret).update(rawBody).digest("hex"));
  const given = Buffer.from(signature.trim());
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export const cents = (amount: number): number => Math.round(amount * 100);
export const fromCents = (amount: number | null | undefined): number => Math.round(amount ?? 0) / 100;
/** Creem's timestamps are epoch milliseconds in some answers and ISO strings in others. */
export const isoOf = (value: number | string | null | undefined, fallback: Date): string => {
  const date = value === null || value === undefined ? fallback : new Date(value);
  return Number.isNaN(date.getTime()) ? fallback.toISOString() : date.toISOString();
};
