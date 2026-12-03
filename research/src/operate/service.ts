import type Anthropic from "@anthropic-ai/sdk";
import { createHash } from "node:crypto";
import { type ResearchConfig, loadConfig } from "../config";
import { siteOf } from "../ledger";
import { cleanMarkdown, extractPricePassages } from "../prices";
import type { ProgressView } from "../progress";
import { type AskResult, type ChatTurn, askOperator } from "./agent";
import {
  type BackfillReport,
  type Company,
  type ImpactReport,
  type JobName,
  type JobState,
  OnboardRequestSchema,
  type OperateSnapshot,
  type PlanState,
  type PlanView,
  type PrecedentReport,
  type SignalsReport,
  WATCH_AREAS,
  type WatchArea,
  type Product,
  type Proposal,
  RECORD_KINDS,
  type RecordKind,
  type SalesReport,
  type SearchResponse,
  type Secrets,
  type Settings,
  SettingsPatchSchema,
  SettingsSchema,
  type TickData,
  type TierReading,
  type TimelineRecord,
  type TimelineSeries,
  type TrackedCompetitor,
} from "./contracts";
import { type CreemLike, type CreemSandbox, cents, fromCents, verifyCreemSignature } from "./creem";
import { type Classifier, discoverCompetitors, llmClassifier } from "./discover";
import type { WatchLike } from "./keenable";
import { MAX_TOPICS, type Rater, type TopicWriter, buildPrecedents, llmRater, llmTopics, newTopic, suggestTopics, watchMarket } from "./market";
import { DAY_MS, convert, floorWithFees, marketPrices, round2, watchedPrice } from "./money";
import { extractPlans } from "./pricepage";
import { PricingError, type PricingContext, applyProposal, propose, rejectProposal, revertProposal, runPricing } from "./pricing";
import { syncSales } from "./sales";
import type { OperateStore } from "./store";
import { buildImpact, buildSalesReport, buildSignals, buildSnapshot, buildTimeline, competitorStates, marketOf, proposalsOf } from "./views";
import { ingestReading, setMonitors, syncMonitors, watchCompetitors } from "./watch";

/**
 * The Operate step: one object that knows how to take a company on, keep
 * checking its sales and its competitors, move its price, and answer what the
 * dashboard asks. The HTTP handler, the scheduler and demo mode all call this.
 */

export class OperateError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "OperateError";
  }
}

export interface OperateDeps {
  store: OperateStore;
  /** demo: Creem and Keenable are stand-ins and nothing leaves the machine. */
  mode: "demo" | "live";
  now?: () => Date;
  watch: WatchLike;
  /** The Creem client for a company's store, or null when no key is known for it. */
  creemFor: (company: Pick<Company, "company_id">, secrets: Secrets) => CreemLike | null;
  /** Makes a keyless Creem test store, for a company that came without a key. */
  createSandbox?: () => Promise<CreemSandbox>;
  /** The plan the founder pays for the agent team with, sold through the platform's own Creem store. Absent: no plan is sold. */
  plan?: PlanOffer | null;
  /** For reading plans out of past copies of pages. Without it the Time Machine backfill is off. */
  anthropic?: Anthropic | null;
  /** Reads the plans out of a page's text. Default: one LLM call (`extractPlans`). Demo mode and the tests pass their own. */
  extract?: (pageText: string) => Promise<TierReading[]>;
  /** Tells competitors from other search results. Default: one LLM call (`llmClassifier`). */
  classify?: Classifier;
  /** Writes the list of what to watch the web for. Default: one LLM call (`llmTopics`). */
  topics?: TopicWriter;
  /** Rates what a search found for a topic. Default: one LLM call (`llmRater`). */
  rate?: Rater;
  config?: ResearchConfig;
  env?: NodeJS.ProcessEnv;
}

export interface PlanOffer {
  /** The platform's Creem store: not the founder's. */
  creem: CreemLike;
  /** Per month. */
  price: number;
  currency: string;
  /** The plan's product in that store. null: made on first use. */
  productId: string | null;
  /** Called when the product was made, so it can be kept for the next start. */
  onProduct?: (productId: string) => void;
  /** True: the team only works for companies with an active plan. */
  required: boolean;
  /** Where Creem sends the founder after paying. */
  successUrl?: string;
}

const NO_PLAN: PlanState = { status: "none", checkout_id: null, checkout_url: null, subscription_id: null, since: null, checked_at: null };

const DEFAULT_SETTINGS: Settings = {
  pricing_mode: "approve",
  guardrails: { min_price: null, max_price: null, max_step_pct: 0.15, cooldown_hours: 24 },
  position_pct: -0.1,
  target_margin: 0.7,
  watch_interval_minutes: 60,
  sales_interval_minutes: 2,
  keenable_monitors: false,
};

const PRICING_PAGE = /pric|preise|hinnoittelu|hinnasto|tarif|plans/i;
const NOT_A_PRICING_PAGE = /(^|\/\/)(help|support|docs|blog)\.|\/(articles?|blog|help)\//i;

const slug = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "company";

const idle = (): JobState => ({ last_run_at: null, last_status: null, detail: null });

export class OperateService {
  readonly store: OperateStore;
  readonly mode: "demo" | "live";
  private readonly deps: OperateDeps;
  private readonly config: ResearchConfig;
  private readonly env: NodeJS.ProcessEnv;
  private readonly chains = new Map<string, Promise<unknown>>();
  private readonly progress = new Map<string, ProgressView>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(deps: OperateDeps) {
    this.deps = deps;
    this.store = deps.store;
    this.mode = deps.mode;
    this.env = deps.env ?? process.env;
    this.config = deps.config ?? loadConfig(undefined, this.env);
  }

  now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }

  private get viewOptions() {
    return { minPricePoints: this.config.rubric.minPricePoints };
  }

  private get usdPer() {
    return this.config.rubric.usdPer;
  }

  /** One thing at a time per company: a check, a decision and a webhook never interleave. */
  private exclusive<T>(companyId: string, task: () => Promise<T>): Promise<T> {
    const run = (this.chains.get(companyId) ?? Promise.resolve()).then(task, task);
    this.chains.set(
      companyId,
      run.catch(() => undefined),
    );
    return run;
  }

  company(companyId: string): Company {
    const company = this.store.getCompany(companyId);
    if (!company) throw new OperateError(404, "no_such_company", `There is no company "${companyId}". POST /companies takes one on.`);
    // A company saved before a job existed gets it now.
    company.jobs.discover ??= idle();
    company.jobs.signals ??= idle();
    return company;
  }

  private creem(company: Company): CreemLike {
    const creem = this.deps.creemFor(company, this.store.getSecrets(company.company_id));
    if (!creem) throw new OperateError(409, "no_creem_key", "Operate has no Creem key for this company's store.");
    return creem;
  }

  private pricingContext(company: Company): PricingContext {
    return { company, store: this.store, creem: this.creem(company), now: this.now(), options: this.viewOptions };
  }

  // -------------------------------------------------------------------------
  // Taking a company on
  // -------------------------------------------------------------------------

  /** Takes a company on from block B's result and, when there is one, block C's store. The same company twice is returned as it is. */
  async onboard(body: unknown): Promise<{ company: Company; created: boolean }> {
    const request = OnboardRequestSchema.parse(body);
    const { profile, report, decision } = request;
    const profileId = typeof profile.profile_id === "string" ? profile.profile_id : null;
    // A demo company never shares an id with a real one, so both can be served side by side.
    const companyId = `${this.mode === "demo" ? "demo-" : ""}${slug(profile.name)}-${createHash("sha256").update(profileId ?? `${profile.name}|${profile.one_liner}`).digest("hex").slice(0, 8)}`;
    const existing = this.store.getCompany(companyId);
    if (existing) return { company: existing, created: false };

    const now = this.now();
    const at = now.toISOString();
    // Creem sells in EUR and USD only, so those are the currencies a company is run in.
    const metricsCurrency = decision.metrics.currency.trim().toUpperCase();
    const currency = metricsCurrency === "EUR" || metricsCurrency === "USD" ? metricsCurrency : "USD";
    const inCurrency = (value: number | null): number | null => (value === null ? null : round2(convert(value, metricsCurrency, currency, this.usdPer) ?? value));
    const assessment = (request.assessment ?? request.trace?.assessment ?? null) as {
      competition?: { rivals?: Array<{ name: string; overlap?: TrackedCompetitor["overlap"]; comparable_tier?: string | null }> };
    } | null;

    const competitors: TrackedCompetitor[] = [];
    for (const competitor of report.competitors) {
      const competitorId = slug(siteOf(competitor.url) ?? competitor.name);
      if (competitors.some((known) => known.competitor_id === competitorId)) continue;
      const rival = assessment?.competition?.rivals?.find((r) => r.name.trim().toLowerCase() === competitor.name.trim().toLowerCase());
      const site = siteOf(competitor.url);
      const ownPages = [competitor.url, ...competitor.sources].filter((url) => siteOf(url) === site && !NOT_A_PRICING_PAGE.test(url));
      let pricingUrl = ownPages.find((url) => PRICING_PAGE.test(url)) ?? null;
      // Demo mode reads from a stand-in, so every competitor with a watched plan gets a page to read.
      if (!pricingUrl && this.mode === "demo" && rival?.comparable_tier) pricingUrl = `${competitor.url.replace(/\/+$/, "")}/pricing`;
      competitors.push({
        competitor_id: competitorId,
        name: competitor.name,
        url: competitor.url,
        pricing_url: pricingUrl,
        watched_tier: rival?.comparable_tier ?? null,
        overlap: rival?.overlap ?? "unknown",
        status: "tracked",
        added_at: at,
        added_by: "block_b",
        failures: 0,
        last_checked_at: null,
      });
    }

    const company: Company = {
      schema_version: "operate-company/v1",
      company_id: companyId,
      name: profile.name,
      created_at: at,
      currency,
      mode: this.mode,
      profile,
      report,
      decision,
      unit_cost: inCurrency(decision.metrics.unit_cost),
      landing: request.landing ? { id: request.landing.id ?? null, url: request.landing.url ?? null } : null,
      creem: { env: "demo", store_id: null, claim_url: null, own_sandbox: false, products: [] },
      competitors,
      settings: DEFAULT_SETTINGS,
      jobs: { sales: idle(), watch: idle(), signals: idle(), discover: idle(), pricing: idle(), backfill: idle() },
      capabilities: {
        time_machine: "unknown",
        page_monitors: "off",
        webhooks: "off",
        llm: this.deps.extract || this.deps.anthropic ? "ok" : "off",
      },
    };
    this.store.saveCompany(company);

    // What block B read off each competitor's page is the first reading. It checked these against the pages itself.
    for (const competitor of report.competitors) {
      const tracked = competitors.find((c) => c.name === competitor.name);
      if (!tracked || competitor.pricing.tiers.length === 0) continue;
      ingestReading({ company, store: this.store, usdPer: this.usdPer }, tracked, {
        tiers: competitor.pricing.tiers.map((tier) => ({ name: tier.name, price: tier.price, currency: tier.currency, billing_period: tier.billing_period, unit: tier.unit, verified: tier.price !== null })),
        page_url: tracked.pricing_url ?? competitor.sources[0] ?? competitor.url,
        at,
        source: { type: "block_b", url: competitor.sources[0] ?? competitor.url },
        agent: "system",
        announce: false,
      });
    }

    const founderPrice = inCurrency(decision.metrics.founder_price);
    const market = marketOf(company, competitorStates(this.store.records(companyId)), this.viewOptions);
    // When the founder named no price: block B's suggested price if it gives one, else a little under the market.
    const suggested = (decision.metrics as { suggested_price?: unknown }).suggested_price;
    const suggestedPrice = typeof suggested === "number" && suggested >= 1 ? inCurrency(suggested) : null;
    await this.adoptStore(company, request, founderPrice ?? suggestedPrice ?? (market ? round2(market.median * 0.9) : 19));

    const primary = company.creem.products.find((product) => product.primary);
    const floor = floorWithFees(company.unit_cost, DEFAULT_SETTINGS.target_margin);
    const anchored = market && primary ? Math.max(-0.6, Math.min(0.5, round2((primary.price - market.median) / market.median))) : DEFAULT_SETTINGS.position_pct;
    company.settings = this.mergeSettings(
      { ...DEFAULT_SETTINGS, keenable_monitors: this.env.OPERATE_KEENABLE_MONITORS === "on", position_pct: anchored, guardrails: { ...DEFAULT_SETTINGS.guardrails, min_price: floor } },
      request.settings ?? {},
    );
    this.store.saveCompany(company);
    this.note(company, "system", `Operate took ${company.name} on: ${company.competitors.length} competitors from the research, ${company.creem.products.length} product(s) in Creem.`, ["onboarding"]);
    return { company, created: true };
  }

  /**
   * Finds the Creem store the company sells through. With a key (in the request, or `CREEM_API_KEY`) block C's
   * products are taken over as they are. Without one Operate cannot read that store, so it makes its own test
   * store with the same plans.
   */
  private async adoptStore(company: Company, request: ReturnType<typeof OnboardRequestSchema.parse>, fallbackPrice: number): Promise<void> {
    const id = company.company_id;
    const tiers = request.creem?.tiers ?? [];
    const at = this.now().toISOString();
    const products: Product[] = [];
    let key = request.creem?.api_key ?? this.env.CREEM_API_KEY;
    let creem = key ? this.deps.creemFor(company, { creem_api_key: key }) : this.deps.creemFor(company, {});
    let adopted = false;

    const period = (raw: string | undefined | null): Product["billing_period"] => (raw === "yearly" || raw === "every-year" ? "yearly" : raw === "one_time" || raw === "once" ? "one_time" : "monthly");

    if (creem && tiers.length > 0) {
      try {
        for (const tier of tiers) {
          const { product } = await creem.getProduct(tier.product_id);
          products.push({
            product_id: product.id,
            name: product.name,
            tier_name: tier.tier_name,
            billing_period: period(product.billing_period ?? tier.billing_period),
            price: fromCents(product.price),
            currency: product.currency,
            buy_url: product.product_url ?? tier.checkout_url ?? null,
            primary: false,
          });
        }
        adopted = true;
      } catch {
        // The key is not this store's: fall through to a store of our own.
        products.length = 0;
      }
    }
    if (!adopted) {
      if (!creem || tiers.length > 0) {
        if (!this.deps.createSandbox) throw new OperateError(409, "no_creem_key", "No Creem key was given for the store, and no sandbox can be made.");
        const sandbox = await this.deps.createSandbox();
        key = sandbox.apiKey;
        company.creem.store_id = sandbox.storeId;
        company.creem.claim_url = sandbox.claimUrl;
        company.creem.own_sandbox = true;
        creem = this.deps.creemFor(company, { creem_api_key: key });
      }
      if (!creem) throw new OperateError(409, "no_creem_key", "No Creem client could be made for the store.");
      const plans = tiers.length > 0 ? tiers.map((tier) => ({ tier_name: tier.tier_name, price: tier.price, billing: period(tier.billing_period) })) : [{ tier_name: "Standard", price: fallbackPrice, billing: "monthly" as const }];
      for (const plan of plans) {
        const product = await creem.createProduct({
          name: `${company.name} — ${plan.tier_name}`,
          description: company.profile.one_liner || company.name,
          price: cents(plan.price),
          currency: company.currency,
          billing_type: plan.billing === "one_time" ? "onetime" : "recurring",
          ...(plan.billing === "one_time" ? {} : { billing_period: plan.billing === "yearly" ? "every-year" : "every-month" }),
        });
        products.push({
          product_id: product.id,
          name: product.name,
          tier_name: plan.tier_name,
          billing_period: plan.billing,
          price: fromCents(product.price),
          currency: product.currency,
          buy_url: product.product_url ?? null,
          primary: false,
        });
      }
    } else {
      company.creem.store_id = request.creem?.store_id ?? null;
      company.creem.claim_url = request.creem?.claim_url ?? null;
    }
    if (!creem) throw new OperateError(409, "no_creem_key", "No Creem client could be made for the store.");
    const webhookSecret = request.creem?.webhook_secret ?? this.env.CREEM_WEBHOOK_SECRET;
    if (key || webhookSecret) {
      this.store.saveSecrets(id, { ...this.store.getSecrets(id), ...(key ? { creem_api_key: key } : {}), ...(webhookSecret ? { creem_webhook_secret: webhookSecret } : {}) });
    }

    // The pricer manages one product: the monthly plan nearest the price the founder named.
    const monthly = products.filter((product) => product.billing_period === "monthly");
    const candidates = monthly.length > 0 ? monthly : products;
    const primary = [...candidates].sort((a, b) => Math.abs(a.price - fallbackPrice) - Math.abs(b.price - fallbackPrice))[0];
    if (primary) primary.primary = true;
    company.creem.env = creem.env;
    company.creem.products = products;

    // Every price the product has had goes into the log with the time it started.
    for (const product of products) {
      const versions = (await creem.listPrices(product.product_id).catch(() => [])).sort((a, b) => a.created_at.localeCompare(b.created_at));
      const history = versions.length > 0 ? versions : [{ id: null, price: cents(product.price), created_at: at }];
      let previous: { id: string | null; price: number } | null = null;
      for (const version of history) {
        this.store.append(id, {
          kind: "own_price",
          at: version.created_at,
          agent: "system",
          source: { type: this.mode === "demo" ? "demo" : "creem_api", ref: version.id ?? product.product_id },
          dedupe_key: `price:${product.product_id}:${version.id ?? "first"}`,
          data: {
            product_id: product.product_id,
            price: fromCents(version.price),
            currency: product.currency,
            previous_price: previous ? fromCents(previous.price) : null,
            price_id: version.id,
            previous_price_id: previous?.id ?? null,
            proposal_id: null,
            by: previous ? "external" : "initial",
            subscriptions_on_older_prices: null,
          },
        });
        previous = { id: version.id, price: version.price };
      }
    }
    this.store.saveCompany(company);
  }

  // -------------------------------------------------------------------------
  // The plan: the founder's subscription to the agent team
  // -------------------------------------------------------------------------

  planView(company: Company): PlanView {
    const offer = this.deps.plan;
    const plan = company.plan ?? NO_PLAN;
    return {
      offered: Boolean(offer),
      required: Boolean(offer?.required),
      status: plan.status,
      price: offer?.price ?? null,
      currency: offer?.currency ?? null,
      checkout_url: plan.status === "pending" ? plan.checkout_url : null,
      since: plan.since,
    };
  }

  /** Stops with 402 when a plan is required and this company has none. */
  private needPlan(company: Company): void {
    if (this.deps.plan?.required && company.plan?.status !== "active") {
      throw new OperateError(402, "plan_required", "The agent team works for companies with an active plan. POST /companies/:id/plan/subscribe gives the link to pay.");
    }
  }

  /** A link where the founder pays for the plan. Asking twice while the first is unpaid returns the same link. */
  async subscribe(companyId: string): Promise<PlanView> {
    const company = this.company(companyId);
    const offer = this.deps.plan;
    if (!offer) throw new OperateError(409, "no_plan_offered", "This server sells no plan: everything runs without one.");
    await this.refreshPlan(companyId);
    if (company.plan?.status === "active" || (company.plan?.status === "pending" && company.plan.checkout_url)) return this.planView(company);
    if (!offer.productId) {
      const product = await offer.creem.createProduct({
        name: "Founder Copilot Operate",
        description: "The agent team that runs your product after launch: sales from Creem, competitors with Keenable, prices inside your limits.",
        price: cents(offer.price),
        currency: offer.currency,
        billing_type: "recurring",
        billing_period: "every-month",
      });
      offer.productId = product.id;
      offer.onProduct?.(product.id);
    }
    const checkout = await offer.creem.createCheckout(offer.productId, { requestId: companyId, metadata: { company_id: companyId }, ...(offer.successUrl ? { successUrl: offer.successUrl } : {}) });
    company.plan = { ...NO_PLAN, status: "pending", checkout_id: checkout.id, checkout_url: checkout.checkout_url, checked_at: this.now().toISOString() };
    this.store.saveCompany(company);
    return this.planView(company);
  }

  /**
   * Asks Creem where the plan stands: whether the checkout was paid, and whether the subscription it started
   * still runs. A plan that starts resumes the company's Keenable monitors; one that ends pauses them.
   */
  async refreshPlan(companyId: string): Promise<PlanView> {
    const company = this.company(companyId);
    const offer = this.deps.plan;
    const plan = company.plan;
    if (!offer || !plan || plan.status === "none") return this.planView(company);
    const before = plan.status;
    try {
      if (!plan.subscription_id && plan.checkout_id) {
        const checkout = await offer.creem.getCheckout(plan.checkout_id);
        if (checkout.status === "completed" && checkout.subscription_id) plan.subscription_id = checkout.subscription_id;
      }
      if (plan.subscription_id) {
        const { status } = await offer.creem.getSubscription(plan.subscription_id);
        plan.status = status === "active" || status === "trialing" || status === "scheduled_cancel" ? "active" : "canceled";
      }
    } catch {
      // Creem did not answer: the plan stands as it was until it does.
    }
    plan.checked_at = this.now().toISOString();
    if (plan.status !== before) {
      if (plan.status === "active") {
        plan.since = plan.checked_at;
        this.note(company, "system", "The plan is active: the agent team is on.", ["plan"]);
        if (company.settings.keenable_monitors) void setMonitors({ company, store: this.store, watch: this.deps.watch }, "resume").catch(() => undefined);
      } else if (plan.status === "canceled") {
        this.note(company, "system", `The plan ended.${offer.required ? " The agent team stops until it is renewed." : ""}`, ["plan"]);
        if (offer.required) void setMonitors({ company, store: this.store, watch: this.deps.watch }, "pause").catch(() => undefined);
      }
    }
    this.store.saveCompany(company);
    return this.planView(company);
  }

  // -------------------------------------------------------------------------
  // Checks
  // -------------------------------------------------------------------------

  private setJob(company: Company, job: JobName, status: JobState["last_status"], detail: string): void {
    company.jobs[job] = { last_run_at: this.now().toISOString(), last_status: status, detail };
  }

  private show(companyId: string, steps: Array<{ job: JobName; label: string }>, active: number, notes: Map<JobName, string>, failed?: JobName): void {
    this.progress.set(companyId, {
      title: "Checking the business",
      steps: steps.map((step, i) => ({
        label: step.label,
        state: step.job === failed ? "blocked" : i < active ? "done" : i === active ? "active" : "pending",
        ...(notes.has(step.job) ? { note: notes.get(step.job)! } : {}),
      })),
    } as ProgressView);
  }

  /**
   * One round of checks: sales from Creem, competitor prices from Keenable, then the pricing rules.
   * A new sale or a cancellation makes the round read the competitors too, even when that was not asked for:
   * a change on our side is a reason to look at theirs.
   */
  tick(companyId: string, jobs: JobName[] = ["sales", "watch", "pricing"], options: { scheduled?: boolean } = {}): Promise<TickData> {
    this.needPlan(this.company(companyId));
    return this.exclusive(companyId, async () => {
      const company = this.company(companyId);
      const wanted = new Set(jobs);
      const labels: Record<JobName, string> = {
        sales: "Check sales in Creem",
        watch: "Read competitor prices with Keenable",
        signals: "Look for news that could move this market with Keenable",
        discover: "Look for new competitors with Keenable",
        pricing: "Run the pricing rules",
        backfill: "Fill in past prices from Keenable Time Machine",
      };
      const order: JobName[] = ["sales", "watch", "signals", "discover", "pricing"];
      const steps = () => order.filter((job) => wanted.has(job)).map((job) => ({ job, label: labels[job] }));
      const notes = new Map<JobName, string>();
      const results: TickData["jobs"] = [];
      const run = async (job: JobName, task: () => Promise<string>) => {
        this.show(companyId, steps(), steps().findIndex((step) => step.job === job), notes);
        try {
          const detail = await task();
          notes.set(job, detail);
          this.setJob(company, job, "ok", detail);
          results.push({ job, status: "ok", detail });
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          notes.set(job, detail);
          this.setJob(company, job, "failed", detail);
          results.push({ job, status: "failed", detail });
        }
      };

      try {
        if (wanted.has("sales")) {
          await run("sales", async () => {
            const outcome = await syncSales({ company, store: this.store, creem: this.creem(company), now: this.now() });
            if ((outcome.new_orders > 0 || outcome.cancellations > 0) && !wanted.has("watch") && this.staleWatch(company)) {
              wanted.add("watch");
              wanted.add("pricing");
              this.note(company, "analyst", `${outcome.detail} Asking the scout to re-read competitor prices before the price is looked at again.`, ["creem-to-keenable"]);
            }
            return outcome.detail;
          });
        }
        if (wanted.has("watch")) {
          await run("watch", async () => {
            this.deps.watch.beginCheck?.();
            const monitors = await syncMonitors({ company, store: this.store, watch: this.deps.watch, now: this.now() });
            // On the scheduler's own checks the monitors do the watching: only the pages one of them flagged, or that
            // none watches, are read again. A check someone asked for reads every page.
            const only = monitors && options.scheduled ? new Set([...monitors.changed, ...monitors.unwatched, ...this.unread(company)]) : null;
            const outcome = await watchCompetitors({ company, store: this.store, usdPer: this.usdPer, watch: this.deps.watch, now: this.now(), only });
            return monitors ? `${monitors.detail} ${outcome.detail}` : outcome.detail;
          });
        }
        if (wanted.has("signals")) {
          await run("signals", async () => {
            const outcome = await watchMarket({ company, store: this.store, watch: this.deps.watch, now: this.now(), write: this.topicWriter(), rate: this.rater(), force: !options.scheduled });
            if (outcome.listed > 0) {
              const listed = (company.topics ?? []).slice(-outcome.listed).map((topic) => topic.query);
              this.note(company, "scout", `Now watching the web for ${outcome.listed} thing${outcome.listed === 1 ? "" : "s"} that could move this market: ${listed.join(" · ")}`, ["market-watch"]);
            }
            // News of a newcomer is a reason to look for new competitors in the same round.
            const entrants = outcome.found.filter((signal) => company.topics?.find((topic) => topic.topic_id === signal.topic_id)?.area === "competitors");
            if (entrants.length > 0 && !wanted.has("discover") && this.classifier()) wanted.add("discover");
            return outcome.detail;
          });
        }
        if (wanted.has("discover")) {
          await run("discover", async () => (await discoverCompetitors({ company, store: this.store, watch: this.deps.watch, now: this.now(), classify: this.classifier() })).detail);
        }
        if (wanted.has("pricing")) {
          await run("pricing", async () => (await runPricing(this.pricingContext(company))).detail);
        }
      } finally {
        this.progress.delete(companyId);
        this.store.saveCompany(company);
      }
      const data: TickData = { jobs: results };
      this.store.append(companyId, { kind: "tick", at: this.now().toISOString(), agent: "system", source: { type: "agent" }, data });
      return data;
    });
  }

  private topicWriter(): TopicWriter | null {
    if (this.deps.topics) return this.deps.topics;
    return this.deps.anthropic ? llmTopics(this.deps.anthropic, this.env.OPERATE_MODEL || this.config.model) : null;
  }

  private rater(): Rater | null {
    if (this.deps.rate) return this.deps.rate;
    return this.deps.anthropic ? llmRater(this.deps.anthropic, this.env.OPERATE_MODEL || this.config.model) : null;
  }

  private classifier(): Classifier | null {
    if (this.deps.classify) return this.deps.classify;
    return this.deps.anthropic ? llmClassifier(this.deps.anthropic, this.env.OPERATE_MODEL || this.config.model) : null;
  }

  /**
   * A webhook from Creem. It is believed only with the right signature, and it is a signal, not a source: the
   * sales are then read from Creem's API as on any other check, so a webhook can speed things up but never
   * put a sale in the log that Creem does not confirm. The same event twice is answered and ignored.
   */
  async creemWebhook(companyId: string, rawBody: Uint8Array, signature: string | null): Promise<{ received: true; duplicate: boolean; event: string | null }> {
    const company = this.company(companyId);
    const secret = this.store.getSecrets(companyId).creem_webhook_secret;
    if (!secret) throw new OperateError(409, "no_webhook_secret", "No Creem webhook secret is set for this company: send `creem.webhook_secret` when taking it on, or set CREEM_WEBHOOK_SECRET.");
    if (!verifyCreemSignature(rawBody, signature, secret)) throw new OperateError(401, "bad_signature", "The creem-signature header does not match the body.");
    let event: { id?: unknown; eventType?: unknown } = {};
    try {
      event = JSON.parse(Buffer.from(rawBody).toString("utf8")) as typeof event;
    } catch {
      throw new OperateError(400, "invalid_request", "The webhook body is not JSON.");
    }
    const eventId = typeof event.id === "string" ? event.id : null;
    const eventType = typeof event.eventType === "string" ? event.eventType : null;
    if (company.capabilities.webhooks !== "ok") {
      company.capabilities.webhooks = "ok";
      this.store.saveCompany(company);
    }
    const stored = this.store.append(companyId, {
      kind: "note",
      at: this.now().toISOString(),
      agent: "analyst",
      source: { type: "creem_webhook", ...(eventId ? { ref: eventId } : {}) },
      ...(eventId ? { dedupe_key: `evt:${eventId}` } : {}),
      data: { text: `Creem sent "${eventType ?? "an event"}". Reading sales now.`, tags: ["webhook"] },
    });
    if (!stored) return { received: true, duplicate: true, event: eventType };
    // Answer Creem at once; the check runs behind it. A sale or a cancellation makes it read the competitors too.
    void this.tick(companyId, ["sales", "pricing"]).catch(() => undefined);
    return { received: true, duplicate: false, event: eventType };
  }

  /** Tracked competitors the live reader has not read yet. */
  private unread(company: Company): string[] {
    const read = new Set(
      this.store
        .of(company.company_id, "competitor_price")
        .filter((record) => record.data.baseline)
        .map((record) => record.data.competitor_id),
    );
    return company.competitors.filter((competitor) => competitor.status === "tracked" && !read.has(competitor.competitor_id)).map((competitor) => competitor.competitor_id);
  }

  /** Pauses, resumes or deletes the company's Keenable monitors. Deleting also forgets them, so switching monitors on again makes new ones. */
  async monitors(companyId: string, action: unknown): Promise<{ action: string; affected: number }> {
    const company = this.company(companyId);
    if (action !== "pause" && action !== "resume" && action !== "delete") throw new OperateError(422, "invalid_action", 'Send an `action`: "pause", "resume" or "delete".');
    return { action, affected: await this.exclusive(companyId, () => setMonitors({ company, store: this.store, watch: this.deps.watch }, action)) };
  }

  /** True when the competitors were last read long enough ago to be worth reading again on a sale. */
  private staleWatch(company: Company): boolean {
    const last = company.jobs.watch.last_run_at;
    return !last || this.now().getTime() - Date.parse(last) > 10 * 60_000;
  }

  /** Starts the checks that are due, for every live company, every `seconds`. Demo companies are checked on request only. */
  start(seconds: number): void {
    this.stop();
    this.timer = setInterval(() => {
      for (const company of this.store.listCompanies()) {
        if (company.mode !== "live") continue;
        // A plan waiting for payment is looked up every pass; a running one every ten minutes.
        const checked = company.plan?.checked_at ? Date.parse(company.plan.checked_at) : 0;
        if (this.deps.plan && company.plan && company.plan.status !== "none" && this.now().getTime() - checked > (company.plan.status === "pending" ? 0 : 10 * 60_000)) {
          void this.refreshPlan(company.company_id).catch(() => undefined);
        }
        if (this.deps.plan?.required && company.plan?.status !== "active") continue;
        const due = this.due(company);
        if (due.length > 0) void this.tick(company.company_id, [...due, "pricing"], { scheduled: true }).catch(() => undefined);
      }
    }, seconds * 1000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  due(company: Company): JobName[] {
    const now = this.now().getTime();
    const overdue = (job: JobName, minutes: number) => {
      const last = company.jobs[job]?.last_run_at;
      return !last || now - Date.parse(last) >= minutes * 60_000;
    };
    return [
      ...(overdue("sales", company.settings.sales_interval_minutes) ? (["sales"] as const) : []),
      ...(overdue("watch", company.settings.watch_interval_minutes) ? (["watch"] as const) : []),
      // The market watch: reading what the monitors found is free, and a topic without one is searched once a day.
      ...(overdue("signals", 6 * 60) ? (["signals"] as const) : []),
      // New competitors are looked for once a day.
      ...(this.classifier() && overdue("discover", 24 * 60) ? (["discover"] as const) : []),
    ];
  }

  // -------------------------------------------------------------------------
  // Prices
  // -------------------------------------------------------------------------

  private mergeSettings(current: Settings, patch: unknown): Settings {
    const parsed = SettingsPatchSchema.parse(patch);
    const merged = SettingsSchema.parse({ ...current, ...parsed, guardrails: { ...current.guardrails, ...(parsed.guardrails ?? {}) } });
    const { min_price, max_price } = merged.guardrails;
    if (merged.pricing_mode === "auto" && (min_price === null || max_price === null)) {
      throw new OperateError(422, "auto_needs_limits", "Automatic pricing needs both a minimum and a maximum price: set guardrails.min_price and guardrails.max_price.");
    }
    if (min_price !== null && max_price !== null && min_price > max_price) {
      throw new OperateError(422, "invalid_settings", "The minimum price is above the maximum price.");
    }
    return merged;
  }

  updateSettings(companyId: string, patch: unknown): Company {
    const company = this.company(companyId);
    const before = company.settings.pricing_mode;
    const monitored = company.settings.keenable_monitors;
    company.settings = this.mergeSettings(company.settings, patch);
    this.store.saveCompany(company);
    if (monitored !== company.settings.keenable_monitors) {
      // Monitors are standing jobs on the Keenable account: switched off here, they are paused there.
      void this.exclusive(companyId, () => setMonitors({ company, store: this.store, watch: this.deps.watch }, company.settings.keenable_monitors ? "resume" : "pause")).catch(() => undefined);
      this.note(company, "founder", `Keenable monitors switched ${company.settings.keenable_monitors ? "on" : "off"}.`, ["settings"]);
    }
    if (before !== company.settings.pricing_mode) {
      this.note(company, "founder", `Pricing mode set to "${company.settings.pricing_mode}".`, ["settings"]);
    }
    return company;
  }

  /** Runs the pricing rules now. */
  evaluate(companyId: string) {
    this.company(companyId);
    return this.exclusive(companyId, async () => {
      const company = this.company(companyId);
      const outcome = await runPricing(this.pricingContext(company));
      this.setJob(company, "pricing", "ok", outcome.detail);
      this.store.saveCompany(company);
      return outcome;
    });
  }

  proposals(companyId: string): Proposal[] {
    this.company(companyId);
    return proposalsOf(this.store.records(companyId));
  }

  /** The founder's answer to a proposal: approve applies it in Creem, revert puts the old price back. */
  decide(companyId: string, proposalId: string, action: "approve" | "reject" | "revert"): Promise<Proposal> {
    this.company(companyId);
    return this.exclusive(companyId, async () => {
      const company = this.company(companyId);
      const proposal = proposalsOf(this.store.records(companyId)).find((p) => p.proposal_id === proposalId);
      if (!proposal) throw new OperateError(404, "no_such_proposal", `There is no proposal "${proposalId}".`);
      const ctx = this.pricingContext(company);
      try {
        if (action === "reject") return rejectProposal(ctx, proposal);
        if (action === "revert") return await revertProposal(ctx, proposal);
        if (proposal.status !== "proposed") throw new PricingError(`This proposal is ${proposal.status}; only an open one can be approved.`);
        return await applyProposal(ctx, proposal, "founder");
      } catch (error) {
        if (error instanceof PricingError) throw new OperateError(409, "proposal_state", error.message);
        throw error;
      }
    });
  }

  /**
   * The founder sets the price by hand. It goes the same way as any change (a proposal, a Creem price version),
   * and the place the price holds against the market becomes the one the rules keep from now on.
   */
  setPrice(companyId: string, price: number, reason = "Set by the founder."): Promise<Proposal> {
    this.company(companyId);
    return this.exclusive(companyId, async () => {
      const company = this.company(companyId);
      const product = company.creem.products.find((p) => p.primary);
      if (!product) throw new OperateError(409, "no_product", "The company has no product to price.");
      if (!(price >= 1)) throw new OperateError(422, "invalid_price", "Creem takes prices of 1.00 and up.");
      if (price === product.price) throw new OperateError(409, "same_price", `The price already is ${price}.`);
      const ctx = this.pricingContext(company);
      const market = marketOf(company, competitorStates(this.store.records(companyId)), this.viewOptions);
      const metrics = { floor: floorWithFees(company.unit_cost, company.settings.target_margin), market, target: null, orders_per_day_recent: null, orders_per_day_before: null };
      const proposal = await applyProposal(ctx, propose(ctx, product, price, { rules: [{ rule: "manual", reason, sources: [] }], metrics, guardrails_applied: [] }), "founder");
      if (proposal.status === "applied" && market) {
        company.settings.position_pct = Math.max(-0.9, Math.min(2, round2((price - market.median) / market.median)));
        this.store.saveCompany(company);
      }
      return proposal;
    });
  }

  /**
   * A price put in front of the founder by the operator. It is a proposal like any other, and it always waits:
   * the chat never changes a price, whatever the pricing mode.
   */
  suggestPrice(companyId: string, price: number, reason: string): Promise<Proposal> {
    this.company(companyId);
    return this.exclusive(companyId, async () => {
      const company = this.company(companyId);
      const product = company.creem.products.find((p) => p.primary);
      if (!product) throw new OperateError(409, "no_product", "The company has no product to price.");
      const asked = round2(price);
      const floor = floorWithFees(company.unit_cost, company.settings.target_margin);
      const { min_price, max_price } = company.settings.guardrails;
      if (!(asked >= 1)) throw new OperateError(422, "invalid_price", "Creem takes prices of 1.00 and up.");
      if (asked === product.price) throw new OperateError(409, "same_price", `The price already is ${asked}.`);
      if (floor !== null && asked < floor) throw new OperateError(422, "outside_limits", `${asked} is under the cost floor of ${floor}.`);
      if (min_price !== null && asked < min_price) throw new OperateError(422, "outside_limits", `${asked} is under the founder's minimum of ${min_price}.`);
      if (max_price !== null && asked > max_price) throw new OperateError(422, "outside_limits", `${asked} is over the founder's maximum of ${max_price}.`);
      const ctx = this.pricingContext(company);
      const market = marketOf(company, competitorStates(this.store.records(companyId)), this.viewOptions);
      const metrics = { floor, market, target: market ? round2(market.median * (1 + company.settings.position_pct)) : null, orders_per_day_recent: null, orders_per_day_before: null };
      return propose(ctx, product, asked, { rules: [{ rule: "manual", reason: `Suggested by the operator: ${reason.trim().slice(0, 600)}`, sources: [] }], metrics, guardrails_applied: [] });
    });
  }

  /** A question to the operator. Needs a model; the tools it uses work on this company only. */
  async ask(companyId: string, body: { question?: unknown; history?: unknown }): Promise<AskResult> {
    this.needPlan(this.company(companyId));
    if (typeof body.question !== "string" || !body.question.trim()) throw new OperateError(422, "invalid_question", "Send a `question`.");
    if (!this.deps.anthropic) throw new OperateError(503, "no_llm", "The operator needs ANTHROPIC_API_KEY where the Operate server runs.");
    const history: ChatTurn[] = Array.isArray(body.history)
      ? body.history.flatMap((turn: unknown) => {
          const { role, content } = (turn ?? {}) as { role?: unknown; content?: unknown };
          return (role === "user" || role === "assistant") && typeof content === "string" && content.trim() ? [{ role, content }] : [];
        })
      : [];
    return askOperator(this.deps.anthropic, { model: this.env.OPERATE_MODEL || this.config.model }, this, companyId, body.question.trim().slice(0, 4000), history);
  }

  // -------------------------------------------------------------------------
  // What the dashboard reads
  // -------------------------------------------------------------------------

  /** The company now, or frozen at `at`. */
  snapshot(companyId: string, at?: Date): OperateSnapshot {
    const company = this.company(companyId);
    const moment = at ?? this.now();
    const records = at ? this.store.records(companyId, { until: at.toISOString() }) : this.store.records(companyId);
    return buildSnapshot(company, records, moment, { ...this.viewOptions, frozen: at !== undefined, progress: at ? null : (this.progress.get(companyId) ?? null), plan: this.planView(company) });
  }

  timeline(companyId: string, from?: Date, to?: Date): TimelineSeries {
    const company = this.company(companyId);
    const end = to ?? this.now();
    const records = this.store.records(companyId, { until: end.toISOString() });
    const first = records.find((record) => record.kind !== "competitor_price" || record.source.type !== "keenable_time_machine");
    const start = from ?? new Date(Math.max(Date.parse(first?.at ?? end.toISOString()), end.getTime() - 90 * DAY_MS));
    return buildTimeline(company, records, start, end, this.viewOptions);
  }

  sales(companyId: string, from?: Date, to?: Date): SalesReport {
    const company = this.company(companyId);
    const end = to ?? this.now();
    return buildSalesReport(company, this.store.records(companyId, { until: end.toISOString() }), from ?? new Date(end.getTime() - 30 * DAY_MS), end, end);
  }

  impact(companyId: string, windowDays = 7): ImpactReport {
    const company = this.company(companyId);
    return buildImpact(company, this.store.records(companyId), this.now(), Math.max(1, Math.min(windowDays, 60)), this.viewOptions);
  }

  /** The log itself: the memory the agents and the other blocks share. Newest first. */
  memory(companyId: string, filter: { kinds?: string[]; since?: string; until?: string; limit?: number } = {}): TimelineRecord[] {
    this.company(companyId);
    const kinds = filter.kinds?.filter((kind): kind is RecordKind => (RECORD_KINDS as string[]).includes(kind));
    const records = this.store.records(companyId, {
      ...(kinds && kinds.length > 0 ? { kinds } : {}),
      ...(filter.since ? { since: filter.since } : {}),
      ...(filter.until ? { until: filter.until } : {}),
    });
    return records.slice(-Math.max(1, Math.min(filter.limit ?? 200, 2000))).reverse();
  }

  private note(company: Company, agent: TimelineRecord["agent"], text: string, tags: string[] = [], url?: string) {
    return this.store.append(company.company_id, {
      kind: "note",
      at: this.now().toISOString(),
      agent,
      source: { type: agent === "founder" ? "founder" : "agent", ...(url ? { url } : {}) },
      data: { text, tags },
    });
  }

  addNote(companyId: string, body: { text?: unknown; tags?: unknown; agent?: unknown; url?: unknown }) {
    const company = this.company(companyId);
    if (typeof body.text !== "string" || !body.text.trim()) throw new OperateError(422, "invalid_note", "Send a `text`.");
    const agent = body.agent === "operator" || body.agent === "scout" || body.agent === "analyst" || body.agent === "pricer" ? body.agent : "founder";
    const tags = Array.isArray(body.tags) ? body.tags.filter((tag): tag is string => typeof tag === "string").slice(0, 10) : [];
    return this.note(company, agent, body.text.trim().slice(0, 4000), tags, typeof body.url === "string" ? body.url : undefined);
  }

  /** Adds a competitor to watch, or stops or resumes watching one. */
  // -------------------------------------------------------------------------
  // The market watch
  // -------------------------------------------------------------------------

  /**
   * The list of what the scout watches the web for. `add` puts the founder's own topic on it, `remove`, `pause`
   * and `resume` act on one, and `suggest` has the model propose more for this market.
   */
  topics(companyId: string, body: { action?: unknown; topic_id?: unknown; query?: unknown; area?: unknown; why?: unknown }): Promise<Company> {
    this.company(companyId);
    return this.exclusive(companyId, async () => {
      const company = this.company(companyId);
      const list = (company.topics ??= []);
      const monitors = { company, store: this.store, watch: this.deps.watch };
      if (body.action === "add") {
        if (list.filter((topic) => topic.status === "active").length >= MAX_TOPICS) throw new OperateError(422, "too_many_topics", `At most ${MAX_TOPICS} things are watched at once. Remove or pause one first.`);
        const topic = newTopic(company, { query: body.query, area: body.area, why: body.why }, "founder", this.now());
        if (!topic) throw new OperateError(422, "invalid_topic", "Send a `query`: one plain sentence of at least 8 characters that is not on the list yet.");
        list.push(topic);
        this.note(company, "founder", `Added to what the scout watches: ${topic.query}`, ["market-watch"]);
      } else if (body.action === "suggest") {
        const write = this.topicWriter();
        if (!write) throw new OperateError(503, "no_llm", "Writing the list for this market needs ANTHROPIC_API_KEY. Topics can still be added by hand.");
        const added = await suggestTopics({ company, write, now: this.now() });
        company.topics_listed_at = this.now().toISOString();
        this.note(company, "scout", added > 0 ? `Added ${added} more thing${added === 1 ? "" : "s"} to watch for this market.` : "Found nothing more worth watching for this market.", ["market-watch"]);
      } else if (body.action === "remove" || body.action === "pause" || body.action === "resume") {
        const topic = list.find((entry) => entry.topic_id === body.topic_id);
        if (!topic) throw new OperateError(404, "no_such_topic", `There is no topic "${String(body.topic_id)}".`);
        if (body.action === "resume" && topic.status !== "active" && list.filter((entry) => entry.status === "active").length >= MAX_TOPICS) {
          throw new OperateError(422, "too_many_topics", `At most ${MAX_TOPICS} things are watched at once. Remove or pause one first.`);
        }
        if (topic.monitor_id) await setMonitors(monitors, body.action === "remove" ? "delete" : body.action, [topic.monitor_id]).catch(() => 0);
        if (body.action === "remove") list.splice(list.indexOf(topic), 1);
        else topic.status = body.action === "pause" ? "paused" : "active";
      } else {
        throw new OperateError(422, "invalid_action", 'Send an `action`: "add", "remove", "pause", "resume" or "suggest".');
      }
      this.store.saveCompany(company);
      return company;
    });
  }

  /** What the market watch found, newest first, with the list it was found under. */
  signals(companyId: string, filter: { topic_id?: string; area?: string; since?: string; limit?: number } = {}): SignalsReport {
    return buildSignals(this.company(companyId), this.store.records(companyId), { ...filter, limit: Math.max(1, Math.min(filter.limit || 100, 500)) });
  }

  /** What the log shows followed earlier events on a topic, or in an area: a precedent, not a forecast. */
  precedents(companyId: string, filter: { topic_id?: string | null; area?: string | null; window_days?: number }): PrecedentReport {
    const company = this.company(companyId);
    if (filter.topic_id && !company.topics?.some((topic) => topic.topic_id === filter.topic_id)) throw new OperateError(404, "no_such_topic", `There is no topic "${filter.topic_id}".`);
    const area = (WATCH_AREAS as readonly string[]).includes(filter.area ?? "") ? (filter.area as WatchArea) : null;
    if (filter.area && !area) throw new OperateError(422, "invalid_area", `\`area\` is one of: ${WATCH_AREAS.join(", ")}.`);
    const windowDays = Math.max(3, Math.min(Math.round(filter.window_days || 14), 60));
    return buildPrecedents(company, this.store.records(companyId), this.now(), { topic_id: filter.topic_id ?? null, area, windowDays }, this.viewOptions);
  }

  competitors(companyId: string, body: { action?: unknown; competitor_id?: unknown; name?: unknown; url?: unknown; pricing_url?: unknown; watched_tier?: unknown; overlap?: unknown }): Company {
    const company = this.company(companyId);
    const at = this.now().toISOString();
    if (body.action === "add") {
      if (typeof body.name !== "string" || typeof body.url !== "string") throw new OperateError(422, "invalid_competitor", "Send a `name` and a `url`.");
      const competitorId = slug(siteOf(body.url) ?? body.name);
      if (company.competitors.some((competitor) => competitor.competitor_id === competitorId)) throw new OperateError(409, "known_competitor", `${body.name} is already on the list.`);
      const overlap = body.overlap === "adjacent" || body.overlap === "substitute" ? body.overlap : "direct";
      company.competitors.push({
        competitor_id: competitorId,
        name: body.name,
        url: body.url,
        pricing_url: typeof body.pricing_url === "string" ? body.pricing_url : null,
        watched_tier: typeof body.watched_tier === "string" ? body.watched_tier : null,
        overlap,
        status: "tracked",
        added_at: at,
        added_by: "founder",
        failures: 0,
        last_checked_at: null,
      });
      this.store.append(companyId, {
        kind: "competitor_appeared",
        at,
        agent: "founder",
        source: { type: "founder", url: body.url },
        data: { competitor_id: competitorId, name: body.name, url: body.url, reason: "Added by the founder." },
      });
    } else if (body.action === "untrack" || body.action === "track") {
      const competitor = company.competitors.find((c) => c.competitor_id === body.competitor_id);
      if (!competitor) throw new OperateError(404, "no_such_competitor", "There is no competitor with that id.");
      competitor.status = body.action === "track" ? "tracked" : "untracked";
      competitor.failures = 0;
      if (competitor.monitor_id) void setMonitors({ company, store: this.store, watch: this.deps.watch }, body.action === "track" ? "resume" : "pause", [competitor.monitor_id]).catch(() => undefined);
    } else {
      throw new OperateError(422, "invalid_action", 'Send an `action`: "add", "track" or "untrack".');
    }
    this.store.saveCompany(company);
    return company;
  }

  // -------------------------------------------------------------------------
  // Keenable Time Machine
  // -------------------------------------------------------------------------

  /**
   * Fills in the competitors' past prices from Keenable Time Machine: for each pricing page, a handful of its
   * past copies spread over `months`, each read for its plans and checked against the copy's own text.
   */
  backfill(companyId: string, options: { months?: number; points?: number } = {}): Promise<BackfillReport> {
    this.needPlan(this.company(companyId));
    return this.exclusive(companyId, async () => {
      const company = this.company(companyId);
      const report: BackfillReport = { schema_version: "operate-backfill/v1", company_id: companyId, status: "done", message: "", pages: [], readings_added: 0, fetches: 0 };
      const model = this.env.OPERATE_MODEL || this.config.model;
      const extract = this.deps.extract ?? (this.deps.anthropic ? (text: string) => extractPlans(this.deps.anthropic!, model, text) : null);
      const finish = (status: BackfillReport["status"], message: string) => {
        report.status = status;
        report.message = message;
        this.setJob(company, "backfill", status === "done" ? "ok" : status === "failed" ? "failed" : "skipped", message);
        this.store.saveCompany(company);
        return report;
      };
      if (!extract) return finish("no_llm", "Reading plans out of past copies needs ANTHROPIC_API_KEY.");

      const now = this.now();
      const from = new Date(now.getTime() - Math.max(1, Math.min(options.months ?? 18, 60)) * 30 * DAY_MS);
      const points = Math.max(1, Math.min(options.points ?? 6, 24));
      const budget = Number(this.env.OPERATE_TM_MAX_FETCHES) > 0 ? Number(this.env.OPERATE_TM_MAX_FETCHES) : 40;
      const targets = company.competitors.filter((competitor) => competitor.status === "tracked" && competitor.pricing_url && competitor.watched_tier);
      const alreadyRead = new Set(company.time_machine_read ?? []);

      for (const competitor of targets) {
        const url = competitor.pricing_url!;
        const versions = await this.deps.watch.versions(url, from, now);
        if (!versions.ok) {
          if (versions.reason === "gated" || versions.reason === "no_key") {
            company.capabilities.time_machine = "gated";
            return finish("gated", versions.message);
          }
          report.pages.push({ competitor_id: competitor.competitor_id, url, captures: 0, read: 0, with_prices: 0, gaps: 0 });
          continue;
        }
        company.capabilities.time_machine = "ok";
        const page = { competitor_id: competitor.competitor_id, url, captures: versions.value.length, read: 0, with_prices: 0, gaps: 0 };
        report.pages.push(page);
        // Spread the copies read evenly over the ones there are.
        const all = versions.value;
        const chosen = all.length <= points ? all : Array.from({ length: points }, (_, i) => all[Math.round((i * (all.length - 1)) / (points - 1))]!);
        for (const acquiredAt of [...new Set(chosen)]) {
          const key = `tm:${url}@${acquiredAt}`;
          if (alreadyRead.has(key) || this.store.has(companyId, key) || report.fetches >= budget) continue;
          report.fetches += 1;
          const copy = await this.deps.watch.pageAt(url, acquiredAt);
          if (!copy.ok) {
            // The call itself failed: worth trying again another time.
            page.gaps += 1;
            continue;
          }
          // Whatever the copy holds, it will hold the same next time.
          alreadyRead.add(key);
          company.time_machine_read = [...alreadyRead];
          if (copy.value.status !== "ok" || !copy.value.content) {
            page.gaps += 1;
            continue;
          }
          page.read += 1;
          let tiers: TierReading[] = [];
          try {
            // A copy with no price figure in it is not worth a model call.
            if (extractPricePassages(cleanMarkdown(copy.value.content), 6000).figures > 0) tiers = await extract(copy.value.content);
          } catch {
            // One copy the model could not read is a gap, not a failed backfill.
          }
          if (watchedPrice(competitor.watched_tier, tiers, company.currency, this.usdPer) === null) {
            // Old copies of pages that build their prices in the browser often have no figures in them.
            page.gaps += 1;
            continue;
          }
          const { stored } = ingestReading({ company, store: this.store, usdPer: this.usdPer }, competitor, {
            tiers,
            page_url: url,
            at: copy.value.acquired_at ?? acquiredAt,
            source: { type: this.mode === "demo" ? "demo" : "keenable_time_machine", url, ref: acquiredAt },
            agent: "scout",
            dedupe_key: key,
            announce: false,
          });
          page.with_prices += 1;
          if (stored) report.readings_added += 1;
        }
      }
      const pages = report.pages.length;
      const gaps = report.pages.reduce((sum, page) => sum + page.gaps, 0);
      if (report.readings_added > 0) {
        this.note(company, "scout", `Filled in ${report.readings_added} past price reading(s) for ${pages} competitor page(s) from Keenable Time Machine.`, ["time-machine"]);
      }
      return finish("done", `Read ${report.fetches} past copies of ${pages} pricing page(s): ${report.readings_added} new price reading(s), ${gaps} without usable prices.`);
    });
  }

  // -------------------------------------------------------------------------
  // Keenable as a search engine
  // -------------------------------------------------------------------------

  async search(body: { query?: unknown; site?: unknown; published_after?: unknown; as_of?: unknown; max_results?: unknown; read?: unknown; question?: unknown; company_id?: unknown }): Promise<SearchResponse> {
    if (typeof body.query !== "string" || !body.query.trim()) throw new OperateError(422, "invalid_search", "Send a `query`.");
    const query = body.query.trim();
    const maxResults = typeof body.max_results === "number" ? Math.max(1, Math.min(body.max_results, 20)) : 8;
    const asOf = typeof body.as_of === "string" && body.as_of ? new Date(body.as_of) : null;
    if (asOf && Number.isNaN(asOf.getTime())) throw new OperateError(422, "invalid_search", "`as_of` is not a date.");

    const found = asOf
      ? await this.deps.watch.searchAt(query, asOf.toISOString(), { maxResults })
      : await this.deps.watch.search(query, {
          maxResults,
          ...(typeof body.site === "string" && body.site ? { site: body.site } : {}),
          ...(typeof body.published_after === "string" && body.published_after ? { publishedAfter: body.published_after } : {}),
        });
    if (!found.ok) {
      const status = found.reason === "gated" ? 403 : found.reason === "rate_limit" ? 429 : 502;
      throw new OperateError(status, `keenable_${found.reason}`, found.message);
    }
    const response: SearchResponse = {
      schema_version: "operate-search/v1",
      query,
      as_of: asOf?.toISOString() ?? null,
      results: found.value.map((hit) => ({ title: hit.title, url: hit.url, snippet: hit.snippet, published_at: hit.publishedAt ?? null })),
      pages: [],
    };

    // The top pages read for a question, each answer checked against the page's own text by block B's reader.
    const read = typeof body.read === "number" ? Math.max(0, Math.min(body.read, 5)) : 0;
    if (read > 0 && !asOf && this.mode === "live" && response.results.length > 0) {
      const question = typeof body.question === "string" && body.question.trim() ? body.question.trim() : query;
      try {
        // Block B's reader, loaded only here: the rest of Operate runs without block B's research code.
        const { ResearchSession, createKeenable } = await import("../session");
        const session = new ResearchSession(createKeenable(this.env), { ...this.config.keenable, budget: read + 1 });
        const pages = await session.read(response.results.slice(0, read).map((hit) => hit.url), question);
        response.pages = pages.map((page) => ({ url: page.url ?? page.requestedUrl, title: page.title ?? null, answer: page.content ?? null, checked: page.checked ?? false, error: page.error ?? null }));
      } catch (error) {
        response.pages = [{ url: response.results[0]!.url, title: null, answer: null, checked: false, error: error instanceof Error ? error.message : String(error) }];
      }
    }

    if (typeof body.company_id === "string" && this.store.getCompany(body.company_id)) {
      const top = response.results.slice(0, 3).map((hit) => `${hit.title} (${hit.url})`).join("; ");
      this.store.append(body.company_id, {
        kind: "note",
        at: this.now().toISOString(),
        agent: "operator",
        source: { type: "keenable_search", ...(response.results[0] ? { url: response.results[0].url } : {}) },
        data: { text: `Searched "${query}"${asOf ? ` as of ${asOf.toISOString().slice(0, 10)}` : ""}: ${response.results.length} result(s). ${top}`, tags: ["search"] },
      });
    }
    return response;
  }

  /** The market figures for a company right now. Used by the smoke script and the tests. */
  market(companyId: string) {
    const company = this.company(companyId);
    const states = competitorStates(this.store.records(companyId));
    const values = [...states.values()].flatMap((state) => (state.comparable?.data.watched_price ? [state.comparable.data.watched_price] : []));
    return { market: marketOf(company, states, this.viewOptions), all: marketPrices(values, 1) };
  }
}
