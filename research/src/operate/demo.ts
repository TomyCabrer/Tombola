import type Anthropic from "@anthropic-ai/sdk";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SearchHit } from "../session";
import type { Secrets, TierReading } from "./contracts";
import { CreemError, type CreemLike, type CreemPrice, type CreemProduct, type CreemSubscription, type CreemTransaction, type NewProduct, strongEtag } from "./creem";
import type { Attempt, MonitorRunView, MonitorsLike, PageReading, PastCopy, WatchLike } from "./keenable";
import type { Rater, TopicWriter } from "./market";
import { DAY_MS, planKey } from "./money";
import type { Classifier } from "./discover";
import { toTierReadings } from "./pricepage";
import { OperateService } from "./service";
import { OperateStore } from "./store";

/**
 * Demo mode: a Creem and a Keenable that live in memory, and a company with
 * two months of history behind it. Nothing leaves the machine and no key is
 * needed, so the interface can be built and shown against it.
 *
 * The history is not written by hand. The stand-ins are given a past (a few
 * competitor price changes, customers who buy less when the price is higher)
 * and the real checks are run over it one day at a time, so every record,
 * proposal and price version is what the real code produced.
 *
 * Every record made here says `source.type: "demo"`. The competitors' names
 * and today's prices come from the example research run; their past prices
 * and all sales are made up.
 */

/** A clock that can be set, for running the past. */
export class DemoClock {
  private fixed: Date | null = null;
  readonly now = (): Date => (this.fixed ? new Date(this.fixed) : new Date());
  set(at: Date | null): void {
    this.fixed = at;
  }
}

/** Deterministic random numbers, so the demo's history is the same every time. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function poisson(mean: number, rand: () => number): number {
  const limit = Math.exp(-mean);
  let count = 0;
  for (let product = rand(); product > limit; product *= rand()) count += 1;
  return count;
}

// ---------------------------------------------------------------------------
// Creem
// ---------------------------------------------------------------------------

interface FakeSubscription extends CreemSubscription {
  product_id: string;
  amount: number;
  createdAt: number;
  cancelAt: number | null;
  renewedUntil: number;
}

export interface DemandModel {
  /** New customers a day at `referencePrice`. */
  ordersPerDay: number;
  referencePrice: number;
  /** How hard demand reacts to price: orders scale with (reference / price) to this power. */
  elasticity: number;
  /** Share of new customers who cancel within their first month. */
  churn: number;
}

/** A Creem store in memory: products with price versions, and customers who subscribe according to a demand model. */
export class FakeCreem implements CreemLike {
  readonly env = "demo" as const;
  private readonly products = new Map<string, { product: CreemProduct; versions: CreemPrice[]; revision: number }>();
  private readonly transactions: Array<CreemTransaction & { product_id: string }> = [];
  private readonly subscriptions: FakeSubscription[] = [];
  private readonly rand: () => number;
  private generatedUntil: number | null = null;
  private sequence = 0;
  /** Once set, every look at the sales finds at least this many new customers: a live demo needs something to happen. */
  minimumPerSync = 0;
  /** Calls made, for the tests. */
  readonly calls: string[] = [];

  constructor(
    private readonly now: () => Date,
    private readonly demand: DemandModel = { ordersPerDay: 3, referencePrice: 19, elasticity: 3, churn: 0.12 },
    seed = 7,
  ) {
    this.rand = random(seed);
  }

  private id(prefix: string): string {
    return `${prefix}_demo${(++this.sequence).toString(36).padStart(5, "0")}`;
  }

  private entry(id: string) {
    const entry = this.products.get(id);
    if (!entry) throw new CreemError(`Creem GET /v1/products/${id} failed (404): no such product`, 404, "not_found");
    return entry;
  }

  private etag(id: string): string {
    return `W/"${id}-${this.entry(id).revision}"`;
  }

  async getProduct(id: string) {
    this.calls.push(`getProduct ${id}`);
    return { product: { ...this.entry(id).product }, etag: this.etag(id) };
  }

  async createProduct(body: NewProduct) {
    this.calls.push(`createProduct ${body.name}`);
    const id = this.id("prod");
    const product: CreemProduct = {
      id,
      name: body.name,
      description: body.description,
      price: body.price,
      currency: body.currency,
      billing_type: body.billing_type,
      billing_period: body.billing_period ?? null,
      status: "active",
      product_url: `https://creem.example/demo/product/${id}`,
    };
    this.products.set(id, { product, versions: [{ id: this.id("pprice"), price: body.price, currency: body.currency, created_at: this.now().toISOString(), current: true, subscriptions: { total: 0 } }], revision: 1 });
    return { ...product };
  }

  async updatePrice(id: string, priceCents: number, options: { etag?: string | null; dryRun?: boolean } = {}) {
    this.calls.push(`updatePrice ${id} ${priceCents}${options.dryRun ? " dry" : ""}`);
    const entry = this.entry(id);
    if (options.etag && !options.dryRun && strongEtag(options.etag) !== strongEtag(this.etag(id))) {
      throw new CreemError("Creem PATCH failed (412): If-Match failed: the resource changed since the ETag you sent.", 412, "precondition_failed", { etag: strongEtag(this.etag(id)) });
    }
    const previous = entry.versions.find((version) => version.current)!;
    const onOlder = this.subscriptions.filter((subscription) => subscription.product_id === id && subscription.status === "active").length;
    const write = {
      result: previous.price === priceCents ? "unchanged" : "updated",
      dry_run: Boolean(options.dryRun),
      changes: previous.price === priceCents ? [] : [{ path: "price", from: previous.price, to: priceCents }],
      warnings: [],
      price_version: { previous_price_id: previous.id, new_price_id: options.dryRun ? "pprice_preview" : this.id("pprice"), subscriptions_on_older_prices: { total: onOlder } },
    };
    if (options.dryRun || previous.price === priceCents) return { product: { ...entry.product, price: priceCents }, write };
    // Sales up to this moment happened at the old price.
    this.generate();
    previous.current = false;
    entry.versions.push({ id: write.price_version.new_price_id, price: priceCents, currency: entry.product.currency, created_at: this.now().toISOString(), current: true, subscriptions: { total: 0 } });
    entry.product.price = priceCents;
    entry.revision += 1;
    return { product: { ...entry.product }, write };
  }

  async listPrices(id: string) {
    return [...this.entry(id).versions].reverse();
  }

  /** Checkouts made, and whether each was paid. */
  readonly checkouts = new Map<string, { product_id: string; subscription_id: string | null; status: "active" | "canceled" }>();
  /** When set, a checkout counts as paid the first time it is looked up: the demo has nobody to type a card number. */
  autoPay = false;

  async createCheckout(productId: string) {
    const id = this.id("ch");
    this.checkouts.set(id, { product_id: productId, subscription_id: null, status: "active" });
    return { id, checkout_url: `https://creem.example/demo/checkout/${productId}/${id}` };
  }

  /** The buyer pays. */
  payCheckout(checkoutId: string): void {
    const checkout = this.checkouts.get(checkoutId);
    if (checkout && !checkout.subscription_id) checkout.subscription_id = this.id("sub");
  }

  /** The buyer cancels the subscription the checkout started. */
  cancelCheckout(checkoutId: string): void {
    const checkout = this.checkouts.get(checkoutId);
    if (checkout) checkout.status = "canceled";
  }

  async getCheckout(id: string) {
    const checkout = this.checkouts.get(id);
    if (!checkout) throw new CreemError("Creem GET /v1/checkouts failed (404): no such checkout", 404, "not_found");
    if (this.autoPay) this.payCheckout(id);
    return { status: checkout.subscription_id ? "completed" : "pending", subscription_id: checkout.subscription_id };
  }

  async getSubscription(id: string) {
    const checkout = [...this.checkouts.values()].find((entry) => entry.subscription_id === id);
    if (!checkout) throw new CreemError("Creem GET /v1/subscriptions failed (404): Subscription does not exist", 404, "not_found");
    return { status: checkout.status };
  }

  async searchTransactions(query: { productId: string; createdAfter?: Date }) {
    this.calls.push(`searchTransactions ${query.productId}`);
    this.generate();
    const after = query.createdAfter?.getTime() ?? 0;
    return this.transactions.filter((transaction) => transaction.product_id === query.productId && Number(transaction.created_at) > after).map(({ product_id: _, ...transaction }) => transaction);
  }

  async searchSubscriptions(query: { productId: string }) {
    this.generate();
    return this.subscriptions
      .filter((subscription) => subscription.product_id === query.productId)
      .map((subscription) => ({ id: subscription.id, status: subscription.status, customer: subscription.customer, created_at: subscription.created_at, canceled_at: subscription.canceled_at ?? null }));
  }

  private pay(subscription: FakeSubscription, at: number): void {
    this.transactions.push({
      id: this.id("tran"),
      product_id: subscription.product_id,
      amount: subscription.amount,
      amount_paid: subscription.amount,
      tax_amount: 0,
      refunded_amount: 0,
      currency: this.entry(subscription.product_id).product.currency,
      type: "invoice",
      status: "paid",
      created_at: at,
      customer: subscription.customer,
      subscription: subscription.id,
    });
  }

  /** Lets time pass in the store up to now: new customers at the current price, renewals, cancellations. */
  private generate(): void {
    const now = this.now().getTime();
    const from = this.generatedUntil ?? now;
    this.generatedUntil = now;
    if (now <= from && this.minimumPerSync === 0) return;
    const recurring = [...this.products.values()].filter((entry) => entry.product.billing_type === "recurring");
    const entry = recurring[0];
    if (!entry) return;

    const price = entry.product.price / 100;
    const rate = this.demand.ordersPerDay * (this.demand.referencePrice / price) ** this.demand.elasticity;
    const span = Math.max(now - from, 0);
    const fresh = Math.max(poisson((rate * span) / DAY_MS, this.rand), this.minimumPerSync > 0 ? this.minimumPerSync + Math.floor(this.rand() * 2) : 0);
    for (let i = 0; i < fresh; i++) {
      const at = Math.round(from + this.rand() * span);
      const subscription: FakeSubscription = {
        id: this.id("sub"),
        status: "active",
        customer: this.id("cust"),
        product_id: entry.product.id,
        amount: entry.product.price,
        createdAt: at,
        created_at: at,
        cancelAt: this.rand() < this.demand.churn ? at + (8 + this.rand() * 18) * DAY_MS : null,
        renewedUntil: at,
      };
      this.subscriptions.push(subscription);
      this.pay(subscription, at);
    }
    for (const subscription of this.subscriptions) {
      if (subscription.status !== "active") continue;
      if (subscription.cancelAt !== null && subscription.cancelAt <= now) {
        subscription.status = "canceled";
        subscription.canceled_at = subscription.cancelAt;
        continue;
      }
      // Running subscriptions keep the price they started on, as in Creem.
      while (subscription.renewedUntil + 30 * DAY_MS <= now) {
        subscription.renewedUntil += 30 * DAY_MS;
        this.pay(subscription, subscription.renewedUntil);
      }
    }
    this.transactions.sort((a, b) => Number(a.created_at) - Number(b.created_at));
  }
}

// ---------------------------------------------------------------------------
// Keenable
// ---------------------------------------------------------------------------

interface DemoPlan {
  name: string;
  price: number | null;
  currency: string | null;
  billing_period: TierReading["billing_period"];
  unit: string | null;
}

const SIGN: Record<string, string> = { EUR: "€", USD: "$", GBP: "£" };

/** A pricing page as text, with every price written out so the on-page check has something to find. */
function pageText(name: string, plans: DemoPlan[]): string {
  const lines = [`# ${name} pricing`, ""];
  for (const plan of plans) {
    lines.push(`## ${plan.name}`);
    if (plan.price === null) lines.push("Contact sales");
    else if (plan.price === 0) lines.push("Free");
    else lines.push(`${SIGN[plan.currency ?? ""] ?? `${plan.currency ?? ""} `}${plan.price} per ${plan.billing_period === "yearly" ? "year" : "month"}${plan.unit ? `, ${plan.unit}` : ""}`);
    lines.push("");
  }
  return lines.join("\n");
}

/** Reads the plans back out of `pageText`: what an LLM does for a real past copy. */
export async function readDemoPage(text: string): Promise<TierReading[]> {
  const plans: DemoPlan[] = [];
  const blocks = text.split(/^## /m).slice(1);
  for (const block of blocks) {
    const [name = "", line = ""] = block.split("\n");
    const priced = /^(€|\$|£|[A-Z]{3} )([\d.]+) per (month|year)(?:, (.+))?$/.exec(line.trim());
    const currency = priced ? (Object.entries(SIGN).find(([, sign]) => sign === priced[1])?.[0] ?? priced[1]!.trim()) : null;
    plans.push(
      priced
        ? { name: name.trim(), price: Number(priced[2]), currency, billing_period: priced[3] === "year" ? "yearly" : "monthly", unit: priced[4] ?? null }
        : { name: name.trim(), price: /free/i.test(line) ? 0 : null, currency: null, billing_period: "unknown", unit: null },
    );
  }
  return toTierReadings({ plans }, text);
}

export interface DemoPage {
  name: string;
  /** The page's plans from each moment on, oldest first. */
  history: Array<{ at: number; plans: DemoPlan[] }>;
}

/** A Keenable in memory: pricing pages with a past, and a queue of changes that the next live reads reveal one by one. */
export class FakeWatch implements WatchLike {
  readonly pages = new Map<string, DemoPage>();
  /** Changes still to come: each check after `arm()` applies the next entry. */
  readonly queue: Array<Array<{ url: string; plan: string; price: number }>> = [];
  private armed = false;
  readonly calls: string[] = [];
  /** Monitors in memory. A page monitor remembers when it last ran and reports what its page did since. */
  readonly monitored = new Map<string, { kind: "page" | "search"; url: string; status: "active" | "paused"; lastRun: number; runs: MonitorRunView[] }>();

  constructor(private readonly now: () => Date) {}

  /** News for the market watch. `at: null`: published the moment the demo goes live. */
  readonly news: DemoNews[] = [];

  /** From now on a check reveals the next queued change, and the news held back for the live demo is out. */
  arm(): void {
    this.armed = true;
    for (const item of this.news) item.at ??= this.now().getTime();
  }

  /** What was published on a topic between two moments. */
  private newsFor(query: string, from: number, to: number): DemoNews[] {
    return this.news.filter((item) => item.topic === query && item.at !== null && item.at >= from && item.at <= to);
  }

  beginCheck(): void {
    if (!this.armed) return;
    const now = this.now().getTime();
    for (const step of this.queue.shift() ?? []) this.change(step.url, step.plan, step.price, now);
  }

  readonly monitors: MonitorsLike = {
    ensurePage: async (url) => {
      const id = `mon_demo_${this.monitored.size + 1}`;
      const now = this.now().getTime();
      const first: MonitorRunView = { run_id: `${id}_run_0`, status: "completed", ended_at: new Date(now).toISOString(), baseline: true, changed: false, summary: null, items: [] };
      this.monitored.set(id, { kind: "page", url, status: "active", lastRun: now, runs: [first] });
      return { ok: true, value: { id } };
    },
    ensureSearch: async (query) => {
      const id = `mon_demo_${this.monitored.size + 1}`;
      this.monitored.set(id, { kind: "search", url: query, status: "active", lastRun: this.now().getTime(), runs: [] });
      return { ok: true, value: { id } };
    },
    runs: async (monitorId, limit = 3) => {
      const monitor = this.monitored.get(monitorId);
      if (!monitor || monitor.kind !== "page") return { ok: false, reason: "error", message: `No page monitor ${monitorId}.` };
      const now = this.now().getTime();
      if (monitor.status === "active" && now > monitor.lastRun) {
        // A run "happens" whenever the monitor is looked at: it compares the page now with the page at its last run.
        const before = this.plansAt(monitor.url, monitor.lastRun) ?? [];
        const moved = (this.plansAt(monitor.url, now) ?? []).flatMap((plan) => {
          const was = before.find((other) => other.name === plan.name)?.price;
          return was !== undefined && was !== plan.price ? [`${plan.name}: ${was} → ${plan.price} ${plan.currency ?? ""}`.trim()] : [];
        });
        monitor.runs.unshift({
          run_id: `${monitorId}_run_${monitor.runs.length}`,
          status: "completed",
          ended_at: new Date(now).toISOString(),
          baseline: false,
          changed: moved.length > 0,
          summary: moved.length > 0 ? `${moved.length} plan price${moved.length === 1 ? "" : "s"} changed.` : null,
          items: moved,
        });
        monitor.lastRun = now;
      }
      return { ok: true, value: monitor.runs.slice(0, limit) };
    },
    results: async (monitorId, minImportance = 1) => {
      const monitor = this.monitored.get(monitorId);
      if (!monitor || monitor.kind !== "search") return { ok: false, reason: "error", message: `No search monitor ${monitorId}.` };
      // Like the real thing, a monitor finds only what was published after it was made, and only while it runs.
      const found = monitor.status === "active" ? this.newsFor(monitor.url, monitor.lastRun, this.now().getTime()).filter((item) => item.importance >= minImportance) : [];
      return { ok: true, value: found.map((item) => ({ id: `mres_${item.url}`, url: item.url, title: item.title, summary: item.summary, importance: item.importance, published_at: new Date(item.at!).toISOString() })) };
    },
    set: async (ids, action) => {
      let reached = 0;
      for (const id of ids) {
        const monitor = this.monitored.get(id);
        if (!monitor) continue;
        reached += 1;
        if (action === "delete") this.monitored.delete(id);
        else monitor.status = action === "pause" ? "paused" : "active";
      }
      return { ok: true, value: reached };
    },
  };

  private plansAt(url: string, at: number): DemoPlan[] | null {
    const page = this.pages.get(url);
    if (!page) return null;
    return page.history.findLast((entry) => entry.at <= at)?.plans ?? null;
  }

  /** Changes the price of one plan on a page from `at` on. */
  change(url: string, plan: string, price: number, at: number): void {
    const page = this.pages.get(url);
    const current = this.plansAt(url, at);
    if (!page || !current) return;
    page.history.push({ at, plans: current.map((p) => (planKey(p.name) === planKey(plan) ? { ...p, price } : p)) });
    page.history.sort((a, b) => a.at - b.at);
  }

  async readPrices(urls: string[]): Promise<PageReading[]> {
    this.calls.push(`readPrices ${urls.length}`);
    const now = this.now().getTime();
    return urls.map((url) => {
      const plans = this.plansAt(url, now);
      const name = this.pages.get(url)?.name ?? url;
      return plans
        ? { url, ok: true, plans: { plans }, content: pageText(name, plans), error: null, gone: false }
        : { url, ok: false, plans: null, content: "", error: "404: page not found", gone: true };
    });
  }

  async search(query: string, options: { publishedAfter?: string } = {}): Promise<Attempt<SearchHit[]>> {
    this.calls.push(`search ${query}`);
    // A dated search for one of the watched topics finds that topic's news.
    if (this.news.some((item) => item.topic === query)) {
      const from = options.publishedAfter ? Date.parse(options.publishedAfter) : 0;
      return { ok: true, value: this.newsFor(query, from, this.now().getTime()).map((item) => ({ title: item.title, url: item.url, snippet: item.snippet, publishedAt: new Date(item.at!).toISOString() })) };
    }
    const hits = [...this.pages.entries()].map(([url, page]) => ({ title: `${page.name} pricing`, url, snippet: `Plans and prices of ${page.name}. (demo result for "${query}")` }));
    // The made-up newcomer shows up where a real one would: in a list of alternatives, and under its own name.
    if (/alternatives/i.test(query)) return { ok: true, value: [NEWCOMER.listing, ...hits.slice(0, 4)] };
    if (query.toLowerCase().startsWith(NEWCOMER.name.toLowerCase())) return { ok: true, value: [{ title: `${NEWCOMER.name} pricing`, url: NEWCOMER.pricing_url, snippet: "One flat price per location." }] };
    return { ok: true, value: hits.slice(0, 5) };
  }

  async versions(url: string, from: Date, to: Date): Promise<Attempt<string[]>> {
    const page = this.pages.get(url);
    if (!page) return { ok: true, value: [] };
    // One copy a month, taken on the 15th, as Time Machine's monthly view gives them: the same times on every call.
    const copies: string[] = [];
    const earliest = Math.max(from.getTime(), page.history[0]!.at);
    for (let month = new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), 15)); month.getTime() >= earliest; month = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() - 1, 15))) {
      if (month.getTime() <= to.getTime()) copies.push(month.toISOString());
    }
    return { ok: true, value: copies.reverse() };
  }

  async pageAt(url: string, asOf: string): Promise<Attempt<PastCopy>> {
    const plans = this.plansAt(url, Date.parse(asOf));
    if (!plans) return { ok: true, value: { url, status: "not_captured", acquired_at: null, content: "" } };
    return { ok: true, value: { url, status: "ok", acquired_at: asOf, content: pageText(this.pages.get(url)!.name, plans) } };
  }

  async searchAt(query: string, asOf: string): Promise<Attempt<SearchHit[]>> {
    const found = await this.search(query);
    return found.ok ? { ok: true, value: found.value.map((hit) => ({ ...hit, snippet: `${hit.snippet} As of ${asOf.slice(0, 10)}.` })) } : found;
  }
}

/** A competitor that does not exist, for the scout to find. Its address ends in `.example`, which no real site does. */
export const NEWCOMER = {
  name: "RotaPilot",
  pricing_url: "https://rotapilot.example/pricing",
  listing: {
    title: "RotaPilot: shift swaps for small restaurants, flat price per location (demo)",
    url: "https://rotapilot.example/",
    snippet: "RotaPilot lets café and restaurant staff swap shifts from their phones. One flat price per location, no per-user fees. A made-up company for the demo.",
  },
  plans: [{ name: "Team", price: 17, currency: "EUR", billing_period: "monthly" as const, unit: "per location" }],
};

// ---------------------------------------------------------------------------
// The market watch's stand-ins: what to watch, and made-up news about it
// ---------------------------------------------------------------------------

export interface DemoNews {
  /** The watched topic's query it belongs to. */
  topic: string;
  at: number | null;
  title: string;
  url: string;
  snippet: string;
  summary: string;
  importance: number;
}

/** What the scout watches for the demo company. Stands in for the model that writes the list. */
export const DEMO_TOPICS = [
  {
    query: "Price increases for business SMS and push notification delivery in Europe",
    area: "costs",
    why: "Every shift swap sends notifications: dearer messages raise what one customer costs to serve, for us and for every competitor.",
  },
  { query: "Restaurant and café closures or bankruptcies in Finland", area: "demand", why: "Our customers are small restaurants: fewer of them means fewer buyers." },
  { query: "Changes to working time or shift change rules for hospitality staff in Finland", area: "rules", why: "A rule on how shifts may be changed alters what the product has to do." },
  { query: "A new shift scheduling or shift swap app for restaurants launching", area: "competitors", why: "A newcomer is a competitor the research could not know about." },
] as const;

export const demoTopics: TopicWriter = async ({ existing }) => DEMO_TOPICS.filter((topic) => !existing.includes(topic.query));

/** Made-up news, each under the topic it would be found for. `daysAgo: null`: held back until the demo is live. */
const NEWS: Array<{ topic: number; daysAgo: number | null; title: string; path: string; snippet: string; importance: number }> = [
  { topic: 0, daysAgo: 47, title: "European carriers raise business SMS fees from next month (demo)", path: "sms-fees-rise", snippet: "Mobile carriers in several EU countries will charge more for business SMS. A made-up report for the demo.", importance: 5 },
  { topic: 0, daysAgo: 46, title: "Messaging platforms pass the carrier fee rise on to app makers (demo)", path: "platforms-pass-on-fees", snippet: "Notification providers say app makers will pay more per message. A made-up report for the demo.", importance: 4 },
  { topic: 0, daysAgo: 22, title: "Carriers add a surcharge on business SMS and push delivery (demo)", path: "carrier-surcharge", snippet: "A second rise in two months for businesses that send notifications. A made-up report for the demo.", importance: 4 },
  { topic: 0, daysAgo: 30, title: "What is A2P messaging? A guide for app makers (demo)", path: "a2p-guide", snippet: "An explainer with no news in it: the kind of page that is left out. Made up for the demo.", importance: 2 },
  { topic: 1, daysAgo: 33, title: "Restaurant bankruptcies in Finland at a five-year high (demo)", path: "restaurant-bankruptcies", snippet: "More small restaurants closed this quarter than in any since 2021. A made-up report for the demo.", importance: 4 },
  { topic: 0, daysAgo: null, title: "Carriers announce another business SMS fee rise for January (demo)", path: "sms-fees-january", snippet: "Business messaging gets dearer again in the new year. A made-up report for the demo.", importance: 5 },
];

/** Stands in for the model that rates search results: it knows the demo's own news. */
export const demoRater =
  (watch: FakeWatch): Rater =>
  async ({ items }) =>
    items.map((item) => {
      const known = watch.news.find((news) => news.url === item.url);
      return { ref: item.ref, importance: known?.importance ?? 2, summary: known?.summary ?? item.snippet };
    });

/** Stands in for the model that tells competitors from other results: it knows the one made-up newcomer. */
export const demoClassifier: Classifier = async ({ hits, known }) =>
  hits.some((hit) => hit.url === NEWCOMER.listing.url) && !known.includes(NEWCOMER.name)
    ? [{ name: NEWCOMER.name, kind: "shift scheduling app", why: "Sells shift swapping to small restaurants at a flat price per location, as we do.", evidence_url: NEWCOMER.listing.url }]
    : [];

// ---------------------------------------------------------------------------
// The demo company
// ---------------------------------------------------------------------------

/** What the watched plans cost before today, as days ago and the price until then. Made up. */
const PAST: Array<{ competitor: string; plan: string; daysAgo: number; priceBefore: number }> = [
  { competitor: "7shifts", plan: "Essentials (billed monthly)", daysAgo: 45, priceBefore: 39.99 },
  { competitor: "Shiftbase", plan: "Basic (billed monthly)", daysAgo: 38, priceBefore: 27 },
  { competitor: "Työvuorolista", plan: "Tiimi 10 (billed monthly)", daysAgo: 20, priceBefore: 22 },
];

/** What the next live checks find, one entry per check. Made up. */
const NEXT: Array<Array<{ competitor: string; plan: string; price: number }>> = [
  [
    { competitor: "Shiftbase", plan: "Basic (billed monthly)", price: 24 },
    { competitor: "tamigo", plan: "Standard", price: 25 },
    { competitor: "Connecteam", plan: "Basic (billed monthly)", price: 29 },
  ],
  [{ competitor: "7shifts", plan: "Essentials (billed monthly)", price: 49.99 }],
];

const HISTORY_DAYS = 60;
/** The day the founder raises the price by hand, to see what it does. */
const RAISE = { daysAgo: 30, to: 22 };

export interface Demo {
  service: OperateService;
  companyId: string | null;
  /** The company's own store. */
  creem: FakeCreem;
  /** The platform's store, where the plan for the agent team is sold. */
  planCreem: FakeCreem;
  watch: FakeWatch;
  clock: DemoClock;
}

/** The example research run the demo company is made from: the saved run that ends on "build", else any saved run. */
export function demoResult(examplesDir = "examples"): unknown {
  for (const name of ["superseded/shiftswap-round2-build.json", "shiftswap-round2.json", "shiftswap.json"]) {
    const path = join(examplesDir, name);
    if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8"));
  }
  throw new Error(`No example run found in ${examplesDir}/.`);
}

/**
 * A service on stand-ins, with one company taken on `HISTORY_DAYS` ago and the checks run once a day since.
 * `result` is a block B result; left out, the saved example is used.
 */
export async function createDemo(options: { result?: unknown; history?: boolean; store?: OperateStore; anthropic?: Anthropic | null; planRequired?: boolean } = {}): Promise<Demo> {
  const clock = new DemoClock();
  const creem = new FakeCreem(clock.now);
  const planCreem = new FakeCreem(clock.now);
  // Nobody types a card number into a stand-in: a plan's checkout counts as paid when it is next looked up.
  planCreem.autoPay = true;
  const watch = new FakeWatch(clock.now);
  const store = options.store ?? new OperateStore(null, clock.now);
  const service = new OperateService({
    store,
    mode: "demo",
    now: clock.now,
    watch,
    creemFor: (_company: unknown, _secrets: Secrets) => creem,
    extract: readDemoPage,
    classify: demoClassifier,
    topics: demoTopics,
    rate: demoRater(watch),
    // The operator is the one part of the demo that needs a model: with a key it answers over the demo's data.
    anthropic: options.anthropic ?? null,
    plan: { creem: planCreem, price: 29, currency: "EUR", productId: null, required: options.planRequired === true },
    env: {},
  });
  watch.pages.set(NEWCOMER.pricing_url, { name: NEWCOMER.name, history: [{ at: 0, plans: NEWCOMER.plans }] });
  const today = Date.now();
  for (const item of NEWS) {
    watch.news.push({
      topic: DEMO_TOPICS[item.topic]!.query,
      at: item.daysAgo === null ? null : today - item.daysAgo * DAY_MS,
      title: item.title,
      url: `https://news.example/${item.path}`,
      snippet: item.snippet,
      summary: item.snippet.replace(/ A made-up report for the demo\.$/, " (made up for the demo)"),
      importance: item.importance,
    });
  }
  // The made-up newcomer's launch is news too, out the moment the demo is live.
  watch.news.push({ topic: DEMO_TOPICS[3].query, at: null, title: NEWCOMER.listing.title, url: NEWCOMER.listing.url, snippet: NEWCOMER.listing.snippet, summary: NEWCOMER.listing.snippet, importance: 4 });
  const demo: Demo = { service, companyId: null, creem, planCreem, watch, clock };
  if (options.history === false) return demo;

  const result = structuredClone(options.result ?? demoResult()) as {
    report: { competitors: Array<{ name: string; url: string; pricing: { tiers: DemoPlan[] } }> };
  };
  const end = Date.now();
  const start = end - HISTORY_DAYS * DAY_MS;

  // The research shows today's prices. The company is taken on two months ago, so the report it is taken on
  // with has to show the prices of then.
  for (const past of PAST) {
    const tier = result.report.competitors.find((c) => c.name === past.competitor)?.pricing.tiers.find((t) => t.name === past.plan);
    if (tier) tier.price = past.priceBefore;
  }
  clock.set(new Date(start));
  const { company } = await service.onboard(result);
  demo.companyId = company.company_id;

  for (const competitor of company.competitors) {
    if (!competitor.pricing_url) continue;
    const plans = result.report.competitors.find((c) => c.name === competitor.name)?.pricing.tiers ?? [];
    // Before the company existed, every paid plan was a tenth cheaper: something for the Time Machine backfill to find.
    const older = plans.map((plan) => ({ ...plan, price: plan.price ? Math.round(plan.price * 0.9 * 100) / 100 : plan.price }));
    watch.pages.set(competitor.pricing_url, {
      name: competitor.name,
      history: [
        { at: start - 420 * DAY_MS, plans: older },
        { at: start - 150 * DAY_MS, plans: plans.map((plan) => ({ ...plan })) },
      ],
    });
  }
  const urlOf = (name: string) => company.competitors.find((competitor) => competitor.name === name)?.pricing_url ?? null;
  const original = (options.result ?? demoResult()) as typeof result;
  for (const past of PAST) {
    const url = urlOf(past.competitor);
    const today = original.report.competitors.find((c) => c.name === past.competitor)?.pricing.tiers.find((t) => t.name === past.plan)?.price;
    if (url && typeof today === "number") watch.change(url, past.plan, today, end - past.daysAgo * DAY_MS);
  }
  for (const step of NEXT) {
    watch.queue.push(step.flatMap((move) => (urlOf(move.competitor) ? [{ url: urlOf(move.competitor)!, plan: move.plan, price: move.price }] : [])));
  }

  // One day at a time: the checks run, and a founder who approves what the sales bear out and rejects the rest.
  let raised = false;
  for (let day = 0; day <= HISTORY_DAYS; day++) {
    clock.set(new Date(Math.min(start + day * DAY_MS, end - 60_000)));
    if (!raised && HISTORY_DAYS - day <= RAISE.daysAgo) {
      raised = true;
      await service.tick(company.company_id, ["sales"]);
      await service.setPrice(company.company_id, RAISE.to, "The founder raised the price to see what the market bears.");
    }
    await service.tick(company.company_id, ["sales", "watch", "signals", "pricing"]);
    for (const proposal of service.proposals(company.company_id)) {
      if (proposal.status !== "proposed") continue;
      await service.decide(company.company_id, proposal.proposal_id, proposal.rules[0]?.rule === "demand_drop_after_raise" ? "approve" : "reject");
    }
  }
  clock.set(null);
  watch.arm();
  creem.minimumPerSync = 1;
  return demo;
}
