import type { ResearchConfig } from "./config";
import {
  EVIDENCE_CLASSES,
  type Claim,
  type ClassCoverage,
  type ClassStatus,
  type Competitor,
  type CustomerCount,
  type CustomerSize,
  type Dimension,
  type EvidenceClass,
  type EvidenceCoverage,
  type EvidenceLevel,
  type MarketSize,
  type Publisher,
  type Signal,
  type SignalKind,
} from "./contracts";
import { hostOf, normalizeUrl, siteOf } from "./ledger";

/**
 * Evidence coverage: how well each kind of evidence is covered, counted by
 * code from what was recorded. The model sorts a fact into its kind and says
 * who published the page; everything else here is arithmetic, so the same
 * records always give the same coverage.
 *
 * Two things are graded apart on purpose. A vendor's own page is the source
 * for what that vendor sells and charges. For what customers want, suffer or
 * pay it is marketing: those kinds of evidence count independent sites.
 */

export const CLASS_LABEL: Record<EvidenceClass, string> = {
  competitors: "competitors",
  pricing: "pricing",
  differentiation: "founder's difference",
  customer_pain: "customer pain",
  substitutes: "substitutes",
  willingness_to_pay: "paying customers",
  market_size: "market size",
  customer_size: "customer size",
  distribution: "distribution",
  regulation: "regulation",
  category: "category wording",
};

/** The kind of evidence a signal counts toward. A trend or anything else counts toward none. */
export const CLASS_OF_SIGNAL: Record<SignalKind, EvidenceClass | null> = {
  pain: "customer_pain",
  competitor_weakness: "customer_pain",
  payment: "willingness_to_pay",
  traction: "willingness_to_pay",
  substitute: "substitutes",
  distribution: "distribution",
  regulation: "regulation",
  category: "category",
  failure: "differentiation",
  trend: null,
  other: null,
};

/** The stage in which the program first searches for a kind of evidence. Whatever a stage leaves open, the next takes up. */
export const STAGE_OF_CLASS: Record<EvidenceClass, "scout" | "validate" | "deep"> = {
  competitors: "scout",
  differentiation: "scout",
  substitutes: "scout",
  category: "scout",
  market_size: "scout",
  pricing: "validate",
  customer_pain: "validate",
  willingness_to_pay: "validate",
  customer_size: "validate",
  distribution: "deep",
  regulation: "deep",
};

// ---------------------------------------------------------------------------
// Who published a source
// ---------------------------------------------------------------------------

/** Sites where buyers review software. A page there is not the vendor speaking, whatever the model took it for. */
const REVIEW_SITES = new Set([
  "g2.com",
  "getapp.com",
  "softwareadvice.com",
  "trustpilot.com",
  "trustradius.com",
  "producthunt.com",
  "omr.com",
  "sourceforge.net",
  "crozdesk.com",
  "saasworthy.com",
  "softwaresuggest.com",
  "gartner.com",
]);
const REVIEW_HOSTS = new Set(["apps.apple.com", "play.google.com", "apps.shopify.com", "workspace.google.com"]);
/** Capterra, GetApp and Trustpilot run one site per country. */
const REVIEW_BRANDS = ["capterra", "getapp", "softwareadvice", "trustpilot"];
/** Places where the people who would buy speak for themselves. */
const FORUM_SITES = new Set(["reddit.com", "quora.com", "ycombinator.com", "stackexchange.com", "facebook.com", "indiehackers.com"]);

/**
 * Who published `url`. Code decides what it can tell from the address: a page on a recorded competitor's
 * site is the vendor's, and a review site or a forum is not. Otherwise the model's reading stands.
 */
export function publisherOf(url: string, hint: Publisher | undefined, vendorSites: ReadonlySet<string>): Publisher {
  const site = siteOf(url);
  const host = hostOf(url);
  // Review sites and forums first: a competitor recorded with its review page as its address, or a
  // substitute such as a Facebook group, does not turn the whole site into a vendor's.
  if (host && REVIEW_HOSTS.has(host)) return "review_site";
  if (site && (REVIEW_SITES.has(site) || REVIEW_BRANDS.includes(site.split(".")[0]!))) return "review_site";
  if (site && FORUM_SITES.has(site)) return "buyer_or_user";
  if (site && vendorSites.has(site)) return "vendor";
  return hint ?? "other";
}

/** The sites of the recorded competitors: what they publish is a vendor speaking. */
export function vendorSitesOf(competitors: Competitor[]): Set<string> {
  return new Set(competitors.map((c) => siteOf(c.url)).filter((site): site is string => site !== null));
}

/** Every signal with who published its source and whether that makes it independent. */
export function annotateSignals(signals: Signal[], competitors: Competitor[]): Signal[] {
  const vendors = vendorSitesOf(competitors);
  return signals.map((signal) => {
    const publisher = publisherOf(signal.source, signal.publisher, vendors);
    return { ...signal, publisher, independent: publisher !== "vendor" };
  });
}

// ---------------------------------------------------------------------------
// Grading each kind of evidence
// ---------------------------------------------------------------------------

export interface EvidenceInput {
  competitors: Competitor[];
  marketSize: MarketSize[];
  customerCounts: CustomerCount[];
  customerSizes: CustomerSize[];
  signals: Signal[];
  /** The founder's target geographies. */
  geographies: string[];
  statedDifference: string | null;
  /** Searches made for products that already offer the founder's difference. */
  differenceSearches: number;
  spaceDeclaredEmpty: boolean;
}

export interface ClassEvidence {
  evidence_class: EvidenceClass;
  level: EvidenceLevel;
  facts: number;
  sources: number;
  independent_sources: number;
  note: string;
  /** False when there is nothing to look for, such as the founder's difference when the profile states none. */
  applies: boolean;
}

type Grading = Pick<ResearchConfig, "coverage" | "evidence">;

const hasPrice = (c: Competitor) => c.pricing.model !== "unknown" && (c.pricing.tiers.length > 0 || c.pricing.model === "custom");
const isProduct = (c: Competitor) => c.role !== "substitute";
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

function sitesOf(urls: Iterable<string>): Set<string> {
  const sites = new Set<string>();
  for (const url of urls) {
    const site = siteOf(url);
    if (site) sites.add(site);
  }
  return sites;
}

/** The facts of one kind counted in recorded signals: how many, and from how many sites of which sort. */
function countSignals(signals: Signal[], evidenceClass: EvidenceClass) {
  const own = signals.filter((s) => s.kind !== undefined && CLASS_OF_SIGNAL[s.kind] === evidenceClass);
  const sites = sitesOf(own.map((s) => s.source));
  const independent = sitesOf(own.filter((s) => s.independent !== false).map((s) => s.source));
  return { facts: own.length, sources: sites.size, independent: independent.size };
}

function levelFor(facts: number, independent: number, target: ResearchConfig["evidence"]["targets"][keyof ResearchConfig["evidence"]["targets"]]): EvidenceLevel {
  if (facts >= target.strong.facts && independent >= target.strong.independent) return "strong";
  if (facts >= target.covered.facts && independent >= target.covered.independent) return "medium";
  return facts > 0 ? "weak" : "unknown";
}

/**
 * How well each kind of evidence is covered by what is recorded. `signals` are expected with their
 * publisher set (`annotateSignals`); a signal without one counts as independent.
 */
export function gradeEvidence(input: EvidenceInput, config: Grading): ClassEvidence[] {
  const { competitors, signals } = input;
  const vendors = vendorSitesOf(competitors);
  const products = competitors.filter(isProduct);
  const out = new Map<EvidenceClass, ClassEvidence>();
  const put = (evidenceClass: EvidenceClass, level: EvidenceLevel, facts: number, cited: Iterable<string>, note: string, applies = true) => {
    const sites = sitesOf(cited);
    out.set(evidenceClass, {
      evidence_class: evidenceClass,
      level,
      facts,
      sources: sites.size,
      independent_sources: [...sites].filter((site) => !vendors.has(site)).length,
      note,
      applies,
    });
  };

  // Competitors: a vendor's own page is the right source for the fact that it exists and what it sells.
  {
    const want = config.coverage.minCompetitors;
    const n = competitors.length;
    const level: EvidenceLevel =
      n >= want || (input.spaceDeclaredEmpty && n > 0) ? "strong" : input.spaceDeclaredEmpty ? "medium" : n >= Math.ceil(want / 2) ? "medium" : n > 0 ? "weak" : "unknown";
    const empty = input.spaceDeclaredEmpty ? ", and the space was declared empty of direct competitors after searching" : "";
    put("competitors", level, n, competitors.flatMap((c) => c.sources), `${n} recorded, ${want} asked for${empty}`);
  }

  // Pricing: read from the vendors' own pages, so independence is not asked of it.
  {
    const want = config.coverage.minCompetitorsWithPricing;
    const priced = competitors.filter(hasPrice);
    const level: EvidenceLevel = priced.length >= want ? "strong" : priced.length > 0 ? "medium" : "unknown";
    put("pricing", level, priced.length, priced.flatMap((c) => c.sources), `prices for ${priced.length} of ${plural(competitors.length, "competitor")}, ${want} asked for`);
  }

  // The founder's difference: was it looked for, and were the products found checked for it.
  if (!input.statedDifference?.trim()) {
    put("differentiation", "unknown", 0, [], "the profile states no difference to check the competitors for", false);
  } else {
    const checked = products.filter((c) => c.offers_difference);
    const share = products.length > 0 ? checked.length / products.length : 0;
    const searches = input.differenceSearches;
    const failures = signals.filter((s) => s.kind === "failure");
    const level: EvidenceLevel =
      searches >= 2 && (share >= 0.8 || (products.length === 0 && input.spaceDeclaredEmpty))
        ? "strong"
        : searches >= 1 && share >= 0.5
          ? "medium"
          : searches >= 1 || checked.length > 0
            ? "weak"
            : "unknown";
    put(
      "differentiation",
      level,
      checked.length + failures.length,
      [...checked.map((c) => c.offers_difference!.source), ...failures.map((s) => s.source)],
      `${checked.length} of ${plural(products.length, "product")} checked for it, ${plural(searches, "search", "searches")} for who already offers it` +
        (failures.length > 0 ? `, ${plural(failures.length, "account")} of a similar product that failed` : ""),
    );
  }

  // Market size: the target customers counted in each of the founder's geographies, then published figures.
  {
    const key = (geography: string) => geography.trim().toLowerCase();
    const at = (match: CustomerCount["match"]) => new Set(input.customerCounts.filter((c) => c.match === match && c.count > 0).map((c) => key(c.geography)));
    const exact = at("target_segment");
    const broader = at("broader");
    const geographies = input.geographies.filter((g) => g.trim());
    const counted = geographies.filter((g) => exact.has(key(g)));
    const any = geographies.filter((g) => exact.has(key(g)) || broader.has(key(g)));
    const figures = input.marketSize.length;
    let level: EvidenceLevel;
    let note: string;
    if (geographies.length > 0) {
      level =
        counted.length === geographies.length
          ? "strong"
          : any.length === geographies.length || counted.length > 0
            ? "medium"
            : any.length > 0 || figures > 0
              ? "weak"
              : "unknown";
      const onlyBroader = any.filter((g) => !exact.has(key(g)));
      note =
        `target customers counted in ${counted.length} of ${plural(geographies.length, "geography", "geographies")}` +
        (onlyBroader.length > 0 ? `, only a broader count in ${onlyBroader.join(", ")}` : "") +
        `, ${plural(figures, "published market figure")}`;
    } else {
      const counts = input.customerCounts.filter((c) => c.match !== "narrower").length;
      level = counts > 0 && figures > 0 ? "strong" : counts > 0 || figures > 0 ? "medium" : "unknown";
      note = `${plural(counts, "customer count")} and ${plural(figures, "published market figure")}; the profile names no geography`;
    }
    put("market_size", level, input.customerCounts.length + figures, [...input.customerCounts.map((c) => c.source), ...input.marketSize.map((m) => m.source)], note);
  }

  // Customer size: what makes a per-user price comparable with a per-location one.
  {
    const sizes = input.customerSizes;
    const sites = sitesOf(sizes.map((s) => s.source));
    const independent = [...sites].filter((site) => !vendors.has(site)).length;
    put(
      "customer_size",
      levelFor(sizes.length, independent, config.evidence.targets.customer_size),
      sizes.length,
      sizes.map((s) => s.source),
      sizes.length > 0 ? `${plural(sizes.length, "sourced size")} of a typical customer` : "no source states how big a typical customer is",
    );
  }

  // The kinds counted in signals. What customers want, suffer and pay needs someone other than a vendor saying it.
  for (const evidenceClass of ["customer_pain", "substitutes", "willingness_to_pay", "distribution", "regulation", "category"] as const) {
    const counted = countSignals(signals, evidenceClass);
    let facts = counted.facts;
    const cited = signals.filter((s) => s.kind !== undefined && CLASS_OF_SIGNAL[s.kind] === evidenceClass).map((s) => s.source);
    let extra = "";
    if (evidenceClass === "substitutes") {
      // A substitute recorded like a competitor, such as a spreadsheet product, is a documented substitute too.
      const recorded = competitors.filter((c) => !isProduct(c));
      facts += recorded.length;
      cited.push(...recorded.flatMap((c) => c.sources));
    }
    let level = levelFor(facts, counted.independent, config.evidence.targets[evidenceClass]);
    if (evidenceClass === "willingness_to_pay" && level === "unknown" && competitors.some((c) => hasPrice(c) && c.pricing.tiers.some((t) => (t.price ?? 0) > 0))) {
      // Vendors charging for it shows a price exists, not that this customer pays it.
      level = "weak";
      extra = "; vendors charge for it, but no source shows a customer paying";
    }
    const vendorOnly = counted.sources - counted.independent;
    const note =
      facts === 0
        ? `nothing recorded${extra}`
        : `${plural(facts, "fact")} from ${plural(counted.independent, "independent site")}` + (vendorOnly > 0 ? ` and ${plural(vendorOnly, "vendor site")}` : "");
    const sites = sitesOf(cited);
    out.set(evidenceClass, {
      evidence_class: evidenceClass,
      level,
      facts,
      sources: sites.size,
      independent_sources: counted.independent,
      note,
      applies: true,
    });
  }

  return EVIDENCE_CLASSES.map((evidenceClass) => out.get(evidenceClass)!);
}

/** The three criteria block A's planner sets that are counted in signals. */
export function criteriaCounts(signals: Signal[], competitors: Competitor[]): { substitutes: number; buyer_payment_observations: number; category_sources: number } {
  const annotated = annotateSignals(signals, competitors);
  const substitutes = new Set<string>();
  for (const signal of annotated) {
    if (signal.kind !== "substitute") continue;
    substitutes.add((signal.subject?.trim() || siteOf(signal.source) || signal.source).toLowerCase());
  }
  for (const competitor of competitors) if (!isProduct(competitor)) substitutes.add(competitor.name.trim().toLowerCase());
  const independent = (kind: SignalKind) => annotated.filter((s) => s.kind === kind && s.independent !== false);
  return {
    substitutes: substitutes.size,
    // A vendor's list price alone is not a buyer paying: only a source that is not a vendor counts. One page counts once.
    buyer_payment_observations: new Set(independent("payment").map((s) => normalizeUrl(s.source) ?? s.source)).size,
    // Counted by publisher, so syndicated copies on one site count once.
    category_sources: sitesOf(independent("category").map((s) => s.source)).size,
  };
}

// ---------------------------------------------------------------------------
// Coverage: grading joined with what the searching did
// ---------------------------------------------------------------------------

export interface SearchState {
  /** Searches made for each kind of evidence. */
  searches: Partial<Record<EvidenceClass, number>>;
  /** Kinds searched from several angles without a recorded fact. */
  exhausted: ReadonlySet<EvidenceClass>;
  /** Kinds the research marked as something no web page holds. */
  notSearchable: ReadonlySet<EvidenceClass>;
}

export const NO_SEARCH_STATE: SearchState = { searches: {}, exhausted: new Set(), notSearchable: new Set() };

export function statusOf(evidence: ClassEvidence, state: SearchState): ClassStatus {
  if (!evidence.applies) return "not_applicable";
  if (evidence.level === "strong" || evidence.level === "medium") return "covered";
  if (state.notSearchable.has(evidence.evidence_class)) return "not_searchable";
  if (state.exhausted.has(evidence.evidence_class)) return "exhausted";
  return "open";
}

export function coverageOf(graded: ClassEvidence[], state: SearchState): ClassCoverage[] {
  return graded.map(({ applies: _, ...evidence }, i) => ({
    ...evidence,
    status: statusOf(graded[i]!, state),
    searches: state.searches[evidence.evidence_class] ?? 0,
  }));
}

export const openClasses = (classes: ClassCoverage[]): EvidenceClass[] => classes.filter((c) => c.status === "open").map((c) => c.evidence_class);

/** Coverage in one line, for the status under every tool result: the level of each kind, weakest first. */
export function evidenceLine(classes: ClassCoverage[]): string {
  const rank: Record<EvidenceLevel, number> = { unknown: 0, weak: 1, medium: 2, strong: 3 };
  const shown = classes
    .filter((c) => c.status !== "not_applicable")
    .sort((a, b) => rank[a.level] - rank[b.level])
    .map((c) => `${CLASS_LABEL[c.evidence_class]} ${c.level === "unknown" ? "none" : c.level}${c.status === "exhausted" ? " (searched out)" : c.status === "not_searchable" ? " (not searchable)" : ""}`);
  return `evidence: ${shown.join(", ")}`;
}

// ---------------------------------------------------------------------------
// The evidence matrix: how each claim stands
// ---------------------------------------------------------------------------

/** A claim as the plan states it, before any evidence. */
export type PlannedClaim = Pick<
  Claim,
  "id" | "claim" | "decision_check" | "required_evidence" | "evidence_classes" | "minimum_sources" | "independent_sources_required" | "searchable"
>;

/**
 * How each claim stands, counted from the signals recorded for it. A source is a page: two facts from one
 * page are one source. An independent source is a site that is not a vendor's.
 */
export function claimLedger(claims: PlannedClaim[], signals: Signal[]): Claim[] {
  return claims.map((claim) => {
    const tagged = (stance: "supports" | "contradicts") => signals.filter((s) => s.claims?.some((c) => c.id === claim.id && c.stance === stance));
    const pages = (list: Signal[]) => new Set(list.map((s) => normalizeUrl(s.source) ?? s.source));
    const supports = tagged("supports");
    const contradicts = tagged("contradicts");
    const supporting = pages(supports).size;
    const contradicting = pages(contradicts).size;
    const independent = sitesOf(supports.filter((s) => s.independent !== false).map((s) => s.source)).size;
    const min = Math.max(1, claim.minimum_sources);
    const minIndependent = Math.max(0, claim.independent_sources_required);

    let status: Claim["status"];
    let missing = "";
    if (supporting === 0 && contradicting === 0) {
      status = claim.searchable ? "no_evidence" : "not_searchable";
      missing = claim.searchable ? "nothing was recorded for or against it" : "no web page can settle it: it has to be tested with customers";
    } else if (supporting > 0 && contradicting > 0) {
      status = "mixed";
      missing = `${plural(supporting, "source")} for it and ${contradicting} against`;
    } else if (contradicting > 0) {
      status = "contradicted";
    } else if (supporting >= min && independent >= minIndependent) {
      status = "supported";
    } else {
      status = "under_evidenced";
      missing = [
        supporting < min ? `${supporting} of ${plural(min, "source")}` : "",
        independent < minIndependent ? `${independent} of ${plural(minIndependent, "independent source")}` : "",
      ]
        .filter(Boolean)
        .join(", ");
    }
    return {
      ...claim,
      status,
      supporting,
      contradicting,
      independent_sources: independent,
      missing,
      sources: [...new Set([...supports, ...contradicts].map((s) => s.source))],
    };
  });
}

// ---------------------------------------------------------------------------
// What the decision can rest on
// ---------------------------------------------------------------------------

/** The kinds of evidence each check of the decision rests on: the first decides, the others can only lower it. */
export const CLASSES_OF_DIMENSION: Record<Dimension, EvidenceClass[]> = {
  market: ["market_size"],
  competition: ["competitors", "substitutes"],
  differentiation: ["differentiation", "customer_pain"],
  unit_economics: ["pricing", "customer_size"],
  willingness_to_pay: ["willingness_to_pay"],
  founder_fit: [],
};

export interface DimensionEvidence {
  dimension: Dimension;
  level: EvidenceLevel;
  classes: EvidenceClass[];
  note: string;
}

/** How well the evidence behind each check is covered. The founder's fit rests on the profile and is not researched. */
export function dimensionEvidence(coverage: EvidenceCoverage): DimensionEvidence[] {
  const byClass = new Map(coverage.classes.map((c) => [c.evidence_class, c]));
  return (Object.keys(CLASSES_OF_DIMENSION) as Dimension[]).map((dimension) => {
    const classes = CLASSES_OF_DIMENSION[dimension];
    const [first, ...others] = classes.map((c) => byClass.get(c)).filter((c) => c !== undefined);
    if (!first) return { dimension, level: "unknown", classes, note: "Rests on what the profile says about the founder, which the research does not check." };
    const thin = others.filter((c) => c.status !== "not_applicable" && (c.level === "weak" || c.level === "unknown"));
    // Thin supporting evidence takes a strong reading down a step, never further.
    const level: EvidenceLevel = first.level === "strong" && thin.length > 0 ? "medium" : first.level;
    const part = (c: ClassCoverage) => `${CLASS_LABEL[c.evidence_class]}: ${c.level === "unknown" ? "none" : c.level} (${c.note})`;
    return { dimension, level, classes, note: [first, ...others].map(part).join("; ") };
  });
}

/** One word for how much the researched checks can carry. */
export function confidenceOf(evidence: DimensionEvidence[]): "high" | "medium" | "low" {
  const researched = evidence.filter((e) => e.classes.length > 0);
  const thin = researched.filter((e) => e.level === "weak" || e.level === "unknown").length;
  const strong = researched.filter((e) => e.level === "strong").length;
  if (thin >= 2) return "low";
  return thin === 0 && strong >= 3 ? "high" : "medium";
}
