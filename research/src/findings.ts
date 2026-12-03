import { z } from "zod";
import { defaultConfig, type ResearchConfig } from "./config";
import {
  BILLING_PERIODS,
  CUSTOMER_COUNT_KINDS,
  CUSTOMER_COUNT_MATCHES,
  PRICING_MODELS,
  PUBLISHERS,
  SIGNAL_KINDS,
  STANCES,
  type Competitor,
  type Coverage,
  type CustomerCount,
  type CustomerSize,
  type EvidenceClass,
  type MarketReport,
  type MarketSize,
  type OffersDifference,
  type OpenQuestion,
  type Signal,
} from "./contracts";
import { annotateSignals, criteriaCounts, gradeEvidence, type ClassEvidence } from "./evidence";
import { hostOf, siteOf, type EvidenceBasis, type EvidenceLedger } from "./ledger";
import { containsQuote, mentionsNumber, quoteStatesAmount } from "./prices";

/**
 * What the research loop has recorded so far. Every record is checked against
 * the evidence ledger when it is made, so nothing unsourced gets in.
 */

// Tool inputs. These schemas are sent to the model as the record tools' parameters.

export const CompetitorInputSchema = z.object({
  name: z.string().describe("Company or product name"),
  url: z.string().describe("Their homepage"),
  positioning: z.string().describe("One line: what they sell and to whom"),
  role: z
    .enum(["product", "substitute"])
    .optional()
    .describe(
      'product: something sold for this problem, the default. substitute: what customers use instead of such a product, when it has a site of its own, such as a spreadsheet tool. ' +
        "A habit with no vendor behind it, such as a group chat or a paper rota, is recorded with record_signal as a substitute instead.",
    ),
  target_customer: z.string().optional().describe("Who they sell to, if the source says"),
  pricing: z
    .object({
      model: z
        .enum(PRICING_MODELS)
        .describe('"custom" when pricing is sales-quoted. Leave `pricing` out entirely when it was not found.'),
      tiers: z
        .array(
          z.object({
            name: z
              .string()
              .describe('Plan name. Add "(billed annually)" or "(billed monthly)" when the page shows both prices'),
            price: z.number().nullable().describe("The number on the page; null if the tier has no public price"),
            currency: z.string().nullable().describe("ISO code such as USD or EUR"),
            billing_period: z
              .enum(BILLING_PERIODS)
              .describe('The period the stated price covers: "$39.99 a month, billed annually" is monthly at 39.99'),
            unit: z.string().nullable().describe('What the price is per, kept short: "per user", "per location", "per account"'),
            notes: z
              .string()
              .nullable()
              .optional()
              .describe("Anything else the page states about this price: minimum spend, taxes, employee limit"),
            minimum_units: z
              .number()
              .nullable()
              .optional()
              .describe('The fewest units the plan is billed for, when the page states one: 5 for "minimum 5 users". Leave out otherwise.'),
            base_fee: z
              .number()
              .nullable()
              .optional()
              .describe("A flat fee the page charges per billing period on top of the per-unit price, in the same currency. Leave out otherwise."),
          }),
        )
        .describe("One entry per plan, as the page states it. Empty for sales-quoted pricing."),
      source: z.string().describe("URL of the page the prices were read from"),
    })
    .optional(),
  offers_difference: z
    .object({
      answer: z
        .enum(["yes", "partly", "no"])
        .describe(
          "yes: its pages show it already offers all of what the founder names as the idea's difference. " +
            "partly: its pages show it offers part of it and not the rest, such as the same way of charging without the promise that goes with it. " +
            "no: its pages describe the product and show none of it.",
        ),
      quote: z
        .string()
        .nullable()
        .describe("For yes and partly: the page's own words that show it, copied exactly, under 300 characters. null for no."),
      covers: z
        .string()
        .nullable()
        .optional()
        .describe("For partly: the part of the difference it offers, in a few words. Only what it offers, not what it lacks. Leave out otherwise."),
      source: z.string().describe("URL of the page"),
    })
    .optional()
    .describe("Leave out until you have found out. Recording the competitor again later adds it."),
  sources: z.array(z.string()).describe("URLs returned by web_search or read_pages that support this record"),
});
export type CompetitorInput = z.infer<typeof CompetitorInputSchema>;

export const MarketSizeInputSchema = z.object({
  metric: z.enum(["TAM", "SAM", "SOM"]),
  value: z.number().describe("The figure in whole currency units, e.g. 4200000000 for $4.2B"),
  currency: z.string().describe("ISO code such as USD"),
  year: z.number().int().describe("The year the figure refers to"),
  scope: z.string().describe("Which market the figure covers, in the source's own terms"),
  source: z.string().describe("URL the figure was read from"),
  quote: z
    .string()
    .describe("The page's own words stating the figure in digits, copied exactly. Under 300 characters."),
});
export type MarketSizeInput = z.infer<typeof MarketSizeInputSchema>;

export const CustomerCountInputSchema = z.object({
  segment: z.string().describe('What is counted, in the source\'s own terms, e.g. "café enterprises"'),
  match: z
    .enum(CUSTOMER_COUNT_MATCHES)
    .describe(
      "target_segment: the source counts the founder's kind of customer, even when it does not separate them by size or ownership. " +
        "broader: it also counts other kinds, such as all restaurants, or cafés together with bars. narrower: it counts only part of the target.",
    ),
  geography: z.string().describe("One geography per record, named as in the idea profile when it is one of the founder's"),
  count: z.number().describe("The number as the source states it"),
  year: z.number().int().nullable().describe("The year the count refers to; null if the source does not say"),
  kind: z
    .enum(CUSTOMER_COUNT_KINDS)
    .describe("official_statistic: a statistics office. industry_body: a trade association. commercial_directory: a contact database or listing site. estimate: anything else."),
  source: z.string().describe("URL the count was read from"),
  quote: z.string().describe("The page's own words stating the count in digits, copied exactly. Under 300 characters."),
});
export type CustomerCountInput = z.infer<typeof CustomerCountInputSchema>;

export const CustomerSizeInputSchema = z.object({
  what: z.string().describe('What is counted, in the source\'s own terms, e.g. "employees per café enterprise" or "staff on the rota of a small restaurant"'),
  geography: z.string().describe("The geography the figure is for, named as in the idea profile when it is one of the founder's"),
  people: z.number().describe("The typical number of people, as the source states it: its average or median, or the one figure it gives"),
  low: z.number().nullable().describe("The low end of the range the source gives; null when it gives none"),
  high: z.number().nullable().describe("The high end of the range the source gives; null when it gives none"),
  kind: z
    .enum(CUSTOMER_COUNT_KINDS)
    .describe("official_statistic: a statistics office. industry_body: a trade association. commercial_directory: a contact database or listing site. estimate: anything else, such as a vendor's article."),
  source: z.string().describe("URL the figure was read from"),
  quote: z.string().describe("The page's own words stating the typical number in digits, copied exactly. Under 300 characters."),
});
export type CustomerSizeInput = z.infer<typeof CustomerSizeInputSchema>;

export const SignalInputSchema = z.object({
  kind: z
    .enum(SIGNAL_KINDS)
    .describe(
      "What the fact is evidence of. pain: a target customer describing the problem or what the current way of doing it costs them. " +
        "competitor_weakness: a customer or reviewer saying what a competitor lacks or charges too much for. " +
        "payment: someone other than a vendor saying what a customer pays or would pay for this. " +
        "traction: a competitor's customers, revenue or funding, as the competitor or the press states it. " +
        "substitute: how customers do the job without such a product, such as a group chat, a spreadsheet or paper. " +
        "distribution: how these customers find and buy this kind of product. regulation: a rule in a target country that bears on the product. " +
        "category: what buyers and publishers call this kind of product. failure: a similar product that shut down or gave up on this customer, and why. " +
        "trend: where demand is heading. other: anything else that bears on the decision.",
    ),
  claim: z.string().describe("The fact in one sentence, saying who says it"),
  subject: z
    .string()
    .nullable()
    .describe("The competitor or the substitute the fact is about, named as recorded; null when it is about the customers or the market in general"),
  claims: z
    .array(z.object({ id: z.string().describe('Id of a claim in the brief, such as "C2"'), stance: z.enum(STANCES) }))
    .describe("The claims of the brief this fact bears on, and whether it supports or contradicts each. Empty when it bears on none."),
  publisher: z
    .enum(PUBLISHERS)
    .describe(
      "Who published the page. official: a statistics office, a regulator or a law. industry_body: a trade association. review_site: a site where buyers review products. " +
        "buyer_or_user: a customer speaking for themselves, in a forum, a community or an interview. media: press, analysts and independent blogs. " +
        "vendor: any company selling in this market, including its blog and its case studies. directory: a listing or comparison site. other: none of these.",
    ),
  source: z.string().describe("URL the claim was read from"),
  quote: z.string().describe("The page's own words behind the claim, copied exactly. Under 300 characters."),
});
export type SignalInput = z.infer<typeof SignalInputSchema>;
/** What a signal needs at the least; the rest sorts it and ties it to the claims. */
export type SignalRecord = Pick<SignalInput, "claim" | "source" | "quote"> & Partial<Omit<SignalInput, "claim" | "source" | "quote">>;

export type RecordResult = { ok: true; message: string } | { ok: false; message: string };

function reject(invalid: string[]): RecordResult {
  return {
    ok: false,
    message:
      `Rejected: these URLs were not returned by web_search, read_pages or read_prices in this run: ${invalid.join(", ")}. ` +
      "Cite only URLs you were given, or read the page first.",
  };
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The same sentence, whatever its case, punctuation and spacing. */
const wording = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const sameWording = (a: string, b: string) => wording(a) === wording(b);

export class Findings {
  readonly competitors: Competitor[] = [];
  readonly marketSize: MarketSize[] = [];
  readonly customerCounts: CustomerCount[] = [];
  readonly signals: Signal[] = [];
  readonly customerSizes: CustomerSize[] = [];
  readonly unknowns: string[] = [];
  /** `unknowns` as a queue: what was looked for and not found, and whether another search could still find it. */
  readonly openQuestions: OpenQuestion[] = [];
  /** Searches the program made for products that already offer the founder's difference. Set by the research engine. */
  differenceSearches = 0;
  /** The ids of the plan's claims. A signal can only be tied to one of these. Empty until the plan sets them. */
  private claimIds = new Set<string>();
  private questionsNoted = 0;
  spaceEmptyReason: string | undefined;
  /** What the founder names as the idea's difference, from the plan. When set, the status line counts the competitors checked for it. */
  statedDifference: string | null = null;

  constructor(
    private readonly ledger: EvidenceLedger,
    private readonly criteria: ResearchConfig["coverage"],
    /** The founder's target geographies, for telling the model which ones still lack a customer count. */
    private readonly geographies: string[] = [],
    /** The founder's own product, by name and by website (see `siteOf`): never recorded as a competitor. */
    private readonly own: { names: string[]; sites: string[] } = { names: [], sites: [] },
    /** How the evidence is graded. */
    private readonly grading: ResearchConfig["evidence"] = defaultConfig.evidence,
  ) {}

  private isOwnProduct(input: CompetitorInput): boolean {
    const site = siteOf(input.url);
    return this.own.names.some((name) => sameName(name, input.name)) || (site !== null && this.own.sites.includes(site));
  }

  /** Adds a competitor, or merges into the record with the same name or homepage host. */
  recordCompetitor(input: CompetitorInput): RecordResult {
    if (this.isOwnProduct(input)) {
      return {
        ok: false,
        message:
          `Rejected: "${input.name}" is the founder's own product, not a competitor. ` +
          "If it is a different company that shares the name, record it with its domain in the name, such as \"Acme (acme.io)\".",
      };
    }
    const cited = [
      ...input.sources,
      ...(input.pricing ? [input.pricing.source] : []),
      ...(input.offers_difference ? [input.offers_difference.source] : []),
    ];
    const { valid, invalid } = this.ledger.partition(cited);
    if (invalid.length > 0) return reject(invalid);
    if (valid.length === 0) return { ok: false, message: "Rejected: a competitor needs at least one source URL." };
    const offers = this.checkOffersDifference(input);
    if ("problem" in offers) return { ok: false, message: offers.problem };
    const unsupported = this.pricesNotOnPage(input, valid);
    if (unsupported.length > 0) {
      return {
        ok: false,
        message:
          `Rejected: ${unsupported.join(", ")} not found in the text retrieved from the cited pages. ` +
          "Record each price exactly as the page states it, without converting or calculating; read the pricing page with read_prices if you have not. " +
          "Leave minimum_units and base_fee out unless the page states them.",
      };
    }

    const host = hostOf(input.url);
    const existing = this.competitors.find(
      (c) => sameName(c.name, input.name) || (host !== null && hostOf(c.url) === host),
    );
    const pricing = input.pricing ? { model: input.pricing.model, tiers: input.pricing.tiers } : undefined;

    if (existing) {
      existing.positioning = input.positioning || existing.positioning;
      existing.target_customer = input.target_customer ?? existing.target_customer;
      if (input.role) existing.role = input.role;
      if (pricing && pricing.model !== "unknown") existing.pricing = pricing;
      existing.sources = [...new Set([...existing.sources, ...valid])];
      if (offers.value) existing.offers_difference = offers.value;
    } else {
      this.competitors.push({
        name: input.name.trim(),
        url: input.url.trim(),
        positioning: input.positioning,
        target_customer: input.target_customer ?? null,
        pricing: pricing ?? { model: "unknown", tiers: [] },
        sources: valid,
        ...(offers.value ? { offers_difference: offers.value } : {}),
        ...(input.role === "substitute" ? { role: "substitute" as const } : {}),
      });
    }

    const note = this.ledger.hasHost(input.url)
      ? ""
      : " Note: nothing from their own site has been retrieved yet; confirm the homepage if budget allows.";
    return { ok: true, message: `${existing ? "Updated" : "Recorded"} competitor "${input.name}".${note}` };
  }

  /**
   * The prices in `input` that appear nowhere in the text retrieved from its
   * sources. A pricing page carried over from an earlier round has no text to check.
   */
  private pricesNotOnPage(input: CompetitorInput, sources: string[]): string[] {
    if (!input.pricing || this.ledger.isCarriedOver(input.pricing.source)) return [];
    const text = sources.map((url) => this.ledger.checkTextOf(url)).join("\n");
    const missing = (value: number | null | undefined): value is number => typeof value === "number" && value > 0 && !mentionsNumber(text, value);
    return input.pricing.tiers.flatMap((tier) => [
      ...(missing(tier.price) ? [`${tier.price} (${tier.name})`] : []),
      ...(missing(tier.minimum_units) ? [`minimum of ${tier.minimum_units} (${tier.name})`] : []),
      ...(missing(tier.base_fee) ? [`base fee ${tier.base_fee} (${tier.name})`] : []),
    ]);
  }

  /** A "yes" or a "partly" on the founder's difference decides the verdict, so it needs the page's own words like any other quote. */
  private checkOffersDifference(input: CompetitorInput): { value?: OffersDifference } | { problem: string } {
    const offered = input.offers_difference;
    if (!offered) return {};
    const source = this.ledger.canonical(offered.source) ?? offered.source;
    if (offered.answer === "no") return { value: { answer: "no", quote: null, source } };
    const quote = offered.quote?.trim();
    if (!quote) {
      return {
        problem: `Rejected: offers_difference "${offered.answer}" needs the page's own words that show it. Get them with find_on_page, or leave offers_difference out.`,
      };
    }
    const checked = this.checkQuote(source, quote);
    if ("problem" in checked) return checked;
    const covers = offered.answer === "partly" ? offered.covers?.trim() : undefined;
    return {
      value: { answer: offered.answer, quote, ...(covers ? { covers } : {}), source, ...(checked.basis ? { evidence: checked.basis } : {}) },
    };
  }

  /**
   * What `quote` rests on, or why the record is refused. A source carried over
   * from an earlier round has no text to check, so nothing is claimed for it.
   */
  private checkQuote(source: string, quote: string): { basis?: EvidenceBasis } | { problem: string } {
    if (this.ledger.isCarriedOver(source)) return {};
    const basis = this.ledger.basisOf(source, (text) => containsQuote(text, quote));
    if (basis) return { basis };
    return {
      problem:
        `Rejected: the quote is not in the text of ${source}. Quote the page's own words, not a summary of them: ` +
        'copy from the "On the page" lines of the read_pages result or from the search excerpt, or get the exact lines with find_on_page.',
    };
  }

  recordMarketSize(input: MarketSizeInput): RecordResult {
    const source = this.ledger.canonical(input.source);
    if (!source) return reject([input.source]);
    const checked = this.checkQuote(source, input.quote);
    if ("problem" in checked) return { ok: false, message: checked.problem };
    if (!this.ledger.isCarriedOver(source) && !quoteStatesAmount(input.quote, input.value)) {
      return {
        ok: false,
        message: `Rejected: the quote does not state ${input.value} in digits. Quote the sentence that gives the figure, and record the figure exactly as that sentence states it.`,
      };
    }
    const duplicate = this.marketSize.some(
      (m) => m.source === source && m.metric === input.metric && m.value === input.value && m.year === input.year,
    );
    if (!duplicate) {
      this.marketSize.push({ ...input, source, quote: input.quote.trim(), ...(checked.basis ? { evidence: checked.basis } : {}) });
    }
    return { ok: true, message: `Recorded ${input.metric} ${input.value} ${input.currency} (${input.year}).` };
  }

  /** One sourced count of potential customers in one geography. Code adds them up; see `addressableCustomers`. */
  recordCustomerCount(input: CustomerCountInput): RecordResult {
    const source = this.ledger.canonical(input.source);
    if (!source) return reject([input.source]);
    const checked = this.checkQuote(source, input.quote);
    if ("problem" in checked) return { ok: false, message: checked.problem };
    if (!this.ledger.isCarriedOver(source) && !quoteStatesAmount(input.quote, input.count)) {
      return {
        ok: false,
        message: `Rejected: the quote does not state ${input.count} in digits. Quote the words that give the count, and record the count exactly as they state it.`,
      };
    }
    const duplicate = this.customerCounts.some(
      (c) => c.source === source && c.count === input.count && sameName(c.geography, input.geography),
    );
    if (!duplicate) {
      this.customerCounts.push({
        ...input,
        geography: input.geography.trim(),
        source,
        quote: input.quote.trim(),
        ...(checked.basis ? { evidence: checked.basis } : {}),
      });
    }
    return { ok: true, message: `Recorded ${input.count} ${input.segment} in ${input.geography}.` };
  }

  recordSignal(input: SignalRecord): RecordResult {
    const source = this.ledger.canonical(input.source);
    if (!source) return reject([input.source]);
    const checked = this.checkQuote(source, input.quote);
    if ("problem" in checked) return { ok: false, message: checked.problem };
    // A fact can only be tied to a claim the plan states.
    const tied = (input.claims ?? []).filter((c) => this.claimIds.has(c.id));
    const dropped = (input.claims ?? []).filter((c) => !this.claimIds.has(c.id)).map((c) => c.id);
    const subject = input.subject?.trim();
    if (!this.signals.some((s) => s.source === source && sameName(s.claim, input.claim))) {
      this.signals.push({
        claim: input.claim,
        source,
        quote: input.quote.trim(),
        ...(checked.basis ? { evidence: checked.basis } : {}),
        ...(input.kind ? { kind: input.kind } : {}),
        ...(subject ? { subject } : {}),
        ...(tied.length > 0 ? { claims: tied } : {}),
        ...(input.publisher ? { publisher: input.publisher } : {}),
      });
    }
    const note = dropped.length > 0 ? ` Not tied to ${dropped.join(", ")}: no claim of the brief has that id.` : "";
    return { ok: true, message: `Recorded signal.${note}` };
  }

  /** How big one target customer is, as one source states it. It needs the number in the page's own words, like a count. */
  recordCustomerSize(input: CustomerSizeInput): RecordResult {
    const source = this.ledger.canonical(input.source);
    if (!source) return reject([input.source]);
    const checked = this.checkQuote(source, input.quote);
    if ("problem" in checked) return { ok: false, message: checked.problem };
    if (!(input.people > 0)) return { ok: false, message: "Rejected: a customer size needs a number of people above zero." };
    if (!this.ledger.isCarriedOver(source) && !mentionsNumber(input.quote, input.people)) {
      return {
        ok: false,
        message: `Rejected: the quote does not state ${input.people} in digits. Quote the words that give the figure, and record it exactly as they state it, without averaging or rounding.`,
      };
    }
    const duplicate = this.customerSizes.some((c) => c.source === source && c.people === input.people && sameName(c.geography, input.geography));
    if (!duplicate) {
      this.customerSizes.push({
        ...input,
        geography: input.geography.trim(),
        source,
        quote: input.quote.trim(),
        ...(checked.basis ? { evidence: checked.basis } : {}),
      });
    }
    return { ok: true, message: `Recorded ${input.people} ${input.what} in ${input.geography}.` };
  }

  /**
   * Notes a fact that was looked for and not found. It stays in the queue: a later stage, or the next
   * round, searches for it again when `searchable` is true, and it goes to the founder when it is false.
   */
  noteUnknown(fact: string, options: { evidence_class?: EvidenceClass | null; searchable?: boolean } = {}): RecordResult {
    const held = this.openQuestions.find((q) => sameName(q.fact, fact));
    if (held) {
      if (options.searchable !== undefined) held.searchable = options.searchable;
      if (options.evidence_class) held.evidence_class = options.evidence_class;
      return { ok: true, message: `Noted as unknown (${held.id}).` };
    }
    const question: OpenQuestion = {
      id: `U${++this.questionsNoted}`,
      fact: fact.trim(),
      evidence_class: options.evidence_class ?? null,
      searchable: options.searchable ?? true,
    };
    this.openQuestions.push(question);
    if (!this.unknowns.some((u) => sameName(u, fact))) this.unknowns.push(question.fact);
    return { ok: true, message: `Noted as unknown (${question.id}).` };
  }

  /** Takes a question off the queue once its answer has been recorded. */
  resolveUnknown(id: string): RecordResult {
    const at = this.openQuestions.findIndex((q) => sameName(q.id, id));
    if (at === -1) return { ok: false, message: `Rejected: no open question has the id ${id}. The open ones are: ${this.openQuestions.map((q) => q.id).join(", ") || "none"}.` };
    const [question] = this.openQuestions.splice(at, 1);
    const listed = this.unknowns.findIndex((u) => sameName(u, question!.fact));
    if (listed !== -1) this.unknowns.splice(listed, 1);
    return { ok: true, message: `${question!.id} is no longer open.` };
  }

  /** The kinds of evidence the research marked as something no web page holds. */
  notSearchable(): Set<EvidenceClass> {
    return new Set(this.openQuestions.filter((q) => !q.searchable && q.evidence_class).map((q) => q.evidence_class!));
  }

  /** The plan's claims, by id. Facts carried over from an earlier round keep only the ties to claims this plan still states. */
  setClaims(ids: Iterable<string>): void {
    this.claimIds = new Set(ids);
    for (const signal of this.signals) {
      if (!signal.claims) continue;
      const kept = signal.claims.filter((c) => this.claimIds.has(c.id));
      if (kept.length > 0) signal.claims = kept;
      else delete signal.claims;
    }
  }

  /** "The space is empty" only counts after enough searches have actually been run. */
  declareSpaceEmpty(reason: string, searchesRun: number, minSearches: number): RecordResult {
    if (searchesRun < minSearches) {
      return {
        ok: false,
        message: `Rejected: only ${searchesRun} searches run. Try at least ${minSearches} different phrasings of the problem and the solution first.`,
      };
    }
    this.spaceEmptyReason = reason;
    return { ok: true, message: "Recorded: no direct competitors found." };
  }

  /**
   * Sets the difference this round checks competitors for. Answers carried over from an earlier round were
   * given for that round's difference, so they are kept only when the founder still names the same one.
   * Call it after `seed` and before the research records anything.
   */
  setStatedDifference(difference: string | null, carriedOverFor?: string | null): void {
    this.statedDifference = difference;
    const unchanged = typeof carriedOverFor === "string" && difference !== null && sameWording(carriedOverFor, difference);
    if (!unchanged) for (const competitor of this.competitors) delete competitor.offers_difference;
  }

  /** Carries a previous round's report forward, so its facts stay recorded and its sources stay citable. */
  seed(report: MarketReport): void {
    const remember = (url: string) => this.ledger.add(url, { via: "previous_round" });
    for (const competitor of report.competitors) {
      competitor.sources.forEach(remember);
      this.competitors.push(structuredClone(competitor));
    }
    for (const figure of report.market_size) {
      remember(figure.source);
      this.marketSize.push({ ...figure });
    }
    for (const signal of report.signals) {
      remember(signal.source);
      this.signals.push({ ...signal });
    }
    for (const count of report.customer_counts ?? []) {
      remember(count.source);
      this.customerCounts.push({ ...count });
    }
    for (const size of report.customer_sizes ?? []) {
      remember(size.source);
      this.customerSizes.push({ ...size });
    }
    // What the earlier round could not find but a search still could is looked for again. It is listed as
    // unknown only if this round notes it again.
    for (const question of report.open_questions ?? []) {
      if (!question.searchable) continue;
      this.openQuestions.push({ ...question, id: `U${++this.questionsNoted}` });
    }
  }

  get isEmpty(): boolean {
    return (
      this.competitors.length === 0 && this.marketSize.length === 0 && this.signals.length === 0 && this.customerCounts.length === 0
    );
  }

  /** The target geographies that have no usable count yet: neither of the target segment nor of a broader population. */
  geographiesWithoutCount(): string[] {
    const counted = new Set(this.customerCounts.filter((c) => c.match !== "narrower").map((c) => c.geography.trim().toLowerCase()));
    return this.geographies.filter((g) => !counted.has(g.trim().toLowerCase()));
  }

  /** The target geographies where only a broader population has been counted, so the market there is a ceiling. */
  geographiesWithOnlyBroaderCount(): string[] {
    const at = (match: CustomerCount["match"]) =>
      new Set(this.customerCounts.filter((c) => c.match === match).map((c) => c.geography.trim().toLowerCase()));
    const exact = at("target_segment");
    const broader = at("broader");
    return this.geographies.filter((g) => broader.has(g.trim().toLowerCase()) && !exact.has(g.trim().toLowerCase()));
  }

  coverage(): Coverage {
    return computeCoverage(this.competitors, this.marketSize, this.spaceEmptyReason !== undefined, this.criteria, this.signals);
  }

  /** How well each kind of evidence is covered by what is recorded so far. */
  evidence(): ClassEvidence[] {
    return gradeEvidence(
      {
        competitors: this.competitors,
        marketSize: this.marketSize,
        customerCounts: this.customerCounts,
        customerSizes: this.customerSizes,
        signals: annotateSignals(this.signals, this.competitors),
        geographies: this.geographies,
        statedDifference: this.statedDifference,
        differenceSearches: this.differenceSearches,
        spaceDeclaredEmpty: this.spaceEmptyReason !== undefined,
      },
      { coverage: this.criteria, evidence: this.grading },
    );
  }

  /** The line appended to every tool result so the model knows when to stop. */
  coverageLine(): string {
    const c = this.coverage();
    const k = this.criteria;
    return (
      `coverage: competitors ${c.competitors}/${k.minCompetitors}, with pricing ` +
      `${c.competitors_with_pricing}/${k.minCompetitorsWithPricing}, market size ` +
      `${c.market_size_figures}/${k.minMarketSizeFigures}` +
      (k.minSubstitutes > 0 ? `, substitutes ${c.substitutes ?? 0}/${k.minSubstitutes}` : "") +
      (k.minPaymentObservations > 0 ? `, buyers paying ${c.buyer_payment_observations ?? 0}/${k.minPaymentObservations}` : "") +
      (k.minCategorySources > 0 ? `, category sources ${c.category_sources ?? 0}/${k.minCategorySources}` : "") +
      `${c.met ? " (met)" : ""}` +
      (this.geographies.length > 0
        ? `, customer counts ${this.geographies.length - this.geographiesWithoutCount().length}/${this.geographies.length} target geographies` +
          (this.geographiesWithOnlyBroaderCount().length > 0
            ? ` (only a broader count for ${this.geographiesWithOnlyBroaderCount().join(", ")})`
            : "")
        : "") +
      (this.statedDifference && this.competitors.length > 0
        ? `, founder's difference checked for ${this.competitors.filter((c) => c.offers_difference).length}/${this.competitors.length} competitors`
        : "")
    );
  }
}

export function hasPricing(competitor: Competitor): boolean {
  const { model, tiers } = competitor.pricing;
  return model !== "unknown" && (tiers.length > 0 || model === "custom");
}

/** Coverage is counted by code, never asserted by the model (README §4). */
export function computeCoverage(
  competitors: Competitor[],
  marketSize: MarketSize[],
  spaceDeclaredEmpty: boolean,
  criteria: ResearchConfig["coverage"],
  /** The recorded signals, in which the last three criteria are counted. */
  signals: Signal[] = [],
): Coverage {
  const withPricing = competitors.filter(hasPricing).length;
  // In an empty space there may be fewer competitors than the pricing criterion asks for.
  const pricingNeeded = spaceDeclaredEmpty
    ? Math.min(criteria.minCompetitorsWithPricing, competitors.length)
    : criteria.minCompetitorsWithPricing;

  const gaps: string[] = [];
  if (competitors.length < criteria.minCompetitors && !spaceDeclaredEmpty) {
    gaps.push(`${competitors.length} of ${criteria.minCompetitors} competitors found`);
  }
  if (withPricing < pricingNeeded) {
    gaps.push(`pricing found for ${withPricing} of ${pricingNeeded} competitors`);
  }
  if (marketSize.length < criteria.minMarketSizeFigures) {
    gaps.push(`${marketSize.length} of ${criteria.minMarketSizeFigures} sourced market-size figures`);
  }
  // Block A's three criteria. A setting left out, as in a configuration saved before they were counted, asks for none.
  const counted = criteriaCounts(signals, competitors);
  if (counted.substitutes < (criteria.minSubstitutes ?? 0)) {
    gaps.push(`${counted.substitutes} of ${criteria.minSubstitutes} documented substitutes`);
  }
  if (counted.buyer_payment_observations < (criteria.minPaymentObservations ?? 0)) {
    gaps.push(`${counted.buyer_payment_observations} of ${criteria.minPaymentObservations} accounts of a buyer paying, from a source that is not a vendor`);
  }
  if (counted.category_sources < (criteria.minCategorySources ?? 0)) {
    gaps.push(`${counted.category_sources} of ${criteria.minCategorySources} independent sources using the category's name`);
  }

  return {
    competitors: competitors.length,
    competitors_with_pricing: withPricing,
    market_size_figures: marketSize.length,
    space_declared_empty: spaceDeclaredEmpty,
    met: gaps.length === 0,
    gaps,
    ...counted,
  };
}
