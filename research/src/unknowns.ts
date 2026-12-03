import type {
  ClassStatus,
  Competitor,
  CustomerCount,
  Dimension,
  Estimate,
  EvidenceClass,
  Gap,
  Grade,
  MarketReport,
  PriceScenarios,
  Suggestion,
} from "./contracts";

/**
 * The unknowns pipeline: what happens to a fact a check needed and did not get.
 *
 * Every such gap goes through the same steps, in code, with no model call:
 *
 *   1. collect   each gap gets a fixed id and the check it bears on
 *   2. route     derive it, search again, assume, ask the founder, test with customers, or leave it open
 *   3. estimate  where code can compute a value from facts the research already checked
 *   4. grade     by where the estimate's inputs come from
 *   5. apply     the verdict reads an estimate only when its grade is one that counts
 *   6. publish   one list in the decision (`gaps`), so nothing unknown is left unsaid
 *
 * How each kind of value is treated:
 *
 *   fact                 on a page, checked by code         used by the rules
 *   founder              stated in the confirmed profile    used by the rules
 *   estimate, derived    computed from checked facts        used, and the check is marked as estimated
 *   estimate, proxy      one input is borrowed from         used, marked, and confidence drops a step
 *                        another scope (another country)
 *   estimate, assumed    an input has no source             shown with its range, never used
 *   suggestion           our proposal for a value only      never used: it goes into the question
 *                        the founder sets
 *   unknown              nothing                            the check stays unknown
 *
 * An estimate fills a gap and nothing else. Where the fact exists, the fact is used and no estimate is made.
 * An estimate is recomputed on every run, so a later round that finds the fact, or gets the founder's
 * answer, drops it with no further logic.
 */

export { GAP_STATUSES, GRADES, ROUTES } from "./contracts";
export type { Estimate, Gap, GapStatus, Grade, Route, Suggestion } from "./contracts";

export interface PriceStats {
  count: number;
  min: number;
  median: number;
  max: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};
const key = (text: string) => text.trim().toLowerCase();
const percent = (share: number) => `${Math.round(share * 1000) / 10}%`;
const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

// ---------------------------------------------------------------------------
// Estimators. Each fills one kind of gap, from facts the research already checked.
// ---------------------------------------------------------------------------

type Unused = Omit<Estimate, "used">;

/**
 * What a comparable product costs one customer a month, when too few competitors charge the founder's way
 * to compare their list prices: each competitor's plan priced for a typical team (`priceScenarios`).
 * "derived" when a source states the team size, "assumed" when the size is a default.
 * null when fewer than `minPricePoints` plans can be priced for a team.
 */
export function estimateMarketPrice(scenarios: PriceScenarios | null | undefined, competitors: Competitor[], minPricePoints: number): Unused | null {
  if (!scenarios?.typical || scenarios.typical.count < minPricePoints) return null;
  const { small, typical, large } = scenarios.team_sizes;
  const sourced = scenarios.basis === "sourced";
  const sourceOf = (name: string) => competitors.find((c) => key(c.name) === key(name))?.sources[0] ?? null;
  const low = round2(median(scenarios.plans.map((plan) => plan.monthly.small)));
  const high = round2(median(scenarios.plans.map((plan) => plan.monthly.large)));
  return {
    value: scenarios.typical.median,
    low: Math.min(low, high),
    high: Math.max(low, high),
    unit: "per customer per month",
    currency: scenarios.currency,
    grade: sourced ? "derived" : "assumed",
    formula:
      `The median of ${scenarios.typical.count} competitor plans, each priced for a team of ${people(typical)}: ` +
      "a price per user times the team size, a flat price as it stands.",
    inputs: [
      { label: "people in a typical customer's team", value: typical, source: scenarios.size_sources[0] ?? null },
      ...scenarios.plans.map((plan) => ({
        label: `${plan.competitor}, ${plan.plan} (${plan.charged === "per_head" ? "per user" : "flat"}), a month for that team`,
        value: plan.monthly.typical,
        source: sourceOf(plan.competitor),
      })),
    ],
    assumption: sourced
      ? `A typical customer has ${people(typical)}, as the research sourced.`
      : `A typical customer has ${people(typical)}. No source states this: it is a default.`,
    verify: `Confirm how many people a typical customer has. The price moves from ${low} to ${high} ${scenarios.currency} between ${small} and ${large} people.`,
  };
}

/**
 * How many target customers there are in a geography where only a broader population was counted: that
 * count times the share the target segment has of the broader population where both were counted.
 * Always "proxy": the share is borrowed from another geography.
 */
export function estimateTargetCustomers(report: Pick<MarketReport, "customer_counts" | "addressable_customers">): Array<{ geography: string; estimate: Unused }> {
  const addressable = report.addressable_customers;
  if (!addressable || addressable.broader_geographies.length === 0) return [];

  // The smallest broader count per geography is the closest to the target segment: the same choice the report makes.
  const broaderAt = new Map<string, CustomerCount>();
  for (const count of report.customer_counts ?? []) {
    if (count.match !== "broader" || !(count.count > 0)) continue;
    const held = broaderAt.get(key(count.geography));
    if (!held || count.count < held.count) broaderAt.set(key(count.geography), count);
  }
  const references = addressable.by_geography.flatMap((target) => {
    const broader = target.match === "target_segment" ? broaderAt.get(key(target.geography)) : undefined;
    return broader && target.count > 0 && target.count <= broader.count ? [{ target, broader, share: target.count / broader.count }] : [];
  });
  if (references.length === 0) return [];

  const shares = references.map((r) => r.share);
  const share = median(shares);
  const [lowest, highest] = [Math.min(...shares), Math.max(...shares)];
  const where = references.map((r) => r.target.geography).join(", ");

  return addressable.broader_geographies.flatMap((geography) => {
    const counted = addressable.by_geography.find((c) => key(c.geography) === key(geography));
    if (!counted || !(counted.count > 0)) return [];
    const estimate: Unused = {
      value: Math.round(counted.count * share),
      ...(highest > lowest ? { low: Math.round(counted.count * lowest), high: Math.round(counted.count * highest) } : {}),
      unit: "customers",
      grade: "proxy",
      formula:
        `${counted.count.toLocaleString("en-US")} ${counted.segment} in ${counted.geography} × ${percent(share)}, ` +
        `the share the target segment has of the broader count in ${where}.`,
      inputs: [
        { label: `${counted.segment} in ${counted.geography}`, value: counted.count, source: counted.source, quote: counted.quote },
        ...references.flatMap((r) => [
          { label: `${r.target.segment} in ${r.target.geography}`, value: r.target.count, source: r.target.source, quote: r.target.quote },
          { label: `${r.broader.segment} in ${r.broader.geography}`, value: r.broader.count, source: r.broader.source, quote: r.broader.quote },
        ]),
      ],
      assumption:
        `The target segment is the same share of the broader count in ${counted.geography} as in ${where}, ` +
        "and the broader counts cover the same kinds of business.",
      verify: `Find a count of the target segment in ${counted.geography} itself, for example from a trade body or a business directory.`,
    };
    return [{ geography: counted.geography, estimate }];
  });
}

/**
 * A price to put to the founder when the profile names none: the higher of the price floor and the median
 * competitor price, rounded up to a whole unit. null when neither is known.
 */
export function suggestPrice(input: {
  priceFloor: number | null;
  marketMedian: number | null;
  /** What the median is the median of: "comparable competitor plans", "competitor plans priced for a team of 8 people". */
  marketIs: string;
  currency: string;
}): Suggestion | null {
  const { priceFloor, marketMedian, currency } = input;
  if (priceFloor === null && marketMedian === null) return null;
  const value = Math.ceil(Math.max(priceFloor ?? 0, marketMedian ?? 0));
  if (!(value > 0)) return null;
  return {
    value,
    currency,
    formula:
      priceFloor !== null && marketMedian !== null
        ? "The higher of the price floor and the median competitor price, rounded up."
        : priceFloor !== null
          ? "The price floor, rounded up. No competitor price was there to set next to it."
          : "The median competitor price, rounded up. The cost of serving a customer is not known.",
    inputs: [
      ...(priceFloor !== null ? [{ label: "price floor: the cost of serving one customer at the target margin", value: priceFloor, source: "profile" }] : []),
      ...(marketMedian !== null ? [{ label: `median of ${input.marketIs}`, value: marketMedian, source: null }] : []),
    ],
  };
}

// ---------------------------------------------------------------------------
// The pipeline
// ---------------------------------------------------------------------------

export interface FactEstimates {
  /** null when like-for-like prices exist, or when too few plans can be priced for a team. */
  marketPrice: Unused | null;
  targetCustomers: Array<{ geography: string; estimate: Unused }>;
}

/**
 * Steps 3 and 4, before the checks run: the estimates the checks may read. One is made only where its fact
 * is missing.
 */
export function estimateFacts(input: {
  report: MarketReport;
  comparablePrices: PriceStats | null;
  scenarios: PriceScenarios | null | undefined;
  minPricePoints: number;
}): FactEstimates {
  return {
    marketPrice: input.comparablePrices === null ? estimateMarketPrice(input.scenarios, input.report.competitors, input.minPricePoints) : null,
    targetCustomers: estimateTargetCustomers(input.report),
  };
}

/** True when the verdict may read an estimate of this grade. An assumed one is never read, whatever the setting. */
export const counts = (grade: Grade, counted: readonly Grade[]): boolean => grade !== "assumed" && counted.includes(grade);

export interface GapFacts {
  report: MarketReport;
  currency: string;
  /** The profile's target geographies, in its order. */
  geographies: string[];
  comparablePrices: PriceStats | null;
  /** The profile lists at least one cost of serving a customer. */
  hasUnitCosts: boolean;
  unitCost: number | null;
  priceFloor: number | null;
  founderPrice: number | null;
  targetGrossMargin: number;
  /** The words the price is asked for in, when the fact sheet already asks. Otherwise a plain question is used. */
  priceQuestion?: string;
  /** Why each check that could not be settled could not. Absent for a check that was settled. */
  unsettled: Partial<Record<Dimension, string>>;
  estimates: FactEstimates;
  /** Ids of the gaps whose estimate a rule of the decision read. */
  used: ReadonlySet<string>;
}

const OPEN_CLAIMS = new Set(["under_evidenced", "no_evidence", "not_searchable", "mixed"]);

/**
 * Steps 1, 2 and 6, after the checks ran: every gap, what was done about it, and the estimate where there is one.
 */
export function collectGaps(facts: GapFacts): Gap[] {
  const { report, estimates, used } = facts;
  const gaps: Gap[] = [];

  const statusOf = new Map<EvidenceClass, ClassStatus>((report.evidence_coverage?.classes ?? []).map((c) => [c.evidence_class, c.status]));
  const links = (dimension: Dimension, classes: EvidenceClass[]): NonNullable<Gap["links"]> => {
    const questions = (report.open_questions ?? []).filter((q) => q.evidence_class !== null && classes.includes(q.evidence_class)).map((q) => q.id);
    const claims = (report.claims ?? []).filter((c) => c.decision_check === dimension && OPEN_CLAIMS.has(c.status)).map((c) => c.id);
    return {
      ...(classes.length > 0 ? { evidence_classes: classes } : {}),
      ...(questions.length > 0 ? { open_question_ids: questions } : {}),
      ...(claims.length > 0 ? { claim_ids: claims } : {}),
    };
  };
  /**
   * For a fact only the research can find. A kind of evidence still open goes back in the queue; one no page
   * can settle goes to the customers; one searched without result stays open. A report from before the
   * evidence was graded says nothing, and the next round searches again.
   */
  const researched = (classes: EvidenceClass[]): Pick<Gap, "route" | "status"> => {
    const statuses = classes.map((c) => statusOf.get(c)).filter((s) => s !== undefined);
    if (statuses.length === 0 || statuses.includes("open")) return { route: "search", status: "queued" };
    if (statuses.includes("not_searchable")) return { route: "test_with_customers", status: "asked" };
    return { route: "open", status: "open" };
  };
  const estimated = (id: string, estimate: Unused): Pick<Gap, "route" | "status" | "estimate" | "question"> => {
    const isUsed = used.has(id) && estimate.grade !== "assumed";
    return {
      route: estimate.grade === "assumed" ? "assume" : "derive",
      status: "estimated",
      estimate: { ...estimate, used: isUsed },
      ...(isUsed ? { question: estimate.verify } : {}),
    };
  };

  // What a comparable product costs one customer a month.
  if (facts.comparablePrices === null) {
    const classes: EvidenceClass[] = ["pricing", "customer_size"];
    const estimate = estimates.marketPrice;
    gaps.push({
      id: "market_price",
      dimension: "unit_economics",
      fact: "What a comparable product costs one customer a month: too few competitors charge the way the founder does to compare their list prices.",
      ...(estimate ? estimated("market_price", estimate) : researched(classes)),
      links: links("unit_economics", classes),
    });
  }

  // How many target customers there are, per geography.
  const addressable = report.addressable_customers ?? null;
  const uncounted = addressable ? [...addressable.broader_geographies, ...addressable.missing_geographies] : facts.geographies;
  for (const geography of uncounted) {
    const id = `target_customers:${geography}`;
    const estimate = estimates.targetCustomers.find((e) => key(e.geography) === key(geography))?.estimate;
    const onlyBroader = addressable?.broader_geographies.some((g) => key(g) === key(geography)) ?? false;
    gaps.push({
      id,
      dimension: "market",
      fact: onlyBroader
        ? `How many target customers there are in ${geography}: only a broader population was counted there.`
        : `How many target customers there are in ${geography}: no count was found.`,
      ...(estimate ? estimated(id, estimate) : researched(["market_size"])),
      links: links("market", ["market_size"]),
    });
  }

  // What only the founder knows or decides.
  if (facts.founderPrice === null) {
    const market = facts.comparablePrices
      ? { median: facts.comparablePrices.median, is: "comparable competitor plans" }
      : estimates.marketPrice && used.has("market_price") && estimates.marketPrice.grade !== "assumed"
        ? { median: estimates.marketPrice.value, is: "competitor plans priced for a typical customer's team" }
        : null;
    const suggestion = suggestPrice({ priceFloor: facts.priceFloor, marketMedian: market?.median ?? null, marketIs: market?.is ?? "", currency: facts.currency });
    const margin = `${Math.round(facts.targetGrossMargin * 100)}%`;
    const known = [
      ...(market ? [`${market.is} cost about ${round2(market.median)} ${facts.currency} a month`] : []),
      ...(facts.priceFloor !== null ? [`anything from ${round2(facts.priceFloor)} ${facts.currency} covers your cost at a ${margin} margin`] : []),
    ];
    // A market price no rule reads is still worth showing the founder, as what it is.
    const unread = market === null ? estimates.marketPrice : null;
    const aside =
      unread && unread.low !== undefined && unread.high !== undefined
        ? ` If a typical customer has ${people(unread.inputs[0]!.value)}${unread.grade === "assumed" ? ", which no source states" : ""}, ` +
          `competitor plans would cost about ${unread.low} to ${unread.high} ${facts.currency} a month.`
        : "";
    const proposal = suggestion ? ` ${suggestion.value} ${suggestion.currency} would ${known.length > 1 ? "fit both" : "be a starting point"}.` : "";
    const lead = known.join(", and ");
    gaps.push({
      id: "founder_price",
      dimension: "unit_economics",
      fact: "The price the founder will charge one customer.",
      route: "ask_founder",
      status: "asked",
      ...(suggestion ? { suggestion } : {}),
      question: `${lead ? `${lead[0]!.toUpperCase()}${lead.slice(1)}. ` : ""}${facts.priceQuestion?.trim() || "What will you charge one customer a month?"}${proposal}${aside}`,
    });
  }
  if (!facts.hasUnitCosts) {
    gaps.push({
      id: "unit_cost",
      dimension: "unit_economics",
      fact: "What it costs to serve one customer for a month.",
      route: "ask_founder",
      status: "asked",
      question: "What does it cost you to serve one customer for a month, and what is that cost made of?",
    });
  } else if (facts.unitCost === null) {
    gaps.push({
      id: "units_per_customer",
      dimension: "unit_economics",
      fact: "How much of each cost one customer uses in a month, so the costs add up to a cost per customer.",
      route: "ask_founder",
      status: "asked",
      question: "For each of your costs, how many units does one customer use in a month?",
    });
  }
  if (facts.unsettled.differentiation !== undefined) {
    gaps.push({
      id: "stated_difference",
      dimension: "differentiation",
      fact: facts.unsettled.differentiation,
      route: "ask_founder",
      status: "asked",
      question: "What does your product do that the closest competitors do not?",
      links: links("differentiation", []),
    });
  }
  if (facts.unsettled.founder_fit !== undefined) {
    gaps.push({
      id: "founder_edge",
      dimension: "founder_fit",
      fact: facts.unsettled.founder_fit,
      route: "ask_founder",
      status: "asked",
      question: "What gives you an edge here: experience in this industry, access to these customers, or a cheap way to reach them?",
    });
  }

  // What only the research can find.
  const searched: Array<[Dimension, string, EvidenceClass[]]> = [
    ["market", "market_figure", ["market_size"]],
    ["competition", "competitors_found", ["competitors"]],
    ["willingness_to_pay", "payment_sign", ["willingness_to_pay"]],
  ];
  for (const [dimension, id, classes] of searched) {
    const why = facts.unsettled[dimension];
    if (why === undefined) continue;
    gaps.push({ id, dimension, fact: why, ...researched(classes), links: links(dimension, classes) });
  }

  return gaps.map((gap) => (gap.links && Object.keys(gap.links).length === 0 ? (({ links: _, ...rest }) => rest)(gap) : gap));
}

/** The checks whose result rests on an estimate. */
export function estimatedChecks(gaps: Gap[]): Dimension[] {
  return [...new Set(gaps.filter((gap) => gap.estimate?.used).map((gap) => gap.dimension))];
}

/** One sentence per estimate the verdict rests on, for the summary. */
export function assumptionsOf(gaps: Gap[]): string[] {
  return gaps.filter((gap) => gap.estimate?.used).map((gap) => gap.estimate!.assumption);
}

/** True when the verdict rests on an estimate that borrows from another scope: confidence in it drops a step. */
export const restsOnProxy = (gaps: Gap[]): boolean => gaps.some((gap) => gap.estimate?.used && gap.estimate.grade === "proxy");
