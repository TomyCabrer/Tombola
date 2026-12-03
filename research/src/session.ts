import { Keenable, KeenableAPIError, KeenableAuthError, KeenableInsufficientCreditsError } from "keenable";
import type { ResearchConfig, StageName } from "./config";
import type { EvidenceClass } from "./contracts";
import { EvidenceLedger, isCardUrl, normalizeUrl, siteOf } from "./ledger";
import { checkAnswer, cleanMarkdown, extractPricePassages, hasMoney } from "./prices";
import { YieldLog, type SearchMeta } from "./yield";

/** The part of the Keenable SDK block B uses; tests pass a fake. */
export interface KeenableLike {
  search(
    query: string,
    options?: {
      maxResults?: number;
      snippetMaxLength?: number;
      site?: string;
      publishedAfter?: string;
      objective?: string;
      disableCards?: boolean;
    },
  ): Promise<{ results: Array<{ title: string; url: string; snippet: string; publishedAt?: string }> }>;
  fetch(
    urls: string[],
    options?: { prompt?: string; maxChars?: number; maxAgeHours?: number },
  ): Promise<{
    results: Array<{
      url: string;
      title?: string;
      content?: string;
      truncated?: boolean;
      error?: { error: string; code?: string; message?: string };
    }>;
  }>;
}

export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
  publishedAt?: string;
}

export interface PageRead {
  requestedUrl: string;
  /** Final URL after redirects: the one to cite. Absent when the page failed. */
  url?: string;
  title?: string;
  content?: string;
  truncated?: boolean;
  /** Set by `readPrices`: how many lines of the page carry a currency amount. */
  priceFigures?: number;
  /** Set by `readPrices`: the page gave a different text on each read, so its prices may be incomplete. */
  unstable?: boolean;
  /** Set by `readPrices`: price lines found on other pages of the same site, each under its URL. */
  elsewhereOnSite?: string;
  /**
   * Set by `read` when the page's own text was retrieved next to the answer:
   * the page's lines that carry the answer's figures and quotations, word for word.
   */
  onPage?: string;
  /** Set by `read`: figures and quoted phrases in the answer that the page's text does not contain. */
  notOnPage?: string[];
  /** Set by `read`: false when the page's own text could not be retrieved, so the answer is unchecked. */
  checked?: boolean;
  error?: string;
}

export type ResearchEvent =
  | { type: "step"; step: "plan" | "research" | "report" | "decision" }
  /**
   * A stage of the research starts: its name, the units it may use, and the kinds of evidence still open.
   * `pass` is 2 for a second pass of the deep stage. Sent again when the stage ends, then with `result`.
   */
  | {
      type: "stage";
      stage: StageName;
      units: number;
      pass?: number;
      open?: EvidenceClass[];
      result?: { units_used: number; records: number; turns: number; stop_reason: string | null };
    }
  /** `family` is the kind of evidence the search is for; `by` is "program" when code made it from the plan. */
  | { type: "search"; query: string; results: number; cached: boolean; family?: EvidenceClass; by?: "program" | "model"; new_urls?: number }
  | { type: "read"; urls: string[]; question: string }
  | { type: "record"; kind: RecordKind; label: string }
  /** A record the checks refused; the model is told why and can correct it. */
  | { type: "rejected"; kind: RecordKind; label: string; reason: string }
  /** An answer Keenable's reader gave that states things the page's own text does not contain. */
  | { type: "unsupported_answer"; url: string; missing: string[] }
  | { type: "budget"; used: number; budget: number }
  /** After a "build" verdict, when a hand-off to block C is set up: it was started, it gave a landing page, or it failed. */
  | { type: "handoff"; state: "started" | "done" | "failed"; detail?: string };

export type RecordKind = "competitor" | "market_size" | "customer_count" | "customer_size" | "signal" | "unknown" | "empty_space";

export class BudgetExhaustedError extends Error {
  constructor(budget: number) {
    super(`Keenable budget of ${budget} units is used up.`);
    this.name = "BudgetExhaustedError";
  }
}

/** Appended to every page question so a page without the answer says so in a testable way. */
export const NOT_ON_PAGE = "NOT_ON_PAGE";
const PROMPT_SUFFIX =
  ' Answer only from this page, and write "not stated" for a detail the page does not give.' +
  " Give each fact with the page's exact words in double quotes." +
  ` If the page has none of the answer, reply with exactly ${NOT_ON_PAGE} and nothing else.`;
/** Keenable refuses a fetch prompt over 2,000 characters. */
const MAX_PROMPT_CHARS = 2000;
/** The keyless fetch endpoint takes at most 10 URLs per call. */
const MAX_URLS_PER_FETCH = 10;
/** Enough to hold a long pricing page whole; only its price passages are shown to the model. */
const RAW_PAGE_CHARS = 150_000;
/**
 * The ways a pricing page is read. First Keenable's default choice and the live page: for most pages the two
 * agree and that is all. A live read of a page that builds its pricing in the browser comes back without the
 * prices about half the time, so when the first two show no prices or disagree, the live page is read again
 * together with Keenable's stored copy.
 */
const FIRST_PRICE_READS: Array<{ maxAgeHours?: number }> = [{}, { maxAgeHours: 0 }];
const MORE_PRICE_READS: Array<{ maxAgeHours?: number }> = [{ maxAgeHours: 0 }, { maxAgeHours: -1 }];
/** Own-site searches made for the founder's markets when a pricing page shows no prices. */
const MAX_LOCAL_PRICE_WORDS = 3;
/** Two copies agree when both show prices and neither shows far fewer than the other. */
const copiesAgree = (figures: number[]) =>
  figures.length === FIRST_PRICE_READS.length && Math.min(...figures) > 0 && Math.min(...figures) >= 0.6 * Math.max(...figures);

class Semaphore {
  private waiting: Array<() => void> = [];
  private active = 0;
  constructor(private readonly max: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.active++;
    try {
      return await task();
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }
}

/**
 * One idea's worth of Keenable access: budget, in-run cache, concurrency cap
 * and the evidence ledger. The LLM never calls Keenable except through this.
 */
export class ResearchSession {
  readonly ledger = new EvidenceLedger();
  /** What each search brought in: new pages, pages read, facts recorded from them. */
  readonly yields = new YieldLog();
  /** Set when Keenable rejects the key or the balance is empty: research cannot continue. */
  fatal: Error | undefined;
  /** The most units the run may have used by the end of the stage it is in. null before the first stage: the whole budget. */
  private cap: number | null = null;

  private used = 0;
  private searches = 0;
  private pagesRead = 0;
  private requests = 0;
  private readonly searchCache = new Map<string, SearchHit[]>();
  private readonly pageCache = new Map<string, PageRead>();
  private readonly gate: Semaphore;

  constructor(
    private readonly client: KeenableLike,
    private readonly config: ResearchConfig["keenable"],
    private readonly onEvent: (event: ResearchEvent) => void = () => {},
  ) {
    this.gate = new Semaphore(config.maxConcurrent);
  }

  get budget(): number {
    return this.config.budget;
  }
  get unitsUsed(): number {
    return this.used;
  }
  /** Units left in the stage the run is in, which is what a search or a page read can spend. */
  get unitsLeft(): number {
    return Math.max(0, this.limit - this.used);
  }
  /** Units left in the whole budget, whatever the stage. */
  get unitsLeftInAll(): number {
    return Math.max(0, this.config.budget - this.used);
  }
  /** The most units the run may have used by the end of the current stage. */
  get limit(): number {
    return this.cap === null ? this.config.budget : Math.min(this.config.budget, this.cap);
  }
  get stage(): StageName | null {
    return this.yields.stage;
  }

  /** Starts a stage: from here on, searches and page reads count against `cap`, and the yield log files them under `stage`. */
  beginStage(stage: StageName, cap: number): void {
    this.cap = Math.max(this.used, cap);
    this.yields.stage = stage;
  }
  get searchCount(): number {
    return this.searches;
  }
  get pageCount(): number {
    return this.pagesRead;
  }
  /** Calls actually made to Keenable, including retries of a pricing page. */
  get requestCount(): number {
    return this.requests;
  }

  private reserve(units: number): void {
    this.used += units;
    this.onEvent({ type: "budget", used: this.used, budget: this.config.budget });
  }

  private rethrowIfFatal(error: unknown): void {
    if (error instanceof KeenableAuthError || error instanceof KeenableInsufficientCreditsError) {
      this.fatal = error;
      throw error;
    }
  }

  /** One search costs one unit. A repeated search is served from the cache for free. */
  async search(
    query: string,
    options: { site?: string; publishedAfter?: string; objective?: string } = {},
    /** What the search is for and who made it, for the yield log. */
    meta: SearchMeta = {},
  ): Promise<SearchHit[]> {
    const key = JSON.stringify([query.trim().toLowerCase(), options.site ?? "", options.publishedAfter ?? ""]);
    const cached = this.searchCache.get(key);
    if (cached) {
      this.onEvent({ type: "search", query, results: cached.length, cached: true });
      return cached;
    }
    if (this.unitsLeft < 1) throw new BudgetExhaustedError(this.limit);
    this.reserve(1);

    let hits: SearchHit[];
    try {
      this.requests++;
      const response = await this.gate.run(() =>
        this.client.search(query, {
          maxResults: this.config.searchMaxResults,
          snippetMaxLength: this.config.snippetMaxLength,
          disableCards: true,
          ...(options.site ? { site: options.site } : {}),
          ...(options.publishedAfter ? { publishedAfter: options.publishedAfter } : {}),
          ...(options.objective ? { objective: options.objective.slice(0, 1000) } : {}),
        }),
      );
      hits = response.results
        .filter((result) => !isCardUrl(result.url))
        .map((result) => ({
          title: result.title,
          url: result.url,
          snippet: result.snippet ?? "",
          ...(result.publishedAt ? { publishedAt: result.publishedAt } : {}),
        }));
    } catch (error) {
      this.used -= 1;
      this.rethrowIfFatal(error);
      throw error;
    }

    this.searches++;
    for (const hit of hits) this.ledger.add(hit.url, { title: hit.title, via: "search" }, { shown: hit.snippet, page: hit.snippet });
    this.searchCache.set(key, hits);
    const logged = this.yields.noteSearch(query, hits.map((hit) => hit.url), meta);
    this.onEvent({
      type: "search",
      query,
      results: hits.length,
      cached: false,
      ...(logged.family ? { family: logged.family } : {}),
      by: logged.by,
      new_urls: logged.new_urls,
    });
    return hits;
  }

  /**
   * Asks `question` of each page. Each page not already read costs one unit;
   * pages that do not fit the remaining budget come back with an error
   * instead of being read.
   */
  async read(urls: string[], question: string): Promise<PageRead[]> {
    const prompt = question.trim().slice(0, MAX_PROMPT_CHARS - PROMPT_SUFFIX.length) + PROMPT_SUFFIX;
    const cacheKey = (url: string) => `${normalizeUrl(url)}\n${question.trim().toLowerCase()}`;

    const out = new Map<string, PageRead>();
    const todo: string[] = [];
    for (const url of new Set(urls.map((u) => u.trim()))) {
      const cached = this.pageCache.get(cacheKey(url));
      if (cached) out.set(url, { ...cached, requestedUrl: url });
      else if (!normalizeUrl(url)) out.set(url, { requestedUrl: url, error: "not an http(s) URL" });
      else if (isCardUrl(url)) out.set(url, { requestedUrl: url, error: "Keenable card, not a web page" });
      else todo.push(url);
    }

    const affordable = todo.slice(0, this.unitsLeft);
    for (const url of todo.slice(affordable.length)) {
      out.set(url, { requestedUrl: url, error: "not read: Keenable budget is used up" });
    }
    if (todo.length > 0 && affordable.length === 0) throw new BudgetExhaustedError(this.limit);

    if (affordable.length > 0) {
      this.onEvent({ type: "read", urls: affordable, question });
      this.reserve(affordable.length);
      const batches: string[][] = [];
      for (let i = 0; i < affordable.length; i += MAX_URLS_PER_FETCH) {
        batches.push(affordable.slice(i, i + MAX_URLS_PER_FETCH));
      }
      // The answer comes from Keenable's reader; the page's own text is fetched next to it to check the answer against.
      const [answers, texts] = await Promise.all([
        Promise.all(batches.map((batch) => this.fetchBatch(batch, prompt))).then((all) => all.flat()),
        Promise.all(batches.map((batch) => this.fetchTexts(batch))).then((all) => new Map(all.flatMap((m) => [...m]))),
      ]);
      for (const answered of answers) {
        let page = answered;
        if (page.error) {
          this.used -= 1; // a page that could not be read is not charged
        } else {
          this.pagesRead++;
          this.yields.noteRead(page.requestedUrl);
          const answer = page.content?.trim() ?? "";
          const pageText = texts.get(page.requestedUrl);
          if (answer && answer !== NOT_ON_PAGE) {
            if (pageText) {
              const check = checkAnswer(answer, pageText);
              page = { ...page, checked: true, onPage: check.passages, notOnPage: check.missing };
              if (check.missing.length > 0) this.onEvent({ type: "unsupported_answer", url: page.url ?? page.requestedUrl, missing: check.missing });
            } else {
              page = { ...page, checked: false };
            }
          }
          const shown = answer && answer !== NOT_ON_PAGE ? `Asked: ${question.trim()}\nAnswer: ${answer}${page.onPage ? `\nOn the page: ${page.onPage}` : ""}` : "";
          const text = { shown, reader: answer === NOT_ON_PAGE ? "" : answer, page: pageText, whole: Boolean(pageText) };
          this.ledger.add(page.requestedUrl, { title: page.title, via: "fetch" }, text);
          if (page.url) this.ledger.add(page.url, { title: page.title, via: "fetch" }, text);
          this.pageCache.set(cacheKey(page.requestedUrl), page);
        }
        out.set(page.requestedUrl, page);
      }
    }

    return urls.map((url) => out.get(url.trim())!).filter((page, i, all) => all.indexOf(page) === i);
  }

  /**
   * Reads pricing pages and returns each page's own text around its price
   * figures, word for word: no model sits between the page and the result.
   * Each page not already read costs one unit, however many copies of it had
   * to be tried.
   */
  async readPrices(urls: string[], localPriceWords: string[] = []): Promise<PageRead[]> {
    const cacheKey = (url: string) => `${normalizeUrl(url)}\n#prices`;
    const out = new Map<string, PageRead>();
    const todo: string[] = [];
    for (const url of new Set(urls.map((u) => u.trim()))) {
      const cached = this.pageCache.get(cacheKey(url));
      if (cached) out.set(url, { ...cached, requestedUrl: url });
      else if (!normalizeUrl(url)) out.set(url, { requestedUrl: url, error: "not an http(s) URL" });
      else if (isCardUrl(url)) out.set(url, { requestedUrl: url, error: "Keenable card, not a web page" });
      else todo.push(url);
    }

    const affordable = todo.slice(0, this.unitsLeft);
    for (const url of todo.slice(affordable.length)) {
      out.set(url, { requestedUrl: url, error: "not read: Keenable budget is used up" });
    }
    if (todo.length > 0 && affordable.length === 0) throw new BudgetExhaustedError(this.limit);

    if (affordable.length > 0) {
      this.onEvent({ type: "read", urls: affordable, question: "price passages, word for word" });
      this.reserve(affordable.length);
      for (const page of await Promise.all(affordable.map((url) => this.fetchPrices(url, localPriceWords)))) {
        if (page.error) {
          this.used -= 1;
        } else {
          this.pagesRead++;
          this.yields.noteRead(page.requestedUrl);
          this.pageCache.set(cacheKey(page.requestedUrl), page);
        }
        out.set(page.requestedUrl, page);
      }
    }
    return urls.map((url) => out.get(url.trim())!).filter((page, i, all) => all.indexOf(page) === i);
  }

  /**
   * One pricing page. Sites that build their pricing in the browser give a
   * different text on each retrieval, sometimes without any prices, so the page
   * is read two ways, four when those two do not agree, and the copy that shows
   * the most price figures is kept.
   */
  private async fetchPrices(requestedUrl: string, localPriceWords: string[]): Promise<PageRead> {
    const readAll = (retrievals: Array<{ maxAgeHours?: number }>) =>
      Promise.all(retrievals.map((retrieval) => this.fetchCopy(requestedUrl, retrieval)));
    const figuresOf = (all: Array<{ page: PageRead }>) => all.filter((copy) => !copy.page.error).map((copy) => copy.page.priceFigures ?? 0);
    const copies = await readAll(FIRST_PRICE_READS);
    if (!copiesAgree(figuresOf(copies))) copies.push(...(await readAll(MORE_PRICE_READS)));
    const figures = figuresOf(copies);
    // Copies that disagree on whether the page has prices at all mean an unstable page.
    const unstable = figures.includes(0) && figures.some((n) => n > 0);
    const readable = copies.filter((copy) => !copy.page.error);
    if (readable.length === 0) return copies[0]!.page;

    // An earlier read wins a tie.
    const best = readable.reduce((a, b) => ((b.page.priceFigures ?? 0) > (a.page.priceFigures ?? 0) ? b : a));
    const found = (best.page.priceFigures ?? 0) > 0;
    // A page title is the page's own words too, and sometimes the only place a starting price is written.
    const titleLine = best.page.title && hasMoney(best.page.title) ? `Page title: ${best.page.title}` : "";
    const shown = [titleLine, found ? (best.page.content ?? "") : ""].filter(Boolean).join("\n");
    const text = { shown, page: [titleLine, best.cleaned].filter(Boolean).join("\n"), whole: true };
    this.ledger.add(requestedUrl, { title: best.page.title, via: "fetch" }, text);
    if (best.page.url) this.ledger.add(best.page.url, { title: best.page.title, via: "fetch" }, text);

    // Prices built in the browser never reach the reader. The vendor's other pages often state them in plain text.
    const elsewhere = !found || unstable ? await this.pricesElsewhereOnSite(requestedUrl, best.page.title, localPriceWords) : "";
    return {
      ...best.page,
      content: shown,
      ...(unstable ? { unstable: true } : {}),
      ...(elsewhere ? { elsewhereOnSite: elsewhere } : {}),
    };
  }

  /**
   * Price lines from other pages of the site `url` is on (help centre, blog,
   * product pages), word for word, each under the URL it comes from. Searches
   * restricted to that site: one in English, one with the pricing page's own
   * title, which asks for the same thing in the page's language, and one for each
   * of `localPriceWords`, the word for "prices" in the founder's markets. The
   * last two reach the vendor's local pages, which often state prices in plain
   * text where the main pricing page builds them in the browser. Not charged to the budget.
   */
  private async pricesElsewhereOnSite(url: string, title: string | undefined, localPriceWords: string[]): Promise<string> {
    const site = siteOf(url);
    if (!site) return "";
    const brand = site.split(".")[0]!;
    const queries = [`${brand} pricing plans price per month`];
    // "Preise und Tarife von Planday | Planday" asks for "Preise und Tarife von Planday".
    const ownWords = title?.split(/\s[|–—·-]\s/)[0]?.trim().slice(0, 120) ?? "";
    if (ownWords.length >= 6) {
      const local = ownWords.toLowerCase().includes(brand.toLowerCase()) ? ownWords : `${brand} ${ownWords}`;
      if (!queries.some((query) => query.toLowerCase() === local.toLowerCase())) queries.push(local);
    }
    for (const word of localPriceWords.map((w) => w.trim()).filter((w) => w && !/^pric/i.test(w)).slice(0, MAX_LOCAL_PRICE_WORDS)) {
      const local = `${brand} ${word}`;
      if (!queries.some((query) => query.toLowerCase() === local.toLowerCase())) queries.push(local);
    }

    const results = await Promise.all(
      queries.map(async (query) => {
        try {
          this.requests++;
          const response = await this.gate.run(() =>
            this.client.search(query, { site, maxResults: 8, snippetMaxLength: 1200, disableCards: true }),
          );
          return response.results;
        } catch (error) {
          this.rethrowIfFatal(error);
          return [];
        }
      }),
    );

    const blocks: string[] = [];
    const seenUrls = new Set<string>();
    const seenPrices = new Set<string>();
    let size = 0;
    // By rank across the searches, so neither one fills the space before the other is looked at.
    const longest = Math.max(0, ...results.map((hits) => hits.length));
    const ranked = Array.from({ length: longest }, (_, i) => results.flatMap((hits) => (hits[i] ? [hits[i]] : []))).flat();
    for (const hit of ranked) {
      const key = normalizeUrl(hit.url);
      if (!key || seenUrls.has(key) || isCardUrl(hit.url)) continue;
      seenUrls.add(key);
      const cleaned = cleanMarkdown(hit.snippet ?? "");
      const passages = extractPricePassages(cleaned, 600);
      if (passages.figures === 0) continue;
      // A site repeats its pricing block on many pages: the same price lines are shown once.
      const priceLines = passages.text.split("\n").filter(hasMoney).join("\n");
      if (seenPrices.has(priceLines)) continue;
      seenPrices.add(priceLines);
      const published = hit.publishedAt ? ` (published ${hit.publishedAt.slice(0, 10)})` : "";
      const block = `### ${hit.title}${published}\n${hit.url}\n${passages.text}`;
      if (size + block.length > this.config.pricePassageChars) break;
      this.ledger.add(hit.url, { title: hit.title, via: "search" }, { shown: passages.text, page: cleaned });
      blocks.push(block);
      size += block.length;
    }
    return blocks.join("\n\n");
  }

  private async fetchCopy(requestedUrl: string, retrieval: { maxAgeHours?: number }): Promise<{ page: PageRead; cleaned: string }> {
    try {
      this.requests++;
      const response = await this.gate.run(() => this.client.fetch([requestedUrl], { maxChars: RAW_PAGE_CHARS, ...retrieval }));
      const page = response.results[0];
      if (!page || page.error) {
        return { page: { requestedUrl, error: page?.error?.message ?? page?.error?.code ?? "no result returned" }, cleaned: "" };
      }
      const cleaned = cleanMarkdown(page.content ?? "");
      const passages = extractPricePassages(cleaned, this.config.pricePassageChars);
      return {
        cleaned,
        page: {
          requestedUrl,
          url: page.url,
          ...(page.title ? { title: page.title } : {}),
          content: passages.text,
          priceFigures: passages.figures,
          ...(passages.truncated ? { truncated: true } : {}),
        },
      };
    } catch (error) {
      this.rethrowIfFatal(error);
      return { page: { requestedUrl, error: error instanceof Error ? error.message : String(error) }, cleaned: "" };
    }
  }

  /** The pages' own text, by requested URL. A page whose text cannot be retrieved is left out. */
  private async fetchTexts(batch: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    try {
      this.requests++;
      const response = await this.gate.run(() => this.client.fetch(batch, { maxChars: RAW_PAGE_CHARS }));
      batch.forEach((requestedUrl, i) => {
        const page = response.results[i];
        const cleaned = page && !page.error ? cleanMarkdown(page.content ?? "") : "";
        if (cleaned) out.set(requestedUrl, cleaned);
      });
    } catch (error) {
      this.rethrowIfFatal(error);
      if (batch.length > 1 && error instanceof KeenableAPIError) {
        for (const map of await Promise.all(batch.map((url) => this.fetchTexts([url])))) {
          for (const [url, text] of map) out.set(url, text);
        }
      }
    }
    return out;
  }

  /** Reads one batch. If Keenable refuses the whole batch for one bad URL, each URL is retried alone. */
  private async fetchBatch(batch: string[], prompt: string): Promise<PageRead[]> {
    try {
      this.requests++;
      const response = await this.gate.run(() =>
        this.client.fetch(batch, { prompt, maxChars: this.config.answerMaxChars }),
      );
      return batch.map((requestedUrl, i) => {
        const page = response.results[i];
        if (!page) return { requestedUrl, error: "no result returned" };
        if (page.error) {
          return { requestedUrl, error: page.error.message ?? page.error.code ?? page.error.error };
        }
        return {
          requestedUrl,
          url: page.url,
          ...(page.title ? { title: page.title } : {}),
          content: page.content ?? "",
          ...(page.truncated ? { truncated: true } : {}),
        };
      });
    } catch (error) {
      this.rethrowIfFatal(error);
      if (batch.length > 1 && error instanceof KeenableAPIError) {
        return (await Promise.all(batch.map((url) => this.fetchBatch([url], prompt)))).flat();
      }
      const message = error instanceof Error ? error.message : String(error);
      return batch.map((requestedUrl) => ({ requestedUrl, error: message }));
    }
  }
}

/**
 * The real client. With `KEENABLE_API_KEY` unset it uses the keyless
 * endpoints (1,000 requests an hour per IP address). `KEENABLE_APP_TITLE`
 * sets the `X-Keenable-Title` header; unset, the SDK's default is sent.
 */
export function createKeenable(env: NodeJS.ProcessEnv = process.env): KeenableLike {
  return new Keenable(env.KEENABLE_APP_TITLE ? { clientSource: env.KEENABLE_APP_TITLE } : {});
}
