import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { siteOf } from "../ledger";
import { asJson, structuredCall } from "../llm";
import type { SearchHit } from "../session";
import type { Company, TrackedCompetitor } from "./contracts";
import type { WatchLike } from "./keenable";
import type { OperateStore } from "./store";

/**
 * The scout's other job: finding competitors the research did not know.
 *
 * Keenable searches for alternatives to the competitors already known, and for
 * recent pages about the product's own category. A model reads the results
 * and names products that compete with ours; it sees titles, snippets and
 * URLs only, and must point at the result each name came from. Code then
 * looks for each one's own site and pricing page with one more search.
 *
 * A find is a candidate: it is listed with the page it was found on, and the
 * founder decides whether it is watched.
 */

export interface Candidate {
  name: string;
  /** What kind of product it is, in two to four words ("employee scheduling software"). Used to search for its own site. */
  kind: string;
  /** Why it competes with us, in one sentence. */
  why: string;
  /** The search result it was found in. */
  evidence_url: string;
}

export type Classifier = (input: { company: Company; hits: SearchHit[]; known: string[] }) => Promise<Candidate[]>;

/** Sites that write about products without being one. A competitor's own site is never one of these. */
const NOT_A_VENDOR =
  /(^|\.)(g2|capterra|getapp|softwareadvice|trustpilot|trustradius|producthunt|reddit|quora|youtube|medium|linkedin|facebook|x|twitter|instagram|tiktok|wikipedia|forbes|techradar|pcmag|zapier|hubspot|gartner|sourceforge|slashdot|alternativeto|saasworthy|crozdesk|softwaresuggest|financesonline|techcrunch|github|apple|google|substack|crunchbase|glassdoor|indeed)\.[a-z.]+$/i;
const PRICING_PAGE = /pric|preise|hinnoittelu|hinnasto|tarif|plans/i;
const MAX_NEW = 3;

const SYSTEM =
  "You help a founder keep track of who they compete with. You get the founder's product, the competitors already known, and web search results. " +
  "List products in the results that sell a comparable product to the same kind of customer and are not already known. " +
  "Use only what the results state: a product counts only when a result names it. Give the URL of the result that names it, exactly as given, " +
  "and what kind of product it is in two to four plain words, such as 'employee scheduling software'. " +
  "Leave out review sites, marketplaces, articles and agencies themselves; a product named inside an article counts. If nothing qualifies, return an empty list.";

/** The default classifier: one short model call over the search results. */
export function llmClassifier(client: Anthropic, model: string): Classifier {
  return async ({ company, hits, known }) => {
    const answer = await structuredCall(client, {
      step: "operate",
      model,
      effort: "low",
      system: SYSTEM,
      user: asJson({
        product: { name: company.name, one_liner: company.profile.one_liner, customer: company.profile.target_customer },
        already_known: known,
        results: hits.map((hit) => ({ title: hit.title, url: hit.url, snippet: hit.snippet.slice(0, 400) })),
      }),
      schema: z.object({ competitors: z.array(z.object({ name: z.string(), kind: z.string(), why: z.string(), evidence_url: z.string() })) }),
    });
    return answer.competitors;
  };
}

export interface DiscoverOutcome {
  searches: number;
  found: Array<{ name: string; url: string; pricing_url: string | null }>;
  detail: string;
}

const key = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "");
const slug = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

/** One round of looking for competitors not yet on the list. Saves the company. */
export async function discoverCompetitors(ctx: { company: Company; store: OperateStore; watch: WatchLike; now: Date; classify: Classifier | null }): Promise<DiscoverOutcome> {
  const { company, store, watch, now, classify } = ctx;
  const outcome: DiscoverOutcome = { searches: 0, found: [], detail: "" };
  if (!classify) return { ...outcome, detail: "Telling competitors from other search results needs ANTHROPIC_API_KEY." };

  // Alternatives to the two closest competitors, and what was written lately about the product's own kind.
  const rivals = company.competitors.filter((competitor) => competitor.status === "tracked" && competitor.overlap !== "substitute");
  const closest = [...rivals.filter((competitor) => competitor.overlap === "direct"), ...rivals].slice(0, 2);
  const lastRun = company.jobs.discover?.last_run_at;
  const since = new Date(lastRun ? Date.parse(lastRun) : now.getTime() - 90 * 86_400_000).toISOString().slice(0, 10);
  const queries: Array<{ query: string; publishedAfter?: string }> = [
    ...closest.map((competitor) => ({ query: `${competitor.name} alternatives` })),
    { query: company.profile.one_liner.slice(0, 160), publishedAfter: since },
  ];

  const hits = new Map<string, SearchHit>();
  let failure: string | null = null;
  for (const { query, publishedAfter } of queries) {
    const found = await watch.search(query, { maxResults: 8, ...(publishedAfter ? { publishedAfter } : {}) });
    outcome.searches += 1;
    if (!found.ok) {
      failure = found.message;
      continue;
    }
    for (const hit of found.value) if (!hits.has(hit.url)) hits.set(hit.url, hit);
  }
  // What the market watch found about competitors since the last look counts as results too.
  for (const signal of store.of(company.company_id, "market_signal")) {
    if (signal.data.area !== "competitors" || (lastRun && signal.recorded_at <= lastRun) || hits.has(signal.data.url)) continue;
    hits.set(signal.data.url, { title: signal.data.title, url: signal.data.url, snippet: signal.data.summary });
  }
  if (hits.size === 0) return { ...outcome, detail: failure ? `The searches failed: ${failure}` : "The searches found nothing." };

  const knownNames = company.competitors.map((competitor) => competitor.name);
  const knownSites = new Set(company.competitors.map((competitor) => siteOf(competitor.url)).filter(Boolean));
  const named = await classify({ company, hits: [...hits.values()], known: [...knownNames, company.name] });
  const fresh = named
    // Only names a result really carries, and never one already on the list.
    .filter((candidate) => hits.has(candidate.evidence_url) && candidate.name.trim().length > 1)
    .filter((candidate) => `${hits.get(candidate.evidence_url)!.title} ${hits.get(candidate.evidence_url)!.snippet}`.toLowerCase().includes(candidate.name.trim().toLowerCase()))
    .filter((candidate) => ![...knownNames, company.name].some((name) => key(name) === key(candidate.name)))
    .filter((candidate, i, all) => all.findIndex((other) => key(other.name) === key(candidate.name)) === i)
    .slice(0, MAX_NEW);

  const at = now.toISOString();
  const missed: string[] = [];
  for (const candidate of fresh) {
    // The product's own site: a result for its pricing on a site that carries its name ("getsling.com" for Sling).
    // Searching with the kind of product keeps namesakes out; a page that only writes about it is not its site.
    const pages = await watch.search(`${candidate.name} ${candidate.kind.trim().slice(0, 60)} pricing`, { maxResults: 8 });
    outcome.searches += 1;
    const name = key(candidate.name);
    const named_ = pages.ok && name.length >= 3 ? pages.value.filter((hit) => !NOT_A_VENDOR.test(new URL(hit.url).hostname) && key(new URL(hit.url).hostname.replace(/\.[a-z.]+$/, "")).includes(name)) : [];
    const home = named_[0] ?? null;
    if (!home) {
      missed.push(candidate.name);
      continue;
    }
    const site = siteOf(home.url);
    if (!site || knownSites.has(site)) continue;
    knownSites.add(site);
    const pricing = named_.find((hit) => siteOf(hit.url) === site && PRICING_PAGE.test(hit.url))?.url ?? null;
    const url = new URL(home.url).origin;
    const competitor: TrackedCompetitor = {
      competitor_id: slug(site) || slug(candidate.name),
      name: candidate.name.trim(),
      url,
      pricing_url: pricing,
      watched_tier: null,
      overlap: "unknown",
      status: "candidate",
      added_at: at,
      added_by: "scout",
      failures: 0,
      last_checked_at: null,
    };
    if (company.competitors.some((known) => known.competitor_id === competitor.competitor_id)) continue;
    company.competitors.push(competitor);
    store.append(company.company_id, {
      kind: "competitor_appeared",
      at,
      agent: "scout",
      source: { type: company.mode === "demo" ? "demo" : "keenable_search", url: candidate.evidence_url },
      data: { competitor_id: competitor.competitor_id, name: competitor.name, url, reason: candidate.why.trim().slice(0, 400) },
    });
    outcome.found.push({ name: competitor.name, url, pricing_url: pricing });
  }
  store.saveCompany(company);
  outcome.detail =
    outcome.found.length > 0
      ? `Found ${outcome.found.length} possible new competitor${outcome.found.length === 1 ? "" : "s"}: ${outcome.found.map((found) => found.name).join(", ")}. They are candidates until the founder has them watched.`
      : `${outcome.searches} searches, ${hits.size} results: no competitor that is not already on the list.`;
  if (missed.length > 0) outcome.detail += ` Named in the results, but their own sites were not found: ${missed.join(", ")}.`;
  return outcome;
}
