import { z } from "zod";
import { fromIdeaProfileV1, isIdeaProfileV1 } from "./intake";

/**
 * Data contracts for block B, mirroring README §5.
 *
 * This file is the only place the shapes are defined. `IdeaProfile` is owned by
 * block A, so it is read tolerantly: unknown fields are kept (and shown to the
 * LLM) and missing optional fields get defaults. `MarketReport` and
 * `BuildDecision` are block B's outputs; fields marked "additive" are not in
 * the README draft yet.
 */

// ---------------------------------------------------------------------------
// IdeaProfile (block A output, block B input)
// ---------------------------------------------------------------------------

export const UnitCostSchema = z.looseObject({
  driver: z.string(),
  cost_per_unit: z.number(),
  unit: z.string().default(""),
  currency: z.string().default("USD"),
});

export const IdeaProfileSchema = z.looseObject({
  name: z.string().default(""),
  one_liner: z.string().default(""),
  problem: z.string().default(""),
  target_customer: z
    .looseObject({
      segment: z.string().default(""),
      geography: z.array(z.string()).default([]),
    })
    .prefault({}),
  current_alternative: z.string().default(""),
  business_model_guess: z.string().default(""),
  unit_costs: z.array(UnitCostSchema).default([]),
  founder_expectations: z
    .looseObject({
      market_size: z.string().default(""),
      competitors: z.array(z.string()).default([]),
      revenue_goal: z.string().default(""),
    })
    .prefault({}),
  stage: z.string().default("idea"),
  round: z.number().int().min(1).default(1),
  confirmed_by_user: z.boolean().default(false),
});
export type IdeaProfile = z.infer<typeof IdeaProfileSchema>;

/** The founder has not confirmed the playback yet (README §3 A, §10). */
export class NotConfirmedError extends Error {
  constructor() {
    super(
      "The idea profile is not confirmed by the founder (confirmed_by_user is not true, or an idea-profile/v1 whose status is not \"confirmed\"): " +
        "block B only runs on a profile the founder confirmed.",
    );
    this.name = "NotConfirmedError";
  }
}

/** The profile has nothing to research. */
export class EmptyIdeaError extends Error {
  constructor() {
    super("The idea profile says neither what the product is (`one_liner`, or `solution` in idea-profile/v1) nor the `problem`: nothing to research.");
    this.name = "EmptyIdeaError";
  }
}

/**
 * Validates block A's output and enforces the confirmation gate.
 *
 * Takes either shape block A produces: the flat profile of README §5, or the
 * `idea-profile/v1` of the intake branch, which is read into the flat one
 * (`intake.ts`). Everything after this point sees the flat profile only.
 */
export function parseIdeaProfile(input: unknown): IdeaProfile {
  const profile = IdeaProfileSchema.parse(isIdeaProfileV1(input) ? fromIdeaProfileV1(input) : input);
  if (!profile.confirmed_by_user) throw new NotConfirmedError();
  if (!profile.one_liner.trim() && !profile.problem.trim()) throw new EmptyIdeaError();
  return profile;
}

// ---------------------------------------------------------------------------
// MarketReport ("Output Keenable")
// ---------------------------------------------------------------------------

/**
 * Additive: the kinds of evidence the research looks for. A search names the one it is for, a recorded
 * fact falls under one, and the report says how well each is covered (`EvidenceCoverageSchema`).
 */
export const EVIDENCE_CLASSES = [
  "competitors",
  "pricing",
  "differentiation",
  "customer_pain",
  "substitutes",
  "willingness_to_pay",
  "market_size",
  "customer_size",
  "distribution",
  "regulation",
  "category",
] as const;
export type EvidenceClass = (typeof EVIDENCE_CLASSES)[number];

/**
 * Additive: how well one kind of evidence is covered. "medium" is enough to rest a finding on; "strong"
 * means more of the same would not change it; "weak" is a single or vendor-only source.
 */
export const EVIDENCE_LEVELS = ["strong", "medium", "weak", "unknown"] as const;
export type EvidenceLevel = (typeof EVIDENCE_LEVELS)[number];

/** Additive: what a signal is evidence of. */
export const SIGNAL_KINDS = [
  "pain",
  "competitor_weakness",
  "payment",
  "traction",
  "substitute",
  "distribution",
  "regulation",
  "category",
  "failure",
  "trend",
  "other",
] as const;
export type SignalKind = (typeof SIGNAL_KINDS)[number];

/** Additive: who published a source. Everything but "vendor" counts as independent of the companies selling in this market. */
export const PUBLISHERS = ["official", "industry_body", "review_site", "buyer_or_user", "media", "vendor", "directory", "other"] as const;
export type Publisher = (typeof PUBLISHERS)[number];

export const STANCES = ["supports", "contradicts"] as const;

export const PRICING_MODELS = ["subscription", "usage", "seat", "one_time", "credits", "custom", "unknown"] as const;
export const BILLING_PERIODS = ["monthly", "yearly", "one_time", "usage", "unknown"] as const;

/** One price point on a competitor's pricing page. `price: null` means the page names the tier but not a number. */
export const CompetitorTierSchema = z.object({
  name: z.string(),
  price: z.number().nullable(),
  currency: z.string().nullable(),
  billing_period: z.enum(BILLING_PERIODS),
  /** What the price is per: "per seat", "per location", "per 1k requests". */
  unit: z.string().nullable(),
  /** Additive: anything else the page states about this price, such as a minimum spend, a base fee or taxes. */
  notes: z.string().nullable().optional(),
  /** Additive: the fewest units the plan is billed for, when the page states one ("minimum 5 users"). */
  minimum_units: z.number().nullable().optional(),
  /** Additive: a flat fee the page charges per billing period on top of the per-unit price. */
  base_fee: z.number().nullable().optional(),
});
export type CompetitorTier = z.infer<typeof CompetitorTierSchema>;

export const CompetitorPricingSchema = z.object({
  /** "custom" = sales-quoted, "unknown" = not found. */
  model: z.enum(PRICING_MODELS),
  tiers: z.array(CompetitorTierSchema),
});
export type CompetitorPricing = z.infer<typeof CompetitorPricingSchema>;

/**
 * Additive: whether a competitor already offers what the founder names as the idea's difference.
 * "yes" carries the page's own words that show it, checked against the retrieved text like any quote.
 * "no" means its pages describe the product without it, which no quote can show.
 */
export const OffersDifferenceSchema = z.object({
  /**
   * "partly" is additive: its pages show it offers part of the difference, and `covers` says which part.
   * Like "yes" it has the page's words behind it.
   */
  answer: z.enum(["yes", "partly", "no"]),
  quote: z.string().nullable(),
  /** Additive, for "partly": the part of the difference this competitor offers, in a few words. */
  covers: z.string().nullable().optional(),
  source: z.string(),
  /** What the quote was checked against. See `EVIDENCE_BASIS`. */
  evidence: z.enum(["page", "reader"]).optional(),
});
export type OffersDifference = z.infer<typeof OffersDifferenceSchema>;

export const CompetitorSchema = z.object({
  name: z.string(),
  url: z.string(),
  positioning: z.string(),
  /** Additive. */
  target_customer: z.string().nullable(),
  pricing: CompetitorPricingSchema,
  sources: z.array(z.string()),
  /** Additive: absent when the research did not find out. */
  offers_difference: OffersDifferenceSchema.nullable().optional(),
  /** Additive: "substitute" for something customers use instead of a product of this kind, such as a spreadsheet or a group chat. */
  role: z.enum(["product", "substitute"]).optional(),
});
export type Competitor = z.infer<typeof CompetitorSchema>;

/**
 * What a recorded quote was found in. "page": the page's own words (its text
 * or a search excerpt of it). "reader": an answer Keenable's model wrote about
 * a page whose own text could not be retrieved, so the wording is unverified.
 */
export const EVIDENCE_BASIS = ["page", "reader"] as const;

export const MarketSizeSchema = z.object({
  metric: z.enum(["TAM", "SAM", "SOM"]),
  value: z.number(),
  currency: z.string(),
  year: z.number().int(),
  source: z.string(),
  /** Additive: which market the figure covers, in the source's own terms. */
  scope: z.string(),
  /** Additive: the source's own words stating the figure, checked against the retrieved text. */
  quote: z.string().optional(),
  /** Additive: what the quote was checked against. See `EVIDENCE_BASIS`. */
  evidence: z.enum(EVIDENCE_BASIS).optional(),
});
export type MarketSize = z.infer<typeof MarketSizeSchema>;

export const CUSTOMER_COUNT_KINDS = ["official_statistic", "industry_body", "commercial_directory", "estimate"] as const;
export const CUSTOMER_COUNT_MATCHES = ["target_segment", "broader", "narrower"] as const;

/** Additive: how many potential customers exist in one geography, as one source counts them. */
export const CustomerCountSchema = z.object({
  /** What is counted, in the source's own terms: "café enterprises", "restaurants, cafés and bars". */
  segment: z.string(),
  /** How the counted population relates to the founder's target customer. Only "target_segment" counts are added up. */
  match: z.enum(CUSTOMER_COUNT_MATCHES),
  geography: z.string(),
  count: z.number(),
  year: z.number().int().nullable(),
  kind: z.enum(CUSTOMER_COUNT_KINDS),
  source: z.string(),
  quote: z.string(),
  evidence: z.enum(EVIDENCE_BASIS).optional(),
});
export type CustomerCount = z.infer<typeof CustomerCountSchema>;

/**
 * Additive: the bottom-up size of the founder's market in customers, added up
 * by code from `customer_counts`: one count per geography.
 */
export const AddressableCustomersSchema = z.object({
  total: z.number(),
  by_geography: z.array(CustomerCountSchema),
  /**
   * Geographies where no source counts the target segment on its own, so the smallest count of a broader
   * population stands in. The total overstates the market by what those counts include beyond the target.
   */
  broader_geographies: z.array(z.string()),
  /** Target geographies of the profile for which no count was found at all. The total leaves them out. */
  missing_geographies: z.array(z.string()),
  /** The part of `total` counted as the target segment itself: the floor, where `total` is the ceiling. */
  target_segment_total: z.number().optional(),
  /** How one count was chosen where a geography has several. */
  method: z.string(),
});
export type AddressableCustomers = z.infer<typeof AddressableCustomersSchema>;

/**
 * Additive: how big one target customer is, as one source states it, such as employees per café. It is
 * what lets a price per user be set next to a price per location (`price_scenarios` in the decision's metrics).
 */
export const CustomerSizeSchema = z.object({
  /** What is counted, in the source's own terms: "employees per café enterprise". */
  what: z.string(),
  geography: z.string(),
  /** The typical number of people, as the source states it. */
  people: z.number(),
  /** The range the source gives around it, when it gives one. */
  low: z.number().nullable().optional(),
  high: z.number().nullable().optional(),
  kind: z.enum(CUSTOMER_COUNT_KINDS),
  source: z.string(),
  quote: z.string(),
  evidence: z.enum(EVIDENCE_BASIS).optional(),
});
export type CustomerSize = z.infer<typeof CustomerSizeSchema>;

export const SignalSchema = z.object({
  claim: z.string(),
  source: z.string(),
  /** Additive: the source's own words behind the claim, checked against the retrieved text. */
  quote: z.string().optional(),
  /** Additive: what the quote was checked against. See `EVIDENCE_BASIS`. */
  evidence: z.enum(EVIDENCE_BASIS).optional(),
  /** Additive: what the fact is evidence of. Absent in reports from before signals were sorted. */
  kind: z.enum(SIGNAL_KINDS).optional(),
  /** Additive: the competitor or substitute the fact is about, when it is about one. */
  subject: z.string().nullable().optional(),
  /** Additive: the claims of the evidence matrix (`MarketReport.claims`) this fact bears on, and which way. */
  claims: z.array(z.object({ id: z.string(), stance: z.enum(STANCES) })).optional(),
  /** Additive: who published the source. Set to "vendor" by code when the page is on a recorded competitor's site. */
  publisher: z.enum(PUBLISHERS).optional(),
  /** Additive: false when a vendor published it: a vendor's page is not proof of what customers want or pay. */
  independent: z.boolean().optional(),
});
export type Signal = z.infer<typeof SignalSchema>;

export const ConflictSchema = z.object({ claim: z.string(), sources: z.array(z.string()) });
export type Conflict = z.infer<typeof ConflictSchema>;

/** Additive: how far the research got against the coverage criteria (README §3 B). */
export const CoverageSchema = z.object({
  competitors: z.number().int(),
  competitors_with_pricing: z.number().int(),
  market_size_figures: z.number().int(),
  space_declared_empty: z.boolean(),
  met: z.boolean(),
  gaps: z.array(z.string()),
  /** Additive: distinct substitutes a source documents customers using for the same job. */
  substitutes: z.number().int().optional(),
  /** Additive: sources other than a vendor that document a buyer paying, or saying what they would pay. */
  buyer_payment_observations: z.number().int().optional(),
  /** Additive: independent publishers that use the category's name for this job. */
  category_sources: z.number().int().optional(),
});
export type Coverage = z.infer<typeof CoverageSchema>;

/**
 * Additive: where one kind of evidence stands when the research stops.
 * - covered: enough to rest a finding on.
 * - open: not enough, and more searching could still find it (the budget or the turns ran out first).
 * - exhausted: searched from several angles without result, so more of the same would not help.
 * - not_searchable: the research judged that no web page holds it; it is for the founder to find out.
 * - not_applicable: nothing to look for, such as the founder's difference when the profile states none.
 */
export const CLASS_STATUSES = ["covered", "open", "exhausted", "not_searchable", "not_applicable"] as const;
export type ClassStatus = (typeof CLASS_STATUSES)[number];

export const ClassCoverageSchema = z.object({
  evidence_class: z.enum(EVIDENCE_CLASSES),
  level: z.enum(EVIDENCE_LEVELS),
  status: z.enum(CLASS_STATUSES),
  /** Recorded facts of this kind. */
  facts: z.number().int(),
  /** Distinct sites those facts cite, and how many of them are not a vendor's. */
  sources: z.number().int(),
  independent_sources: z.number().int(),
  /** Searches the run made for this kind of evidence. */
  searches: z.number().int(),
  /** What the level rests on, in one line. */
  note: z.string(),
});
export type ClassCoverage = z.infer<typeof ClassCoverageSchema>;

/**
 * Additive: why the research stopped.
 * - covered: every kind of evidence is covered.
 * - exhausted: what is not covered was searched without result, or cannot be searched.
 * - budget / turn_cap: it ran out of Keenable units or turns with something still open.
 * - depth: the run was set to stop before the deep stage.
 * - stopped: the model ended with something still open.
 */
export const STOP_REASONS = ["covered", "exhausted", "budget", "turn_cap", "depth", "stopped"] as const;

export const EvidenceCoverageSchema = z.object({
  classes: z.array(ClassCoverageSchema),
  /** The kinds of evidence still open when the research stopped. */
  open: z.array(z.enum(EVIDENCE_CLASSES)),
  stop_reason: z.enum(STOP_REASONS),
  /** The stages that ran, in order. A second pass of the deep stage is listed again. */
  stages: z.array(z.string()),
});
export type EvidenceCoverage = z.infer<typeof EvidenceCoverageSchema>;

/**
 * Additive: how one claim of the evidence matrix stands, counted by code from the signals recorded for it.
 * - supported: enough sources say so, enough of them independent, and none says otherwise.
 * - contradicted: sources say otherwise and none supports it.
 * - mixed: sources on both sides.
 * - under_evidenced: some support, but fewer sources or fewer independent ones than the claim asks for.
 * - no_evidence: the research looked and recorded nothing for or against.
 * - not_searchable: no web page could settle it; it is for the founder to test with customers.
 */
export const CLAIM_STATUSES = ["supported", "contradicted", "mixed", "under_evidenced", "no_evidence", "not_searchable"] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

export const ClaimSchema = z.object({
  id: z.string(),
  claim: z.string(),
  /** Which of the six checks of the decision the claim bears on. */
  decision_check: z.enum(["market", "competition", "differentiation", "unit_economics", "willingness_to_pay", "founder_fit"]),
  required_evidence: z.array(z.string()),
  evidence_classes: z.array(z.enum(EVIDENCE_CLASSES)),
  minimum_sources: z.number().int(),
  independent_sources_required: z.number().int(),
  searchable: z.boolean(),
  status: z.enum(CLAIM_STATUSES),
  supporting: z.number().int(),
  contradicting: z.number().int(),
  /** Distinct independent sites among the supporting sources. */
  independent_sources: z.number().int(),
  /** What is still missing for the claim to count as supported; empty when nothing is. */
  missing: z.string(),
  sources: z.array(z.string()),
});
export type Claim = z.infer<typeof ClaimSchema>;

/** Additive: a fact the research looked for and did not find, kept as a question instead of a dead end. */
export const OpenQuestionSchema = z.object({
  id: z.string(),
  fact: z.string(),
  evidence_class: z.enum(EVIDENCE_CLASSES).nullable(),
  /** True when another search could still find it; false when only the founder or a customer can answer it. */
  searchable: z.boolean(),
});
export type OpenQuestion = z.infer<typeof OpenQuestionSchema>;

export const MarketReportSchema = z.object({
  competitors: z.array(CompetitorSchema),
  market_size: z.array(MarketSizeSchema),
  signals: z.array(SignalSchema),
  conflicts: z.array(ConflictSchema),
  coverage_met: z.boolean(),
  /** Additive. */
  coverage: CoverageSchema,
  /** Additive: facts that were looked for and could not be sourced. */
  unknowns: z.array(z.string()),
  /** Additive. */
  reasoning_summary: z.string(),
  /** Additive: every sourced count of potential customers the research recorded. */
  customer_counts: z.array(CustomerCountSchema).optional(),
  /** Additive: null when no count of the target segment was found. */
  addressable_customers: AddressableCustomersSchema.nullable().optional(),
  /**
   * Additive: what the founder named as the idea's difference in this round, which is what every
   * `offers_difference` in `competitors` answers. null when the profile stated none. The next round keeps
   * those answers only if the founder still names the same difference.
   */
  stated_difference: z.string().nullable().optional(),
  /**
   * Additive: the searches the run made for products that already offer the stated difference, before
   * anything else. They are made by the program on every run, so "no competitor offers it" always rests on
   * having looked. Absent when the profile stated no difference.
   */
  difference_searches: z.array(z.object({ query: z.string(), results: z.number().int() })).optional(),
  /** Additive: how well each kind of evidence is covered, and why the research stopped. */
  evidence_coverage: EvidenceCoverageSchema.optional(),
  /** Additive: the evidence matrix. What the research set out to prove or disprove, and how each claim stands. */
  claims: z.array(ClaimSchema).optional(),
  /** Additive: sourced sizes of a typical target customer. */
  customer_sizes: z.array(CustomerSizeSchema).optional(),
  /** Additive: `unknowns` as a queue. The next round searches again for the ones marked searchable. */
  open_questions: z.array(OpenQuestionSchema).optional(),
});
export type MarketReport = z.infer<typeof MarketReportSchema>;

// ---------------------------------------------------------------------------
// BuildDecision ("Do we keep building?")
// ---------------------------------------------------------------------------

export const DIMENSIONS = [
  "market",
  "competition",
  "differentiation",
  "unit_economics",
  "willingness_to_pay",
  "founder_fit",
] as const;
export type Dimension = (typeof DIMENSIONS)[number];

const ScoresSchema = z.object({
  market: z.number().int(),
  competition: z.number().int(),
  differentiation: z.number().int(),
  unit_economics: z.number().int(),
  willingness_to_pay: z.number().int(),
  founder_fit: z.number().int(),
});

/**
 * Additive: the verdict.
 * - yes: enough checks pass and none fails. Weak points are listed as caveats.
 * - not_yet: nothing rules it out, but a check fails on something the founder can change, or too few checks pass.
 * - no: a check fails with nothing to change it to. Weak points and unknowns never give a "no".
 * - cannot_tell: too much could not be verified; the founder gets questions.
 */
export const LEVELS = ["yes", "not_yet", "no", "cannot_tell"] as const;
export type Level = (typeof LEVELS)[number];

/** Additive: how one of the six checks came out. */
export const CHECK_RESULTS = ["pass", "weak", "fail", "unknown"] as const;
export type CheckResult = (typeof CHECK_RESULTS)[number];

/**
 * Additive: one finding of the decision rules. Every check that did not pass has at least one.
 * - fail: evidence against the idea on this check.
 * - weak: bad but not fatal, with advice but no single target that fixes it.
 * - unknown: the evidence could not settle this check.
 */
export const FLAG_KINDS = ["fail", "weak", "unknown"] as const;
export type FlagKind = (typeof FLAG_KINDS)[number];

export const FlagSchema = z.object({
  dimension: z.enum(DIMENSIONS),
  kind: z.enum(FLAG_KINDS),
  /** Only for a fail: the founder can change it, and `advice` states the target. */
  fixable: z.boolean(),
  /** Id of the rule that fired, e.g. "unit_economics.price_below_floor". */
  rule: z.string(),
  /** Why the check did not pass: what the evidence says, with the numbers the rule used. */
  reason: z.string(),
  /** What to do about it. */
  advice: z.string(),
  sources: z.array(z.string()),
});
export type Flag = z.infer<typeof FlagSchema>;

/** Additive: how many of the checks came out each way. `passed` is the score; "yes" takes `needed`. */
export const ScoreSchema = z.object({
  passed: z.number().int(),
  weak: z.number().int(),
  failed: z.number().int(),
  unknown: z.number().int(),
  total: z.number().int(),
  needed: z.number().int(),
});
export type Score = z.infer<typeof ScoreSchema>;

/** Additive: the numbers the rules computed. Block C can anchor prices on them. */
export const DecisionMetricsSchema = z.object({
  direct_competitors: z.number().int(),
  strong_direct_competitors: z.number().int(),
  paid_competitors: z.number().int(),
  free_only_competitors: z.number().int(),
  /** Currency of the cost and prices below. Prices in other currencies are converted at approximate rates. */
  currency: z.string(),
  /** Cost of serving one customer for a month. */
  unit_cost: z.number().nullable(),
  /** unit_cost / (1 - target gross margin). */
  price_floor: z.number().nullable(),
  /** Monthly price of the comparable plan of each non-substitute competitor. */
  market_prices: z.object({ count: z.number().int(), min: z.number(), median: z.number(), max: z.number() }).nullable(),
  founder_price: z.number().nullable(),
  /** Revenue goal per year / the market figure closest to the founder's segment. */
  goal_share_of_market: z.number().nullable(),
  /** Additive: target customers counted in the founder's geographies (`MarketReport.addressable_customers.total`). */
  addressable_customers: z.number().nullable().optional(),
  /**
   * Additive: addressable customers x the median comparable competitor price x 12, in `currency` per year.
   * When present, `goal_share_of_market` is measured against the counted market: against the floor below
   * when the target segment was counted somewhere, so the share shown is the cautious one.
   */
  bottom_up_market: z.number().nullable().optional(),
  /**
   * Additive: the customers counted as the target segment itself, leaving out geographies where only a broader
   * population was counted. `addressable_customers` is the ceiling and this is the floor; they are equal when
   * every count is of the target segment.
   */
  target_segment_customers: z.number().nullable().optional(),
  /** Additive: `target_segment_customers` x the same price x 12. A goal within reach of this is within reach whatever the broader counts hold. */
  bottom_up_market_floor: z.number().nullable().optional(),
  /**
   * Additive: plans named as comparable whose price could not be set next to the others, and why, such as a
   * currency with no exchange rate. They are not in `market_prices`.
   */
  prices_not_compared: z.array(z.object({ competitor: z.string(), plan: z.string(), reason: z.string() })).optional(),
  /**
   * Additive: what each competitor's entry plan costs one customer a month at three team sizes, so that a
   * price per user can be set next to a price per location. See `PriceScenariosSchema`.
   */
  price_scenarios: z.lazy(() => PriceScenariosSchema).nullable().optional(),
  /**
   * Additive: a price to put to the founder when the profile names none: the higher of `price_floor` and the
   * median competitor price, rounded up. A proposal that no rule of the decision reads. Absent when the
   * profile names a price, or when neither number is known.
   */
  suggested_price: z.number().nullable().optional(),
  /**
   * Additive: `target_segment_customers` plus an estimate for each geography where only a broader population
   * was counted (the "target_customers:…" entries of `BuildDecision.gaps`). An estimate, not a count.
   */
  estimated_target_segment_customers: z.number().nullable().optional(),
});
export type DecisionMetrics = z.infer<typeof DecisionMetricsSchema>;

const ScenarioAmountsSchema = z.object({ small: z.number(), typical: z.number(), large: z.number() });

/**
 * Additive: competitor prices brought to one basis, a customer's monthly bill, at a small, a typical and
 * a large team. The team sizes come from sourced customer sizes where the research found any ("sourced");
 * otherwise they are an assumption and say so ("assumed"), and no rule of the decision uses them.
 */
export const PriceScenariosSchema = z.object({
  team_sizes: ScenarioAmountsSchema,
  basis: z.enum(["sourced", "assumed"]),
  /** The pages the team sizes were read from. Empty when they are assumed. */
  size_sources: z.array(z.string()),
  currency: z.string(),
  plans: z.array(
    z.object({
      competitor: z.string(),
      plan: z.string(),
      /** per_head: the price is per user or employee and was multiplied by the team size. flat: per location, account or company. */
      charged: z.enum(["per_head", "flat"]),
      monthly: ScenarioAmountsSchema,
    }),
  ),
  /** Across the competitors, at the typical team size. null with fewer than two plans. */
  typical: z.object({ count: z.number().int(), min: z.number(), median: z.number(), max: z.number() }).nullable(),
  not_normalized: z.array(z.object({ competitor: z.string(), plan: z.string(), reason: z.string() })),
});
export type PriceScenarios = z.infer<typeof PriceScenariosSchema>;

/**
 * Additive: where an estimate's inputs come from (`unknowns.ts`).
 * - derived: every input is a checked fact, or the founder's own value, about the same scope.
 * - proxy: every input is sourced, but one is about another scope, such as another country.
 * - assumed: an input has no source at all, such as a default team size. No rule of the decision reads it.
 */
export const GRADES = ["derived", "proxy", "assumed"] as const;
export type Grade = (typeof GRADES)[number];

/**
 * Additive: what is done about a fact a check needed and did not get.
 * - derive: code computes a value from facts already checked.
 * - search: the research can still find it; it stays in the queue for the next pass or round.
 * - assume: it can be computed only with an unsourced default; the range is shown and no rule uses it.
 * - ask_founder: only the founder knows or decides it.
 * - test_with_customers: no web page can settle it.
 * - open: none of these applies.
 */
export const ROUTES = ["derive", "search", "assume", "ask_founder", "test_with_customers", "open"] as const;
export type Route = (typeof ROUTES)[number];

export const GAP_STATUSES = ["estimated", "queued", "asked", "open"] as const;
export type GapStatus = (typeof GAP_STATUSES)[number];

/** One number an estimate was computed from. `source` is null when nobody states it. */
const EstimateInputSchema = z.object({ label: z.string(), value: z.number(), source: z.string().nullable(), quote: z.string().optional() });

/** Additive: a value code computed for a missing fact. It never replaces a fact: where the fact exists, no estimate is made. */
export const EstimateSchema = z.object({
  value: z.number(),
  /** The range the value moves in when the assumption does. Absent when there is nothing to vary. */
  low: z.number().optional(),
  high: z.number().optional(),
  unit: z.string(),
  currency: z.string().optional(),
  grade: z.enum(GRADES),
  /** True when a rule of the decision read this value. Never true for "assumed". */
  used: z.boolean(),
  /** How the value was computed, in words. */
  formula: z.string(),
  inputs: z.array(EstimateInputSchema),
  /** What has to hold for the value to be right. */
  assumption: z.string(),
  /** How to replace the estimate with a fact. */
  verify: z.string(),
});
export type Estimate = z.infer<typeof EstimateSchema>;

/** Additive: a value proposed for something only the founder sets. No rule reads it. */
export const SuggestionSchema = z.object({ value: z.number(), currency: z.string(), formula: z.string(), inputs: z.array(EstimateInputSchema) });
export type Suggestion = z.infer<typeof SuggestionSchema>;

/** Additive: one fact a check needed and did not get, and what was done about it. */
export const GapSchema = z.object({
  /** Fixed per kind of gap: "market_price", "target_customers:Finland", "founder_price". */
  id: z.string(),
  /** The check the missing fact bears on. */
  dimension: z.enum(DIMENSIONS),
  /** The missing fact, in words. */
  fact: z.string(),
  route: z.enum(ROUTES),
  status: z.enum(GAP_STATUSES),
  estimate: EstimateSchema.optional(),
  suggestion: SuggestionSchema.optional(),
  /** For "ask_founder", and for an estimate the founder can confirm. */
  question: z.string().optional(),
  /** Where the research's own records carry the same gap. */
  links: z
    .object({
      evidence_classes: z.array(z.enum(EVIDENCE_CLASSES)).optional(),
      open_question_ids: z.array(z.string()).optional(),
      claim_ids: z.array(z.string()).optional(),
    })
    .optional(),
});
export type Gap = z.infer<typeof GapSchema>;

export const BuildDecisionSchema = z.object({
  /** "build" only for the level "yes", which goes straight to block C. */
  decision: z.enum(["build", "iterate"]),
  /** "missing_data" for "cannot_tell"; "weak_idea" for "not_yet" and "no". */
  iterate_reason: z.enum(["missing_data", "weak_idea"]).nullable(),
  /** Derived from `checks`: 5 pass, 3 weak or unknown, 2 fail the founder can fix, 1 fail. */
  scores: ScoresSchema,
  justifications: z.array(
    z.object({ dimension: z.enum(DIMENSIONS), text: z.string(), sources: z.array(z.string()) }),
  ),
  questions_for_founder: z.array(z.string()),
  /** For "not_yet", what would get it to a yes; for "no", the pivots. */
  suggested_changes: z.array(z.string()),
  reasoning_summary: z.string(),
  /** Additive. */
  level: z.enum(LEVELS),
  /** Additive: the result of each check. */
  checks: z.object({
    market: z.enum(CHECK_RESULTS),
    competition: z.enum(CHECK_RESULTS),
    differentiation: z.enum(CHECK_RESULTS),
    unit_economics: z.enum(CHECK_RESULTS),
    willingness_to_pay: z.enum(CHECK_RESULTS),
    founder_fit: z.enum(CHECK_RESULTS),
  }),
  /** Additive. */
  score: ScoreSchema,
  /** Additive: why each check that did not pass did not, with advice. Weakest first. */
  flags: z.array(FlagSchema),
  /** Additive. */
  metrics: DecisionMetricsSchema,
  /** Additive: dimensions the evidence could not settle. */
  insufficient_evidence: z.array(z.enum(DIMENSIONS)),
  /** Additive. */
  round: z.number().int(),
  /** Additive: true when the loop cap is reached, so "iterate" is a final verdict, not another round. */
  final_recommendation: z.boolean(),
  /**
   * Additive: how much the evidence behind the checks can carry. "high": every researched check rests on
   * covered evidence and most of it is strong. "low": two or more rest on weak or missing evidence.
   * Absent when the report carries no evidence coverage (a run from before it was measured).
   */
  confidence: z.enum(["high", "medium", "low"]).optional(),
  /** Additive: for each check, the kinds of evidence it rests on and how well the research covered them. */
  evidence: z
    .array(
      z.object({
        dimension: z.enum(DIMENSIONS),
        level: z.enum(EVIDENCE_LEVELS),
        classes: z.array(z.enum(EVIDENCE_CLASSES)),
        note: z.string(),
      }),
    )
    .optional(),
  /**
   * Additive: the claims the web could not settle. The research gives the strongest hypothesis the evidence
   * supports; these are what a conversation with customers has to test.
   */
  assumptions_to_test: z
    .array(z.object({ claim_id: z.string(), claim: z.string(), dimension: z.enum(DIMENSIONS), status: z.enum(CLAIM_STATUSES), why: z.string() }))
    .optional(),
  /**
   * Additive: every fact a check needed and did not get, and what was done about each: estimated from facts
   * the research checked, sent back to the search queue, put to the founder, left to a conversation with
   * customers, or left open (`unknowns.ts`). Empty when nothing was missing.
   */
  gaps: z.array(GapSchema).optional(),
  /**
   * Additive: the checks whose result rests on an estimate (an entry of `gaps` with `estimate.used`). They
   * count in `score` like any other; the assumption each rests on is the first thing to verify.
   */
  estimated_checks: z.array(z.enum(DIMENSIONS)).optional(),
});
export type BuildDecision = z.infer<typeof BuildDecisionSchema>;
