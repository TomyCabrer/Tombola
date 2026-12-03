import type { StageName } from "./config";
import type { EvidenceClass, EvidenceLevel } from "./contracts";
import { normalizeUrl, siteOf } from "./ledger";

/**
 * What each search brought in. The research is steered by marginal yield, not
 * by a fixed number of queries: a family of searches that keeps returning the
 * same pages, or that leads to no recorded fact, is a branch to stop, and the
 * budget goes to the evidence that is still missing.
 *
 * A recorded fact is credited to the search that first returned the page it
 * cites, so a search is judged by what was recorded from its results and not
 * by how many results it had.
 */

export interface SearchYield {
  /** Position in the run, from 1. */
  n: number;
  stage: StageName | null;
  /** "program": made by code from the plan, before the model's turn. "model": made by the research model. */
  by: "program" | "model";
  family: EvidenceClass | null;
  language?: string;
  intent?: string;
  query: string;
  results: number;
  /** Results no earlier search of this run had returned. */
  new_urls: number;
  /** Sites no earlier search of this run had returned: new companies, publishers, communities. */
  new_sites: number;
  /** Pages read from its results. */
  pages_read: number;
  /** Records accepted that cite a page it was the first to return. */
  facts: number;
}

export interface FamilyYield {
  family: EvidenceClass;
  searches: number;
  results: number;
  new_urls: number;
  new_sites: number;
  pages_read: number;
  facts: number;
  /** Searches plus pages read, per recorded fact. null when nothing was recorded from this family. */
  units_per_fact: number | null;
  /** The last searches of the family returned next to nothing new. */
  repeating: boolean;
  /** Searched from several angles without a recorded fact while the evidence stayed uncovered. */
  exhausted: boolean;
}

export interface SearchMeta {
  family?: EvidenceClass | undefined;
  by?: "program" | "model" | undefined;
  language?: string | undefined;
  intent?: string | undefined;
}

export class YieldLog {
  readonly searches: SearchYield[] = [];
  /** The stage searches are being made in. Set by the research engine. */
  stage: StageName | null = null;

  /** Normalised URL to the index, in `searches`, of the search that first returned it. */
  private readonly origin = new Map<string, number>();
  private readonly sites = new Set<string>();
  private readonly read = new Set<string>();
  /** Per search, the records already credited to it, so one record citing two of its pages counts once. */
  private readonly credited = new Map<number, Set<string>>();
  private readonly exhaustedFamilies = new Set<EvidenceClass>();

  noteSearch(query: string, urls: string[], meta: SearchMeta = {}): SearchYield {
    const index = this.searches.length;
    let newUrls = 0;
    let newSites = 0;
    for (const url of urls) {
      const key = normalizeUrl(url);
      if (!key) continue;
      if (!this.origin.has(key)) {
        this.origin.set(key, index);
        newUrls++;
      }
      const site = siteOf(url);
      if (site && !this.sites.has(site)) {
        this.sites.add(site);
        newSites++;
      }
    }
    const entry: SearchYield = {
      n: index + 1,
      stage: this.stage,
      by: meta.by ?? "model",
      family: meta.family ?? null,
      ...(meta.language ? { language: meta.language } : {}),
      ...(meta.intent ? { intent: meta.intent } : {}),
      query,
      results: urls.length,
      new_urls: newUrls,
      new_sites: newSites,
      pages_read: 0,
      facts: 0,
    };
    this.searches.push(entry);
    return entry;
  }

  /** A page was read: the search that found it gets the read. A page read twice counts once. */
  noteRead(url: string): void {
    const key = normalizeUrl(url);
    if (!key || this.read.has(key)) return;
    this.read.add(key);
    const index = this.origin.get(key);
    if (index !== undefined) this.searches[index]!.pages_read++;
  }

  /** A record citing `urls` was accepted: each search that first returned one of them gets one fact. */
  credit(urls: Iterable<string>, record: string): void {
    const indexes = new Set<number>();
    for (const url of urls) {
      const index = this.origin.get(normalizeUrl(url) ?? "");
      if (index !== undefined) indexes.add(index);
    }
    for (const index of indexes) {
      const held = this.credited.get(index) ?? new Set<string>();
      if (held.has(record)) continue;
      held.add(record);
      this.credited.set(index, held);
      this.searches[index]!.facts++;
    }
  }

  searchesFor(family: EvidenceClass): SearchYield[] {
    return this.searches.filter((s) => s.family === family);
  }

  /** How many searches each family has had. */
  counts(): Partial<Record<EvidenceClass, number>> {
    const counts: Partial<Record<EvidenceClass, number>> = {};
    for (const search of this.searches) if (search.family) counts[search.family] = (counts[search.family] ?? 0) + 1;
    return counts;
  }

  /** True when the last `window` searches of the family together returned at most one page not seen before. */
  isRepeating(family: EvidenceClass, window: number): boolean {
    const own = this.searchesFor(family);
    if (own.length < window) return false;
    return own.slice(-window).reduce((sum, s) => sum + s.new_urls, 0) <= 1;
  }

  isExhausted(family: EvidenceClass): boolean {
    return this.exhaustedFamilies.has(family);
  }

  get exhausted(): ReadonlySet<EvidenceClass> {
    return this.exhaustedFamilies;
  }

  /**
   * Called when a stage ends, with the level each kind of evidence has reached. A family that is still not
   * covered after `giveUpAfter` searches, the last `window` of which led to no recorded fact, is exhausted:
   * the next stage does not search it the same way again. Returns the families newly marked. A family in
   * `keep` is never marked: what it still lacks is on pages already known, not behind another search.
   */
  closeStage(
    levels: Partial<Record<EvidenceClass, EvidenceLevel>>,
    giveUpAfter: Record<EvidenceClass, number>,
    window: number,
    keep: ReadonlySet<EvidenceClass> = new Set(),
  ): EvidenceClass[] {
    const marked: EvidenceClass[] = [];
    for (const family of Object.keys(giveUpAfter) as EvidenceClass[]) {
      if (this.exhaustedFamilies.has(family) || keep.has(family)) continue;
      const level = levels[family];
      if (level === "strong" || level === "medium") continue;
      const own = this.searchesFor(family);
      if (own.length < giveUpAfter[family]) continue;
      const recent = own.slice(-Math.min(window, own.length));
      if (recent.every((s) => s.facts === 0)) {
        this.exhaustedFamilies.add(family);
        marked.push(family);
      }
    }
    return marked;
  }

  families(window: number): FamilyYield[] {
    const seen: EvidenceClass[] = [];
    for (const search of this.searches) if (search.family && !seen.includes(search.family)) seen.push(search.family);
    return seen.map((family) => {
      const own = this.searchesFor(family);
      const sum = (pick: (s: SearchYield) => number) => own.reduce((total, s) => total + pick(s), 0);
      const facts = sum((s) => s.facts);
      const units = own.length + sum((s) => s.pages_read);
      return {
        family,
        searches: own.length,
        results: sum((s) => s.results),
        new_urls: sum((s) => s.new_urls),
        new_sites: sum((s) => s.new_sites),
        pages_read: sum((s) => s.pages_read),
        facts,
        units_per_fact: facts > 0 ? Math.round((units / facts) * 10) / 10 : null,
        repeating: this.isRepeating(family, window),
        exhausted: this.exhaustedFamilies.has(family),
      };
    });
  }
}
