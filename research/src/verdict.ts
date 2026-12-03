import { z } from "zod";
import type { ResearchConfig } from "./config";
import {
  DIMENSIONS,
  type BuildDecision,
  type CheckResult,
  type Competitor,
  type DecisionMetrics,
  type Dimension,
  type Flag,
  type FlagKind,
  type IdeaProfile,
  type Level,
  type MarketReport,
  type Score,
} from "./contracts";
import { confidenceOf, dimensionEvidence, type DimensionEvidence } from "./evidence";
import { normalizeUrl } from "./ledger";
import { priceScenarios } from "./normalize";
import { assumptionsOf, collectGaps, counts, estimateFacts, estimatedChecks, restsOnProxy, type Gap } from "./unknowns";

/**
 * "Do we keep building?" as a program.
 *
 * The model reads the profile and the market report and fills in a fact sheet
 * (`Assessment`): categories and pointers into the report, no scores and no
 * arithmetic. `judge` computes the numbers and runs six checks, one per
 * dimension. Each check passes, is weak, fails or is unknown, and every check
 * that does not pass says why, with advice. The verdict follows from the
 * checks, so the same fact sheet always gives the same verdict.
 *
 * - weak: bad but not fatal, with advice but no single target that fixes it.
 * - fail, fixable: the founder can change it, and the advice states the target.
 * - fail: evidence against the idea with nothing to change it to.
 * - unknown: the evidence could not settle it. Never counted as evidence against.
 *
 * Only a fail with nothing to change it to gives "no". Weak points and unknowns
 * can keep an idea from a "yes", but they never turn it into a "no".
 */

// ---------------------------------------------------------------------------
// Levels
// ---------------------------------------------------------------------------

/** What each level means and what happens next. Shown to the founder and to the other blocks. */
export const LEVEL_MEANING: Record<Level, { label: string; meaning: string; next: string }> = {
  yes: {
    label: "Yes",
    meaning: "Enough checks pass and none fails. Any weak points are listed, weakest first.",
    next: "Go to the proposition (block C). The weak points go into its risks.",
  },
  not_yet: {
    label: "Not yet",
    meaning: "Nothing rules the idea out, but it is not a yes: a check fails on something the founder can change, or too few checks pass.",
    next: "The founder makes the changes or strengthens the weak points, the profile is updated and the decision runs again.",
  },
  no: {
    label: "No",
    meaning: "A check fails with nothing to change it to: the evidence is against the idea as it stands.",
    next: "Back to the founder with the reason and advice for each check, and two or three pivots.",
  },
  cannot_tell: {
    label: "Can't tell yet",
    meaning: "Too much could not be verified to give a verdict.",
    next: "The founder answers the questions and the decision runs again.",
  },
};

// ---------------------------------------------------------------------------
// Fact sheet: what the model fills in
// ---------------------------------------------------------------------------

const note = z.string().describe("One line a non-technical founder can follow, saying what this answer rests on");
const sources = z
  .array(z.string())
  .describe("URLs from the market report that support this answer; empty when it rests on what the founder stated");
const amount = z.object({
  amount: z.number().describe("The number as the profile states it"),
  period: z.enum(["month", "year"]),
  currency: z.string().describe("ISO code such as EUR"),
});

export const AssessmentSchema = z.object({
  market: z.object({
    figure_index: z
      .number()
      .int()
      .nullable()
      .describe(
        "`index` of the market-size figure whose scope is closest to this idea's customer segment and geography. null when no figure covers this market.",
      ),
    trend: z
      .enum(["growing", "stable", "shrinking", "unknown"])
      .describe('Direction of demand according to the report\'s sourced figures and signals. "unknown" when they do not say.'),
    revenue_goal: amount
      .nullable()
      .describe("The founder's revenue goal as the profile states it. Do not annualise or convert. null when the profile gives no number."),
    note,
    sources,
  }),
  competition: z.object({
    rivals: z
      .array(
        z.object({
          name: z.string().describe("Exactly as in the report"),
          overlap: z
            .enum(["direct", "adjacent", "substitute"])
            .describe(
              "direct: a business of the founder's target kind, in one of the founder's geographies, can buy it today for this problem. " +
                "That covers a general product the target customer can use as well as one built only for them, and every competitor the founder named, " +
                "unless the report shows it is not sold to this customer. " +
                "adjacent: it solves the same problem but the report shows it is not sold to this customer: only in other countries, or only to much larger companies. " +
                "substitute: a different kind of solution customers use instead, such as a spreadsheet or a group chat.",
            ),
          scale: z
            .enum(["incumbent", "funded", "small", "unknown"])
            .describe(
              "Answer from the report, not from what you know about the company. " +
                "incumbent: the report states a fact showing an established leader, such as its number of customers. " +
                "funded: the report states venture funding, an acquisition or a parent company. " +
                "small: the report shows an independent or early product. unknown: the report does not say.",
            ),
          scale_source: z
            .string()
            .nullable()
            .describe("For incumbent and funded: the URL in the report of the page that states the fact. null for small and unknown."),
          comparable_tier: z
            .string()
            .nullable()
            .describe(
              "Name, exactly as in the report, of the cheapest paid plan with a public price that does what this idea does and is charged in a comparable way; " +
                "when the report does not say which plans include it, the cheapest paid plan. " +
                "A flat price per account, per company or per location is comparable with a price per location: for a business with one site they are the same thing. " +
                "A price per user or per employee is comparable only with a founder price per user. " +
                "When the plan has a monthly-billed and an annually-billed price, take the monthly-billed one. null when no plan qualifies.",
            ),
        }),
      )
      .describe("One entry per competitor in the report"),
    gap: z
      .enum(["clear", "partial", "none", "unknown"])
      .describe(
        "Whether the report shows a customer group or need the direct competitors leave unserved. clear: a signal or a competitor record names it. " +
          "partial: a signal or a competitor record implies it, for example a complaint, or who the competitors say they sell to. " +
          "none: the direct competitors cover this idea's customer and need. unknown: the report has fewer than two direct competitors to judge from. " +
          "For clear and partial, `sources` holds the URL of the signal or record.",
      ),
    gap_description: z.string().describe("The unserved group or need in one sentence; empty when gap is none or unknown"),
    note,
    sources,
  }),
  differentiation: z.object({
    stated_difference: z
      .string()
      .nullable()
      .describe(
        "What the profile says this product does that the alternatives do not, in the founder's own words. " +
          "null when the profile states none. Do not infer one and do not add to it.",
      ),
    offered_by: z
      .array(
        z.object({
          name: z.string().describe("Exactly as in the report"),
          evidence: z.string().describe("What the report says this competitor offers, in one line"),
          source: z.string().nullable().describe("URL from this competitor's record in the report"),
        }),
      )
      .describe(
        "Every competitor whose record in the report shows that it already offers the stated difference, all of it. " +
          "A competitor whose `offers_difference` is \"partly\" offers only the part named in its `covers`: leave it out, the program counts it. " +
          "Empty when the report shows none, or when the profile states no difference.",
      ),
    angle: z
      .enum(["clear", "partial", "none", "unknown"])
      .describe(
        "The stated difference against what the direct competitors already offer. " +
          "none: a direct competitor already offers it, so `offered_by` names at least one. " +
          "partial: no competitor in the report is shown to offer all of it, but any of them could add it as a feature, or some already offer part of it. " +
          "clear: no competitor in the report is shown to offer it, and it rests on something they cannot simply add, such as a segment they do not serve or a cost they cannot match. " +
          "unknown: the profile states no difference.",
      ),
    note,
    sources,
  }),
  unit_economics: z.object({
    usage: z
      .array(
        z.object({
          driver: z.string().describe("Exactly as in the profile's unit_costs"),
          units_per_customer_per_month: z
            .number()
            .nullable()
            .describe(
              "How many of this cost's unit one customer uses in a month, where a customer is whoever pays the price. 1 when the cost is already per customer per month. null when the profile does not say.",
            ),
        }),
      )
      .describe("One entry per item in the profile's unit_costs, in the same order"),
    founder_price: amount
      .nullable()
      .describe("The price the founder has in mind for one customer, as the profile states it. null when the profile names no price."),
    note,
  }),
  willingness_to_pay: z.object({
    evidence: z
      .enum(["direct", "indirect", "none", "unknown"])
      .describe(
        "direct: sourced revenue, paying-customer counts or funding for products that solve this problem. indirect: sourced demand without payment, such as review volume, waitlists or complaints about the current alternative. none: the research looked and found people solving this for free or not at all. unknown: the research did not find out.",
      ),
    note,
    sources,
  }),
  founder_fit: z.object({
    edge: z
      .enum(["strong", "some", "none", "unknown"])
      .describe(
        "The founder's edge according to the profile: industry experience, access to customers, or cheap distribution. unknown when the profile does not say; do not infer it.",
      ),
    note,
  }),
  questions_for_founder: z
    .array(z.object({ dimension: z.enum(DIMENSIONS), question: z.string() }))
    .describe("At most one per dimension, only where an answer above is unknown and the founder could settle it in a sentence or two"),
  pivots: z
    .array(z.string())
    .describe(
      "Two or three nearby directions the evidence would support if this idea, as stated, turned out not to be worth building. Each names the evidence behind it.",
    ),
});
export type Assessment = z.infer<typeof AssessmentSchema>;

// ---------------------------------------------------------------------------
// Verdict
// ---------------------------------------------------------------------------

/** The rules' thresholds: `rubric` in `config.ts`. */
export type VerdictConfig = ResearchConfig["rubric"];

export interface DimensionVerdict {
  result: CheckResult;
  /** The model's one-line reading of the evidence. */
  note: string;
  /** Why the check did not pass, with advice. Empty when it passed. */
  flags: Flag[];
  /** Sources behind the note and the flags, limited to URLs the report carries. */
  sources: string[];
}

export interface Verdict {
  level: Level;
  /** True when block C can start now. */
  proceed: boolean;
  /** How many checks came out each way; `passed` is the score. */
  score: Score;
  dimensions: Record<Dimension, DimensionVerdict>;
  /** Every finding, weakest first: fails, then fails the founder can fix, then weak points, then unknowns. */
  flags: Flag[];
  /** Dimensions the evidence could not settle. */
  unknown: Dimension[];
  questions: Array<{ dimension: Dimension; question: string }>;
  /** Only when the level is "no". */
  pivots: string[];
  metrics: DecisionMetrics;
  summary: string;
  round: number;
  final: boolean;
  /** How much the evidence behind the checks can carry. Absent when the report carries no evidence coverage. */
  confidence?: "high" | "medium" | "low";
  /** For each check, the kinds of evidence it rests on and how well the research covered them. */
  evidence?: DimensionEvidence[];
  /** The claims the web could not settle: what a conversation with customers has to test. */
  assumptions?: NonNullable<BuildDecision["assumptions_to_test"]>;
  /** Every fact a check needed and did not get, and what was done about each (`unknowns.ts`). */
  gaps: Gap[];
  /** The checks whose result rests on an estimate. They count in the score like any other. */
  estimatedChecks: Dimension[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const round2 = (n: number) => Math.round(n * 100) / 100;
const percent = (share: number) =>
  `${(share * 100).toLocaleString("en-US", { maximumFractionDigits: share < 0.1 ? 1 : 0 })}%`;
const clip = (text: string, max = 140) => (text.trim().length <= max ? text.trim() : `${text.trim().slice(0, max - 1).trimEnd()}…`);
const list = (names: string[], max = 4) =>
  names.length <= max ? names.join(", ") : `${names.slice(0, max).join(", ")} and ${names.length - max} more`;

function money(value: number, currency: string): string {
  const compact = Math.abs(value) >= 1_000_000;
  const text = value.toLocaleString("en-US", compact ? { notation: "compact", maximumFractionDigits: 1 } : { maximumFractionDigits: 2 });
  return `${currency.toUpperCase()} ${text}`;
}

/** A competitor whose way of charging is known. */
const hasKnownPricing = (c: Competitor) =>
  c.pricing.model !== "unknown" && (c.pricing.tiers.length > 0 || c.pricing.model === "custom");
const isFreeOnly = (c: Competitor) =>
  hasKnownPricing(c) && c.pricing.tiers.length > 0 && c.pricing.tiers.every((tier) => tier.price === 0);

const DEFAULT_QUESTION: Record<Dimension, string> = {
  market: "Roughly how many potential customers are there in your target segment, and where does that number come from?",
  competition: "Which products do your target customers use or consider today for this problem?",
  differentiation: "What does your product do that the closest competitor does not?",
  unit_economics: "What does it cost you to serve one customer for a month, and what price do you have in mind?",
  willingness_to_pay: "Has anyone paid, pre-ordered or committed to pay for this? How many, and how much?",
  founder_fit: "What gives you an edge here: experience in this industry, access to customers, or a cheap way to reach them?",
};

const UNVERIFIED_ADVICE: Record<Dimension, string> = {
  market: "Size the segment yourself from a count of potential customers before relying on it.",
  competition: "Ask five target customers what they use today before assuming the space is open.",
  differentiation: "Write down the one thing you do that the closest competitor does not, and test it with customers.",
  unit_economics: "Work out the cost of serving one customer for a month before fixing a price.",
  willingness_to_pay: "Pre-sell before building: ask target customers for a paid pilot or a deposit.",
  founder_fit: "Say what gives you an edge, or bring in someone who has it.",
};

interface Evaluation {
  flags: Flag[];
  /** What could not be verified, when the dimension cannot be settled on the evidence. */
  missing: string | null;
}

export interface JudgeContext {
  round: number;
  /** True when the founder cannot be asked again: there are no more questions and a verdict is always given. */
  finalRound: boolean;
  config: VerdictConfig;
  /** Team sizes (small, typical, large) to price per-user plans for when no source states the customer's size. */
  teamSizes?: [number, number, number];
}

// ---------------------------------------------------------------------------
// The program
// ---------------------------------------------------------------------------

export function judge(profile: IdeaProfile, report: MarketReport, assessment: Assessment, context: JudgeContext): Verdict {
  const { config } = context;

  // Only URLs the report itself carries may back a finding (README §4).
  const known = new Map<string, string>();
  for (const url of [
    ...report.competitors.flatMap((c) => c.sources),
    ...report.competitors.flatMap((c) => (c.offers_difference ? [c.offers_difference.source] : [])),
    ...report.market_size.map((m) => m.source),
    ...report.signals.map((s) => s.source),
    ...(report.customer_counts ?? []).map((c) => c.source),
    ...(report.customer_sizes ?? []).map((c) => c.source),
    ...report.conflicts.flatMap((c) => c.sources),
  ]) {
    const key = normalizeUrl(url);
    if (key && !known.has(key)) known.set(key, url);
  }
  const keep = (urls: string[]): string[] => {
    const kept = urls.map((url) => known.get(normalizeUrl(url) ?? "")).filter((url) => url !== undefined);
    return [...new Set(kept)];
  };

  const convert = (value: number, from: string, to: string): number | null => {
    const a = from.trim().toUpperCase();
    const b = to.trim().toUpperCase();
    if (a === b) return value;
    const rateA = config.usdPer[a];
    const rateB = config.usdPer[b];
    return rateA && rateB ? (value * rateA) / rateB : null;
  };
  const perMonth = (a: { amount: number; period: "month" | "year" }) => (a.period === "year" ? a.amount / 12 : a.amount);
  const perYear = (a: { amount: number; period: "month" | "year" }) => (a.period === "month" ? a.amount * 12 : a.amount);

  const flag = (
    dimension: Dimension,
    grade: "fail" | "fixable" | "weak",
    rule: string,
    reason: string,
    advice: string,
    cited: string[] = [],
  ): Flag => ({
    dimension,
    kind: grade === "weak" ? "weak" : "fail",
    fixable: grade === "fixable",
    rule: `${dimension}.${rule}`,
    reason,
    advice,
    sources: keep(cited),
  });

  // --- Facts the rules share -------------------------------------------------

  const rivals = report.competitors.map((competitor) => {
    const tag = assessment.competition.rivals.find((r) => same(r.name, competitor.name));
    // "Established" and "funded" count only with a page of the report behind them. A fact sheet from before
    // the source was asked for has no `scale_source` at all and is taken as it stands.
    const claimed = tag?.scale === "incumbent" || tag?.scale === "funded";
    const unbacked = claimed && tag.scale_source !== undefined && keep([tag.scale_source ?? ""]).length === 0;
    return {
      competitor,
      overlap: tag?.overlap ?? ("adjacent" as const),
      scale: unbacked ? ("unknown" as const) : (tag?.scale ?? ("unknown" as const)),
      comparableTier: tag?.comparable_tier ?? null,
    };
  });
  const direct = rivals.filter((r) => r.overlap === "direct");
  const strong = direct.filter((r) => r.scale === "incumbent" || r.scale === "funded");
  const paid = report.competitors.filter((c) => hasKnownPricing(c) && !isFreeOnly(c));
  const freeOnly = report.competitors.filter(isFreeOnly);

  // The angle follows from the evidence where there is any: a difference a direct competitor already
  // offers is no difference, whatever category the model picked, and no stated difference is an open question.
  const stated = assessment.differentiation.stated_difference;
  // Two things can show that: the research recorded it on the competitor with the page's words, or the model's
  // fact sheet names the competitor from its record.
  const named = assessment.differentiation.offered_by ?? [];
  // A record that says "partly" has the page's words for which part: the fact sheet naming that competitor does not make it all.
  const partlyBy = direct.flatMap(({ competitor }) => {
    const offered = competitor.offers_difference;
    return offered?.answer === "partly" ? [{ name: competitor.name, covers: offered.covers?.trim() || null, source: offered.source }] : [];
  });
  const offeredBy = direct.flatMap(({ competitor }) => {
    if (competitor.offers_difference?.answer === "partly") return [];
    const recorded = competitor.offers_difference?.answer === "yes" ? competitor.offers_difference.source : undefined;
    const listed = named.find((offer) => same(offer.name, competitor.name));
    return recorded !== undefined || listed ? [{ name: competitor.name, source: recorded ?? listed?.source ?? null }] : [];
  });
  // Where the records say who offers what, they decide: all of it at one direct competitor is no difference,
  // and part of it at some leaves the rest, whatever category the model picked.
  const angle =
    offeredBy.length > 0
      ? "none"
      : stated === null || stated?.trim() === ""
        ? "unknown"
        : partlyBy.length > 0
          ? "partial"
          : assessment.differentiation.angle;

  const founderPrice = assessment.unit_economics.founder_price;
  const currency = (profile.unit_costs[0]?.currency || founderPrice?.currency || "USD").trim().toUpperCase();

  const unitCost = ((): number | null => {
    if (profile.unit_costs.length === 0) return null;
    const usage = assessment.unit_economics.usage;
    let total = 0;
    for (const [i, cost] of profile.unit_costs.entries()) {
      const entry = usage.find((u) => same(u.driver, cost.driver)) ?? (usage.length === profile.unit_costs.length ? usage[i] : undefined);
      const units = entry?.units_per_customer_per_month;
      if (units === null || units === undefined || units < 0) return null;
      const inCurrency = convert(cost.cost_per_unit * units, cost.currency, currency);
      if (inCurrency === null) return null;
      total += inCurrency;
    }
    return total;
  })();
  const floor = unitCost === null ? null : unitCost / (1 - config.targetGrossMargin);

  const prices: number[] = [];
  const priceSources: string[] = [];
  // A plan named as comparable that cannot be set next to the others is said so, not dropped in silence.
  const notCompared: Array<{ competitor: string; plan: string; reason: string }> = [];
  for (const rival of rivals) {
    if (rival.overlap === "substitute" || rival.comparableTier === null) continue;
    const leftOut = (reason: string) => notCompared.push({ competitor: rival.competitor.name, plan: rival.comparableTier!, reason });
    const tier = rival.competitor.pricing.tiers.find((t) => same(t.name, rival.comparableTier!));
    if (!tier) {
      leftOut("the report has no plan of this name");
      continue;
    }
    if (tier.price === null || tier.price <= 0) continue;
    if (!tier.currency) {
      leftOut("the page states no currency");
      continue;
    }
    const monthly = tier.billing_period === "monthly" ? tier.price : tier.billing_period === "yearly" ? tier.price / 12 : null;
    if (monthly === null) {
      leftOut(`its price is not per month or per year (${tier.billing_period})`);
      continue;
    }
    const inCurrency = convert(monthly, tier.currency, currency);
    if (inCurrency === null) {
      leftOut(`no exchange rate from ${tier.currency.trim().toUpperCase()} to ${currency}`);
      continue;
    }
    prices.push(inCurrency);
    priceSources.push(...rival.competitor.sources);
  }
  prices.sort((a, b) => a - b);
  const mid = Math.floor(prices.length / 2);
  const comparablePrices =
    prices.length >= config.minPricePoints
      ? {
          count: prices.length,
          min: prices[0]!,
          median: prices.length % 2 ? prices[mid]! : (prices[mid - 1]! + prices[mid]!) / 2,
          max: prices.at(-1)!,
        }
      : null;

  // Every competitor's entry plan as one customer's monthly bill, at a small, a typical and a large team:
  // the only way a price per user and a price per location can be set next to each other.
  const scenarios = priceScenarios({
    competitors: rivals.filter((r) => r.overlap !== "substitute" && r.competitor.role !== "substitute").map((r) => ({ competitor: r.competitor, plan: r.comparableTier })),
    sizes: report.customer_sizes ?? [],
    defaultTeamSizes: context.teamSizes ?? [4, 8, 12],
    currency,
    convert,
  });
  // Values code works out for the facts the research did not find (`unknowns.ts`). A check reads one only
  // when its grade is one the settings count, and never when an input has no source.
  // `estimates` is absent in a configuration saved before there were any.
  const countedGrades = config.estimates?.count ?? ["derived", "proxy"];
  const estimates = estimateFacts({ report, comparablePrices, scenarios, minPricePoints: config.minPricePoints });
  /** Ids of the gaps whose estimate a rule below read. */
  const usedEstimates = new Set<string>();
  // Where too few plans are charged the founder's way to compare, the prices worked out for a typical team
  // stand in, but only when that team size is one a source states. An assumed size decides nothing.
  const normalizedPrices =
    comparablePrices === null &&
    counts("derived", countedGrades) &&
    scenarios?.basis === "sourced" &&
    scenarios.typical &&
    scenarios.typical.count >= config.minPricePoints
      ? scenarios.typical
      : null;
  if (normalizedPrices) usedEstimates.add("market_price");
  const marketPrices = comparablePrices ?? normalizedPrices;
  const plansAre = normalizedPrices
    ? `competitor plans priced for a team of ${scenarios!.team_sizes.typical} people, the customer size the research sourced`
    : "comparable competitor plans";
  if (normalizedPrices) {
    const priced = new Set(scenarios!.plans.map((plan) => plan.competitor));
    priceSources.push(...rivals.filter((r) => priced.has(r.competitor.name)).flatMap((r) => r.competitor.sources), ...scenarios!.size_sources);
  }
  const price = founderPrice ? convert(perMonth(founderPrice), founderPrice.currency, currency) : null;

  const figure = assessment.market.figure_index === null ? undefined : report.market_size[assessment.market.figure_index];
  const goal = assessment.market.revenue_goal;
  const goalInFigureCurrency = goal && figure ? convert(perYear(goal), goal.currency, figure.currency) : null;
  const figureShare = goalInFigureCurrency !== null && figure && figure.value > 0 ? goalInFigureCurrency / figure.value : null;

  // The market counted bottom-up: the target customers the research counted in the founder's geographies,
  // times what such a customer pays today. Unlike a published figure it covers the founder's own segment,
  // so when it can be computed the revenue goal is measured against it.
  const customers = report.addressable_customers ?? null;
  const pricePerCustomer = marketPrices?.median ?? price;
  // Where no source counts the target segment on its own, a broader count stands in and the total is a ceiling.
  // The customers counted as the target segment are the floor.
  const countedCustomers = customers
    ? customers.by_geography.filter((c) => c.match === "target_segment").reduce((sum, c) => sum + c.count, 0)
    : 0;
  const bottomUp =
    customers && customers.total > 0 && pricePerCustomer !== null && pricePerCustomer > 0
      ? {
          value: customers.total * pricePerCustomer * 12,
          floor: countedCustomers * pricePerCustomer * 12,
          pricePerCustomer,
          priceIs: normalizedPrices
            ? `the median competitor price for a team of ${scenarios!.team_sizes.typical}`
            : marketPrices
              ? "the median competitor price"
              : "your price",
        }
      : null;
  const goalInCurrency = goal ? convert(perYear(goal), goal.currency, currency) : null;
  const bottomUpShare = bottomUp && goalInCurrency !== null ? goalInCurrency / bottomUp.value : null;
  const shareOfCounted = bottomUp && bottomUp.floor > 0 && goalInCurrency !== null ? goalInCurrency / bottomUp.floor : null;
  const cap = config.maxGoalShare.SAM;
  /**
   * How the counted market settles the goal. The floor understates the market and the ceiling overstates it, so:
   * - "within": the goal fits the customers counted as the target segment alone, or nothing narrower than the ceiling was counted and it fits that.
   * - "exceeds": the goal is too large even for the ceiling, with every target geography counted.
   * - "rests_on_broader": it fits only if the broader counts are all potential customers.
   * - null: the count leaves a target geography out and cannot fail the goal; the published figure is used instead.
   */
  const counted: "within" | "exceeds" | "rests_on_broader" | null =
    bottomUp === null || customers === null
      ? null
      : bottomUpShare === null || (shareOfCounted !== null ? shareOfCounted <= cap : bottomUpShare <= cap)
        ? "within"
        : bottomUpShare <= cap
          ? "rests_on_broader"
          : customers.missing_geographies.length === 0
            ? "exceeds"
            : null;
  const goalShare = counted === null ? figureShare : counted === "exceeds" ? bottomUpShare : (shareOfCounted ?? bottomUpShare);

  // Where only a broader population was counted in a geography, an estimate of the target segment there (its
  // share of the broader count where both were counted) can stand in. The goal then rests on that estimate,
  // not on every business of the broader count being a potential customer.
  const estimatedSegment = counts("proxy", countedGrades) ? estimates.targetCustomers : [];
  const estimatedCustomers = estimatedSegment.reduce((sum, e) => sum + e.estimate.value, 0);
  const shareOfEstimated =
    bottomUp && estimatedCustomers > 0 && goalInCurrency !== null
      ? goalInCurrency / ((countedCustomers + estimatedCustomers) * bottomUp.pricePerCustomer * 12)
      : null;
  const estimateCovers = counted === "rests_on_broader" && shareOfEstimated !== null && shareOfEstimated <= cap;
  if (estimateCovers) for (const e of estimatedSegment) usedEstimates.add(`target_customers:${e.geography}`);

  // --- Rules, one function per dimension -------------------------------------

  const market = (): Evaluation => {
    const flags: Flag[] = [];
    if (assessment.market.trend === "shrinking") {
      flags.push(
        flag(
          "market",
          "weak",
          "shrinking",
          "The sourced evidence shows demand in this market shrinking.",
          "Check the trend in your own segment before committing: a niche can grow inside a shrinking market.",
          assessment.market.sources,
        ),
      );
    }
    if (bottomUp && customers && counted !== null) {
      const describe = (c: (typeof customers.by_geography)[number]) => `${c.count.toLocaleString("en-US")} ${c.segment} in ${c.geography}`;
      const exact = customers.by_geography.filter((c) => c.match === "target_segment");
      const broader = customers.by_geography.filter((c) => c.match !== "target_segment");
      const priced = `at ${bottomUp.priceIs} of ${money(bottomUp.pricePerCustomer, currency)} a month`;
      if (goal && bottomUpShare !== null && counted === "exceeds") {
        const all = customers.by_geography.map((c) => `${c.match === "target_segment" ? "" : "at most "}${describe(c)}`).join(", ");
        flags.push(
          flag(
            "market",
            "fixable",
            "goal_exceeds_counted_market",
            `The revenue goal of ${money(perYear(goal), goal.currency)} a year is ${percent(bottomUpShare)} of the market counted from the ground up: ` +
              `${all}, ${priced}, is ${money(bottomUp.value, currency)} a year. ` +
              `More than ${percent(cap)} of your whole segment is not a realistic share.`,
            `Lower the goal to at most ${money(convert(bottomUp.value * cap, currency, goal.currency)!, goal.currency)} a year, or widen the customer segment or geography.`,
            customers.by_geography.map((c) => c.source),
          ),
        );
      }
      if (goal && bottomUpShare !== null && shareOfCounted !== null && counted === "rests_on_broader" && !estimateCovers) {
        const where = list(broader.map((c) => c.geography));
        flags.push(
          flag(
            "market",
            "weak",
            "goal_rests_on_broader_count",
            `The revenue goal of ${money(perYear(goal), goal.currency)} a year is ${percent(shareOfCounted)} of what the customers counted as your segment would pay ` +
              `(${exact.map(describe).join(", ")}, ${priced}, is ${money(bottomUp.floor, currency)} a year). ` +
              `It comes down to ${percent(bottomUpShare)} only if all of ${broader.map(describe).join(", ")} are potential customers, and no source counts your segment there on its own.`,
            `Count your own segment in ${where} before relying on that market, for example from a business directory, ` +
              `or lower the goal to at most ${money(convert(bottomUp.floor * cap, currency, goal.currency)!, goal.currency)} a year.`,
            customers.by_geography.map((c) => c.source),
          ),
        );
      }
      return { flags, missing: null };
    }
    if (!figure) return { flags, missing: "No sourced market-size figure covers this customer segment." };
    if (goal && figureShare !== null && figureShare > config.maxGoalShare[figure.metric]) {
      const cap = config.maxGoalShare[figure.metric];
      const ceiling = convert(figure.value * cap, figure.currency, goal.currency)!;
      flags.push(
        flag(
          "market",
          "fixable",
          "goal_exceeds_market",
          `The revenue goal of ${money(perYear(goal), goal.currency)} a year is ${percent(figureShare)} of the sourced ${figure.metric} ` +
            `of ${money(figure.value, figure.currency)} (${figure.scope}, ${figure.year}). More than ${percent(cap)} of a ${figure.metric} is not a realistic share.`,
          `Lower the goal to at most ${money(ceiling, goal.currency)} a year, or widen the customer segment or geography.`,
          [figure.source],
        ),
      );
    }
    return { flags, missing: null };
  };

  const competition = (): Evaluation => {
    if (report.competitors.length === 0 && !report.coverage.space_declared_empty) {
      return { flags: [], missing: "The research found no competitors and did not confirm that the space is empty." };
    }
    const crowded = direct.length >= config.crowdedAt || strong.length >= config.strongRivalsAt;
    if (!crowded || assessment.competition.gap === "clear") return { flags: [], missing: null };
    const strongPart = strong.length > 0 ? `, ${strong.length} of them established or funded (${list(strong.map((r) => r.competitor.name))})` : "";
    return {
      flags: [
        flag(
          "competition",
          "weak",
          "crowded",
          `${direct.length} direct competitor${direct.length === 1 ? "" : "s"}${strongPart}, and the evidence shows no clear gap they leave open.`,
          "Expect to win customers from them one at a time: start with the narrowest segment where you can be the obvious choice.",
          direct.flatMap((r) => r.competitor.sources.slice(0, 1)),
        ),
      ],
      missing: null,
    };
  };

  const differentiation = (): Evaluation => {
    if (direct.length === 0) return { flags: [], missing: null };
    const names = list(direct.map((r) => r.competitor.name));
    const { gap, gap_description: gapText } = assessment.competition;
    const cited = [
      ...offeredBy.flatMap((o) => (o.source ? [o.source] : [])),
      ...partlyBy.map((o) => o.source),
      ...assessment.differentiation.sources,
      ...assessment.competition.sources,
    ];
    // "flat price per location" from one record and "Flat price per location" from the next are the same part.
    // The shortest wording first: it is the one that says the part and nothing else.
    const parts = partlyBy
      .flatMap((o) => (o.covers ? [o.covers] : []))
      .filter((part, i, all) => all.findIndex((other) => other.toLowerCase() === part.toLowerCase()) === i)
      .sort((a, b) => a.length - b.length);
    // With rivals named, the finding says who already offers the difference instead of "the same offer".
    const sameOffer =
      offeredBy.length > 0 && stated
        ? `What you name as the difference, "${clip(stated)}", is already offered by ${list(offeredBy.map((o) => o.name))}`
        : `The offer is the same as ${names} already sell`;
    switch (angle) {
      case "clear":
        return { flags: [], missing: null };
      case "unknown":
        return { flags: [], missing: `The profile does not say what makes this different from ${names}.` };
      case "partial":
        // Sold by several direct competitors, that part is the market's norm. A difference cannot rest on it,
        // and adding a small extra to it does not make one.
        if (stated && partlyBy.length >= config.commonDifferenceAt) {
          return {
            flags: [
              flag(
                "differentiation",
                "fixable",
                "mostly_offered",
                `Part of what you name as the difference, "${clip(stated)}", is already offered by ${partlyBy.length} direct competitors ` +
                  `(${list(partlyBy.map((o) => o.name))})${parts.length > 0 ? `: ${clip(parts[0]!, 100)}` : ""}. ` +
                  "With that many selling it, it is what this market already offers. Only the rest sets you apart, and they could add it.",
                "Lead with the part none of them offers and check that a customer would switch for that alone, or find a difference they do not have.",
                cited,
              ),
            ],
            missing: null,
          };
        }
        return {
          flags: [
            flag(
              "differentiation",
              "weak",
              "incremental",
              partlyBy.length > 0 && stated
                ? `Part of what you name as the difference, "${clip(stated)}", is already offered by ${list(partlyBy.map((o) => o.name))}` +
                  `${parts.length > 0 ? ` (${parts.slice(0, 3).join("; ")})` : ""}. What is left of it is incremental: they could add it.`
                : `The difference from ${names} is incremental: they could copy it.`,
              "Lean on what they cannot or will not copy: a segment they ignore, a channel you own, or a cost advantage.",
              cited,
            ),
          ],
          missing: null,
        };
      case "none":
        if ((gap === "clear" || gap === "partial") && gapText.trim()) {
          return {
            flags: [
              flag(
                "differentiation",
                "fixable",
                "reposition",
                `${sameOffer}, but the evidence ${gap === "clear" ? "shows" : "hints at"} an opening they leave.`,
                `Reposition onto the gap: ${gapText.trim()}`,
                cited,
              ),
            ],
            missing: null,
          };
        }
        return {
          flags: [
            flag(
              "differentiation",
              "fail",
              "no_angle_no_gap",
              `${sameOffer}, and the evidence shows no gap to move into.`,
              "It would take a different customer or a different problem, not an adjustment to this idea.",
              cited,
            ),
          ],
          missing: null,
        };
    }
  };

  const unitEconomics = (): Evaluation => {
    if (unitCost === null || floor === null) {
      const missing =
        profile.unit_costs.length === 0
          ? "The profile gives no cost of serving a customer."
          : "The unit costs cannot be turned into a cost per customer per month: the usage per customer is not stated.";
      return { flags: [], missing };
    }
    const margin = percent(config.targetGrossMargin);
    const floorText = `${money(floor, currency)} per customer per month (cost ${money(unitCost, currency)} at a ${margin} gross margin)`;
    const belowFloor = (): Flag =>
      flag(
        "unit_economics",
        "fixable",
        "price_below_floor",
        `The price in mind, ${money(price!, currency)} a month, is below the price floor of ${floorText}.`,
        `Charge at least ${money(floor, currency)} per customer per month.`,
      );

    if (!marketPrices) {
      if (price === null) {
        const leftOut =
          notCompared.length > 0
            ? ` ${notCompared.length} competitor ${notCompared.length === 1 ? "plan was" : "plans were"} left out: ${[...new Set(notCompared.map((p) => p.reason))].join("; ")}.`
            : "";
        return { flags: [], missing: `There is no comparable competitor price and no founder price to check the cost against.${leftOut}` };
      }
      return { flags: price < floor ? [belowFloor()] : [], missing: null };
    }

    const plans = `${marketPrices.count} ${plansAre} (median ${money(marketPrices.median, currency)}, highest ${money(marketPrices.max, currency)} a month)`;
    if (unitCost >= marketPrices.max) {
      return {
        flags: [
          flag(
            "unit_economics",
            "fail",
            "cost_above_market",
            `Serving one customer costs ${money(unitCost, currency)} a month, at or above the highest price among ${plans}.`,
            "No price the market pays covers the cost: the cost structure would have to be a different one.",
            priceSources,
          ),
        ],
        missing: null,
      };
    }
    const flags: Flag[] = [];
    if (floor > marketPrices.max) {
      flags.push(
        flag(
          "unit_economics",
          "fixable",
          "cost_too_high_for_margin",
          `The price floor is ${floorText}, above every one of ${plans}.`,
          `Cut the cost per customer to ${money(marketPrices.max * (1 - config.targetGrossMargin), currency)} a month or less, ` +
            `or plan for a gross margin of about ${percent(1 - unitCost / marketPrices.max)} at the top market price.`,
          priceSources,
        ),
      );
    } else {
      if (price !== null && price < floor) flags.push(belowFloor());
      if (floor > marketPrices.median) {
        flags.push(
          flag(
            "unit_economics",
            "weak",
            "premium_price_required",
            `The price floor is ${floorText}, above the median of ${plans}: the margin only works at a premium price.`,
            "A premium price needs a visible reason. Make sure the differentiation carries it, or bring the cost down.",
            priceSources,
          ),
        );
      }
    }
    return { flags, missing: null };
  };

  const willingnessToPay = (): Evaluation => {
    const { evidence, sources: cited } = assessment.willingness_to_pay;
    if (profile.stage === "live_revenue" || paid.length > 0 || evidence === "direct") return { flags: [], missing: null };
    if (freeOnly.length >= config.freeOnlyAt && evidence !== "indirect") {
      return {
        flags: [
          flag(
            "willingness_to_pay",
            "fail",
            "nobody_pays",
            `All ${freeOnly.length} alternatives with known pricing are free (${list(freeOnly.map((c) => c.name))}) and the research found no sign of anyone paying for this.`,
            "A paid product needs a customer group the free options fail; the evidence shows none.",
            freeOnly.flatMap((c) => c.sources.slice(0, 1)),
          ),
        ],
        missing: null,
      };
    }
    if (evidence === "indirect") {
      return {
        flags: [
          flag(
            "willingness_to_pay",
            "weak",
            "demand_without_payment",
            "There is sourced demand for a solution, but no evidence that anyone pays for one.",
            "Pre-sell before building: ask target customers for a paid pilot or a deposit.",
            cited,
          ),
        ],
        missing: null,
      };
    }
    return { flags: [], missing: "The research found no paid competitor and no sourced sign of customers paying for this." };
  };

  const founderFit = (): Evaluation => {
    switch (assessment.founder_fit.edge) {
      case "strong":
      case "some":
        return { flags: [], missing: null };
      case "unknown":
        return { flags: [], missing: "The profile does not say what edge the founder has." };
      case "none":
        return {
          flags: [
            flag(
              "founder_fit",
              "weak",
              "no_edge",
              "The profile shows no edge in this market: no industry experience, customer access or distribution.",
              "Bring in a partner or early customers who supply the missing edge before spending on the build.",
            ),
          ],
          missing: null,
        };
    }
  };

  // --- From findings to a level ----------------------------------------------

  const evaluations: Record<Dimension, Evaluation> = {
    market: market(),
    competition: competition(),
    differentiation: differentiation(),
    unit_economics: unitEconomics(),
    willingness_to_pay: willingnessToPay(),
    founder_fit: founderFit(),
  };

  const unknown = DIMENSIONS.filter((d) => evaluations[d].missing !== null);
  // What nobody could verify is not evidence against the idea: it is its own result, with a question.
  for (const dimension of unknown) {
    evaluations[dimension].flags.push({
      dimension,
      kind: "unknown",
      fixable: false,
      rule: `${dimension}.unverified`,
      reason: evaluations[dimension].missing!,
      advice: UNVERIFIED_ADVICE[dimension],
      sources: [],
    });
  }

  const read: Record<Dimension, { note: string; sources?: string[] }> = assessment;
  const dimensions = {} as Record<Dimension, DimensionVerdict>;
  for (const dimension of DIMENSIONS) {
    const own = evaluations[dimension].flags;
    const has = (kind: FlagKind) => own.some((f) => f.kind === kind);
    dimensions[dimension] = {
      result: has("fail") ? "fail" : has("unknown") ? "unknown" : has("weak") ? "weak" : "pass",
      note: read[dimension].note,
      flags: own,
      sources: [...new Set([...keep(read[dimension].sources ?? []), ...own.flatMap((f) => f.sources)])],
    };
  }

  const count = (result: CheckResult) => DIMENSIONS.filter((d) => dimensions[d].result === result).length;
  const score: Score = {
    passed: count("pass"),
    weak: count("weak"),
    failed: count("fail"),
    unknown: count("unknown"),
    total: DIMENSIONS.length,
    needed: config.minPassedChecks,
  };

  // Weakest first: what cannot be fixed, what can, what is weak, what is unknown.
  const rank = (f: Flag) => (f.kind === "fail" ? (f.fixable ? 1 : 0) : f.kind === "weak" ? 2 : 3);
  const flags = DIMENSIONS.flatMap((d) => evaluations[d].flags).sort((a, b) => rank(a) - rank(b));
  const fails = flags.filter((f) => f.kind === "fail");

  const canAsk = !context.finalRound;
  const unknownThatCount = unknown.filter((d) => !config.optionalDimensions.includes(d)).length;

  let level: Level;
  if (fails.some((f) => !f.fixable)) {
    // The only way to a "no": evidence against the idea with nothing to change it to.
    level = "no";
  } else if (canAsk && unknownThatCount > config.maxUnknownDimensions) {
    level = "cannot_tell";
  } else if (fails.length > 0) {
    level = "not_yet";
  } else if (score.passed >= score.needed) {
    level = "yes";
  } else {
    // Nothing fails, but too few checks pass. If the answers still to come could change that, ask first.
    level = canAsk && score.passed + score.unknown >= score.needed ? "cannot_tell" : "not_yet";
  }

  const questions = canAsk
    ? unknown.map((dimension) => ({
        dimension,
        question: assessment.questions_for_founder.find((q) => q.dimension === dimension)?.question.trim() || DEFAULT_QUESTION[dimension],
      }))
    : [];

  // Every fact a check needed and did not get, and what was done about it: estimated, sent back to the
  // search queue, put to the founder, left to a conversation with customers, or left open.
  const priceAsked = unknown.includes("unit_economics") && unitCost !== null ? questions.find((q) => q.dimension === "unit_economics") : undefined;
  const gaps = collectGaps({
    report,
    currency,
    geographies: profile.target_customer.geography,
    comparablePrices,
    hasUnitCosts: profile.unit_costs.length > 0,
    unitCost,
    priceFloor: floor,
    founderPrice: founderPrice ? (price ?? founderPrice.amount) : null,
    targetGrossMargin: config.targetGrossMargin,
    ...(priceAsked ? { priceQuestion: priceAsked.question } : {}),
    unsettled: Object.fromEntries(unknown.map((dimension) => [dimension, evaluations[dimension].missing!])),
    estimates,
    used: usedEstimates,
  });
  const suggested = gaps.find((gap) => gap.id === "founder_price");
  if (canAsk) {
    // Where the check is open for want of a price, the question carries what is known and a price to start from.
    if (priceAsked && suggested?.suggestion && suggested.question) priceAsked.question = suggested.question;
    // An estimate a check rests on is put to the founder to confirm.
    for (const gap of gaps) if (gap.estimate?.used && gap.question) questions.push({ dimension: gap.dimension, question: gap.question });
  }

  // What the verdict can rest on: how well the research covered the evidence behind each check, and the
  // claims no page could settle. Neither changes a check; they say how far to trust the checks.
  const evidence = report.evidence_coverage ? dimensionEvidence(report.evidence_coverage) : undefined;
  const covered = evidence ? confidenceOf(evidence) : undefined;
  // A check that rests on an estimate borrowed from another scope takes confidence down a step.
  const confidence: Verdict["confidence"] = covered && restsOnProxy(gaps) ? (covered === "high" ? "medium" : "low") : covered;
  const why: Record<string, (missing: string) => string> = {
    not_searchable: () => "No web page can settle this. Test it with customers.",
    no_evidence: () => "The research looked and recorded nothing for or against it.",
    under_evidenced: (missing) => `Only partly supported: ${missing}.`,
    mixed: (missing) => `The sources disagree: ${missing}.`,
  };
  const assumptions = report.claims
    ?.filter((claim) => claim.status in why)
    .map((claim) => ({ claim_id: claim.id, claim: claim.claim, dimension: claim.decision_check, status: claim.status, why: why[claim.status]!(claim.missing) }));

  return {
    level,
    proceed: level === "yes",
    ...(confidence ? { confidence } : {}),
    ...(evidence ? { evidence } : {}),
    ...(assumptions ? { assumptions } : {}),
    gaps,
    estimatedChecks: estimatedChecks(gaps),
    score,
    dimensions,
    flags,
    unknown,
    questions,
    pivots: level === "no" ? assessment.pivots : [],
    metrics: {
      direct_competitors: direct.length,
      strong_direct_competitors: strong.length,
      paid_competitors: paid.length,
      free_only_competitors: freeOnly.length,
      currency,
      unit_cost: unitCost === null ? null : round2(unitCost),
      price_floor: floor === null ? null : round2(floor),
      market_prices: marketPrices && {
        count: marketPrices.count,
        min: round2(marketPrices.min),
        median: round2(marketPrices.median),
        max: round2(marketPrices.max),
      },
      founder_price: price === null ? null : round2(price),
      goal_share_of_market: goalShare === null ? null : Math.round(goalShare * 10000) / 10000,
      addressable_customers: customers?.total ?? null,
      bottom_up_market: bottomUp ? round2(bottomUp.value) : null,
      target_segment_customers: customers ? countedCustomers : null,
      bottom_up_market_floor: bottomUp ? round2(bottomUp.floor) : null,
      ...(notCompared.length > 0 ? { prices_not_compared: notCompared } : {}),
      ...(scenarios ? { price_scenarios: scenarios } : {}),
      ...(suggested?.suggestion ? { suggested_price: suggested.suggestion.value } : {}),
      ...(estimates.targetCustomers.length > 0
        ? { estimated_target_segment_customers: countedCustomers + estimates.targetCustomers.reduce((sum, e) => sum + e.estimate.value, 0) }
        : {}),
    },
    summary: summarise(level, score, flags, confidence, evidence, assumptionsOf(gaps)),
    round: context.round,
    final: context.finalRound,
  };
}

/** The verdict in one paragraph: the score, then why each check that did not pass did not. */
function summarise(
  level: Level,
  score: Score,
  flags: Flag[],
  confidence?: Verdict["confidence"],
  evidence?: DimensionEvidence[],
  /** What has to hold for each estimate a check rests on. */
  assumed: string[] = [],
): string {
  const reasons = (pick: (f: Flag) => boolean) => flags.filter(pick).map((f) => f.reason).join(" ");
  const failing = reasons((f) => f.kind === "fail");
  const weak = reasons((f) => f.kind === "weak");
  const unverified = reasons((f) => f.kind === "unknown");
  const fixes = flags.filter((f) => f.kind === "fail" && f.fixable).map((f) => f.advice).join(" ");

  const parts = [
    `${LEVEL_MEANING[level].label}. Passed ${score.passed} of ${score.total} checks` +
      `${level === "not_yet" && score.passed < score.needed ? `, and a yes takes ${score.needed}` : ""}.`,
  ];
  if (failing) parts.push(`Failing: ${failing}`);
  if (weak) parts.push(`Weak: ${weak}`);
  if (unverified) parts.push(`Not verified: ${unverified}`);
  if (level === "not_yet" && fixes) parts.push(`To pass: ${fixes}`);
  if (level === "cannot_tell") parts.push("Answer the questions and the decision runs again.");
  if (assumed.length > 0) parts.push(`Assuming: ${assumed.join(" ")}`);
  if (confidence && evidence) {
    const thin = evidence.filter((e) => e.classes.length > 0 && (e.level === "weak" || e.level === "unknown")).map((e) => e.dimension.replaceAll("_", " "));
    parts.push(
      `Confidence in the evidence: ${confidence}.` +
        (thin.length > 0 ? ` The research found little to rest ${thin.join(", ")} on.` : " Every researched check rests on evidence the research covered."),
    );
  }
  return parts.join(" ");
}
