/**
 * The evidence ledger: every URL Keenable actually returned in this run.
 * A fact may only cite a URL that is in it (README §4, "Output Keenable").
 */

const TRACKING_PARAM = /^(utm_[a-z]+|ref|fbclid|gclid|mc_cid|mc_eid)$/i;

/** Keenable "cards" are written by Keenable and their URLs expire after a day, so they are never evidence. */
export function isCardUrl(raw: string): boolean {
  try {
    return new URL(raw).hostname.toLowerCase() === "cards.keenable.ai";
  } catch {
    return false;
  }
}

/** Host without `www.`, or null when `raw` is not an http(s) URL. */
export function hostOf(raw: string): string | null {
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

/**
 * A comparison key for a URL: scheme, `www.`, trailing slashes, fragments and
 * tracking parameters are ignored. Null when `raw` is not an http(s) URL.
 */
export function normalizeUrl(raw: string): string | null {
  const host = hostOf(raw);
  if (!host) return null;
  const url = new URL(raw.trim());
  const path = url.pathname.replace(/\/+$/, "");
  const params = [...url.searchParams.entries()]
    .filter(([key]) => !TRACKING_PARAM.test(key))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`);
  return host + path + (params.length ? `?${params.join("&")}` : "");
}

/** Second-level suffixes under which a company's own name is the third label from the right. */
const TWO_PART_SUFFIXES = new Set(["co.uk", "org.uk", "com.au", "co.nz", "co.jp", "com.br", "co.za", "com.mx", "co.in", "com.sg", "com.tr"]);

/** The site a URL belongs to, without subdomains: help.example.com and www.example.com are both example.com. */
export function siteOf(raw: string): string | null {
  const host = hostOf(raw);
  if (!host) return null;
  const labels = host.split(".");
  if (labels.length <= 2) return host;
  return labels.slice(TWO_PART_SUFFIXES.has(labels.slice(-2).join(".")) ? -3 : -2).join(".");
}

export interface EvidenceEntry {
  /** The URL as Keenable returned it. */
  url: string;
  title?: string;
  via: "search" | "fetch" | "previous_round";
  /** What Keenable returned for this URL, as the model was shown it: search excerpts, page passages and page answers. */
  texts: string[];
}

/**
 * What was retrieved for a URL, in the two kinds a fact can rest on.
 * `page`: the page's own words (a search excerpt, the page's text).
 * `reader`: an answer Keenable's model wrote about the page.
 */
export interface RetrievedText {
  /** What the model was shown; kept for the evidence log. */
  shown: string;
  page?: string | undefined;
  reader?: string | undefined;
  /** True when `page` is the page's whole text rather than an excerpt of it. */
  whole?: boolean;
}

export type EvidenceBasis = "page" | "reader";

export class EvidenceLedger {
  private readonly entries = new Map<string, EvidenceEntry>();
  private readonly hosts = new Set<string>();
  private readonly pageTexts = new Map<string, string[]>();
  private readonly readerTexts = new Map<string, string[]>();
  /** URLs whose whole text was retrieved, so "not in the text" means "not on the page". */
  private readonly wholePages = new Set<string>();

  /** Notes that Keenable returned `url`, and what it returned for it. */
  add(url: string, meta: { title?: string | undefined; via: EvidenceEntry["via"] }, text?: RetrievedText): void {
    if (isCardUrl(url)) return;
    const key = normalizeUrl(url);
    if (!key) return;
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { url, ...(meta.title ? { title: meta.title } : {}), via: meta.via, texts: [] };
      this.entries.set(key, entry);
      this.hosts.add(key.split(/[/?]/, 1)[0]!);
    }
    if (!text) return;
    const push = (store: Map<string, string[]>, value: string | undefined) => {
      const trimmed = value?.trim();
      if (!trimmed) return;
      const held = store.get(key) ?? [];
      if (!held.includes(trimmed)) store.set(key, [...held, trimmed]);
    };
    const shown = text.shown.trim();
    if (shown && !entry.texts.includes(shown)) entry.texts.push(shown);
    push(this.pageTexts, text.page);
    push(this.readerTexts, text.reader);
    if (text.whole && text.page?.trim()) this.wholePages.add(key);
  }

  /** The page's own words retrieved for `url` in this run. Empty if none were. */
  pageTextOf(url: string): string {
    const key = normalizeUrl(url);
    return key ? (this.pageTexts.get(key) ?? []).join("\n") : "";
  }

  /**
   * The text a recorded figure is checked against: the page's own words, plus
   * Keenable's answers about the page only when the page's whole text could
   * not be retrieved.
   */
  checkTextOf(url: string): string {
    const key = normalizeUrl(url);
    if (!key) return "";
    const reader = this.wholePages.has(key) ? [] : (this.readerTexts.get(key) ?? []);
    return [...(this.pageTexts.get(key) ?? []), ...reader].join("\n");
  }

  /**
   * What a quote from `url` rests on: "page" when the page's own words contain
   * it, "reader" when only an answer about a page whose text could not be
   * retrieved does, null when nothing retrieved contains it.
   */
  basisOf(url: string, contains: (text: string) => boolean): EvidenceBasis | null {
    const key = normalizeUrl(url);
    if (!key) return null;
    if (contains((this.pageTexts.get(key) ?? []).join("\n"))) return "page";
    if (!this.wholePages.has(key) && contains((this.readerTexts.get(key) ?? []).join("\n"))) return "reader";
    return null;
  }

  /** True when `url` came from an earlier round, so its text is not available to check against. */
  isCarriedOver(url: string): boolean {
    const key = normalizeUrl(url);
    return key !== null && this.entries.get(key)?.via === "previous_round";
  }

  /** The ledger entries for `urls`, for the evidence log saved with a result. */
  evidenceFor(urls: Iterable<string>): EvidenceEntry[] {
    const out = new Map<string, EvidenceEntry>();
    for (const url of urls) {
      const key = normalizeUrl(url);
      const entry = key ? this.entries.get(key) : undefined;
      if (key && entry) out.set(key, entry);
    }
    return [...out.values()];
  }

  has(url: string): boolean {
    const key = normalizeUrl(url);
    return key !== null && this.entries.has(key);
  }

  /** The URL as Keenable returned it, for a URL the model wrote slightly differently. */
  canonical(url: string): string | undefined {
    const key = normalizeUrl(url);
    return key ? this.entries.get(key)?.url : undefined;
  }

  hasHost(url: string): boolean {
    const host = hostOf(url);
    return host !== null && this.hosts.has(host);
  }

  get size(): number {
    return this.entries.size;
  }

  list(): EvidenceEntry[] {
    return [...this.entries.values()];
  }

  /** Splits `urls` into those in the ledger (as canonical URLs, de-duplicated) and those that are not. */
  partition(urls: Iterable<string>): { valid: string[]; invalid: string[] } {
    const valid = new Set<string>();
    const invalid: string[] = [];
    for (const url of urls) {
      const canonical = this.canonical(url);
      if (canonical) valid.add(canonical);
      else invalid.push(url);
    }
    return { valid: [...valid], invalid };
  }
}
