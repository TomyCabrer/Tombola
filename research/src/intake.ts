/**
 * Block A's hand-off formats, read into what block B runs on.
 *
 * Block A confirms an `idea-profile/v1`: every field is a wrapper holding a
 * status, a value and where the value came from. Its planner turns that
 * profile into a `keenable-input/v1` bundle of queued searches
 * (docs/RESEARCH-INPUT.md on the input branch). Both are read here, so no
 * other file of block B depends on their shape.
 */

export const IDEA_PROFILE_V1 = "idea-profile/v1";
export const KEENABLE_INPUT_V1 = "keenable-input/v1";

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

/** A field value as one line of text, or undefined when it holds nothing. */
function asText(value: unknown): string | undefined {
  if (typeof value === "string") return value.trim() || undefined;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (Array.isArray(value)) {
    const parts = value.map(asText).filter((part): part is string => part !== undefined);
    return parts.length > 0 ? parts.join(", ") : undefined;
  }
  if (isRecord(value)) return Object.keys(value).length > 0 ? JSON.stringify(value) : undefined;
  return undefined;
}

const hasValue = (value: unknown): boolean =>
  value !== null && value !== undefined && value !== "" && !(Array.isArray(value) && value.length === 0);

// ---------------------------------------------------------------------------
// idea-profile/v1
// ---------------------------------------------------------------------------

export function isIdeaProfileV1(input: unknown): input is Json {
  return isRecord(input) && input.schema_version === IDEA_PROFILE_V1;
}

/**
 * An `idea-profile/v1` as the flat profile of README §5, before validation.
 *
 * Only fields whose status is "known" are taken as the founder's facts. A
 * field with any other status and a value is listed under `uncertain_fields`,
 * where the model can see it but no rule reads it. Fields the flat shape has
 * no place for (solution, differentiation, pricing signal, funding, traction)
 * are kept under their own names, so every step that reads the profile sees them.
 */
export function fromIdeaProfileV1(input: Json): Json {
  const fields = isRecord(input.fields) ? input.fields : {};
  const uncertain: Json = {};

  const known = (key: string): unknown => {
    const box = fields[key];
    if (!isRecord(box)) return undefined;
    if (box.status === "known") return box.value;
    if (box.status !== "unknown" && hasValue(box.value)) uncertain[key] = box.value;
    return undefined;
  };
  const text = (key: string) => asText(known(key));

  const flat: Json = { source_schema: IDEA_PROFILE_V1 };
  const set = (key: string, value: unknown) => {
    if (hasValue(value)) flat[key] = value;
  };

  set("profile_id", asText(input.id));
  set("name", text("name"));

  // The flat profile has one line for what the product is. Block A keeps the
  // founder's pitch (`one_liner`) apart from what the product does (`solution`).
  const oneLiner = text("one_liner");
  const solution = text("solution");
  set("one_liner", oneLiner ?? solution);
  if (oneLiner && solution && oneLiner !== solution) set("solution", solution);
  set("problem", text("problem"));

  const customer = known("target_customer");
  if (isRecord(customer)) {
    const target: Json = {};
    const segment = asText(customer.segment);
    const description = asText(customer.description);
    if (segment) target.segment = segment;
    if (Array.isArray(customer.geography)) {
      target.geography = customer.geography.map(asText).filter((g): g is string => g !== undefined);
    }
    if (description) target.description = description;
    set("target_customer", target);
  } else {
    const described = asText(customer);
    if (described) set("target_customer", { description: described });
  }

  set("current_alternative", text("current_alternative"));
  set("business_model_guess", text("business_model"));

  const costs = known("unit_costs");
  if (Array.isArray(costs)) {
    const usable: Json[] = [];
    const notes: string[] = [];
    for (const item of costs) {
      if (isRecord(item) && typeof item.driver === "string" && typeof item.cost_per_unit === "number" && Number.isFinite(item.cost_per_unit)) {
        usable.push({
          ...item,
          unit: typeof item.unit === "string" ? item.unit : "",
          currency: typeof item.currency === "string" && item.currency.trim() ? item.currency : "USD",
        });
      } else {
        const note = asText(item);
        if (note) notes.push(note);
      }
    }
    set("unit_costs", usable);
    // A cost block B cannot compute with: shown to the model, never used as a number.
    set("unit_cost_notes", notes);
  } else {
    set("unit_cost_notes", asText(costs));
  }

  const expectations: Json = {};
  const marketSize = text("market_size_expectation");
  const revenueGoal = text("revenue_goal");
  const competitors = known("competitor_hypotheses");
  if (marketSize) expectations.market_size = marketSize;
  if (revenueGoal) expectations.revenue_goal = revenueGoal;
  if (Array.isArray(competitors)) {
    const names = competitors
      .map((entry) => (isRecord(entry) ? asText(entry.name) : asText(entry)))
      .filter((name): name is string => name !== undefined);
    if (names.length > 0) expectations.competitors = names;
  }
  set("founder_expectations", Object.keys(expectations).length > 0 ? expectations : undefined);

  set("stage", text("stage"));
  for (const key of ["differentiation", "pricing_signal", "funding_status", "traction_signal"]) set(key, text(key));

  if (typeof input.website_url === "string" && originOf(input.website_url)) set("website_url", input.website_url);
  if (typeof input.round === "number" && Number.isInteger(input.round) && input.round >= 1) flat.round = input.round;

  const confirmation = isRecord(input.confirmation) ? input.confirmation : {};
  flat.confirmed_by_user = input.status === "confirmed" && confirmation.confirmed_by_user === true;
  set("confirmed_at", asText(confirmation.confirmed_at));
  set("confirmed_playback", asText(confirmation.playback));
  set("uncertain_fields", Object.keys(uncertain).length > 0 ? uncertain : undefined);

  return flat;
}

function originOf(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const parsed = new URL(url);
  return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : null;
}

// ---------------------------------------------------------------------------
// keenable-input/v1
// ---------------------------------------------------------------------------

/** The bundle is not one block B can run. */
export class IntakePlanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IntakePlanError";
  }
}

/** What each of the planner's query families is looking for, in the terms of block B's own plan. */
const PURPOSE_OF_FAMILY = {
  direct: "competitors",
  indirect: "competitors",
  category: "competitors",
  pricing: "pricing",
  market: "market_size",
  demand: "willingness_to_pay",
} as const;
export type QueryPurpose = (typeof PURPOSE_OF_FAMILY)[keyof typeof PURPOSE_OF_FAMILY];

/** The kind of evidence each of the planner's query families is for, as block B's evidence coverage names them. */
const EVIDENCE_OF_FAMILY = {
  direct: "competitors",
  indirect: "substitutes",
  category: "category",
  pricing: "pricing",
  market: "market_size",
  demand: "willingness_to_pay",
} as const;
export type QueryEvidenceClass = (typeof EVIDENCE_OF_FAMILY)[keyof typeof EVIDENCE_OF_FAMILY];

/** The coverage criteria of the bundle, by the setting of block B's that each one sets. All six are counted. */
const COVERAGE_SETTING = {
  distinct_verified_competitors: "minCompetitors",
  competitors_with_observed_price: "minCompetitorsWithPricing",
  scoped_market_estimates: "minMarketSizeFigures",
  documented_substitutes: "minSubstitutes",
  buyer_payment_observations: "minPaymentObservations",
  independent_category_sources: "minCategorySources",
} as const;
type CoverageSetting = (typeof COVERAGE_SETTING)[keyof typeof COVERAGE_SETTING];

export interface IntakeQuery {
  /** The planner's id for the query, unique within the bundle. */
  id: string;
  family: string;
  purpose: QueryPurpose;
  /** The kind of evidence the search is for. */
  evidence_class: QueryEvidenceClass;
  query: string;
  /** The planner's reason for the search, in one sentence. */
  looking_for: string;
}

/** The parts of a `keenable-input/v1` bundle block B acts on. */
export interface IntakePlan {
  plan_id: string;
  profile_id: string | null;
  /** The founder's own product: never a competitor. */
  subject: { name: string | null; website_origin: string | null };
  /** In the order the planner wants them run. */
  queries: IntakeQuery[];
  /** Coverage minimums the planner sets for criteria block B counts. */
  coverage: Partial<Record<CoverageSetting, number>>;
  /** Criteria of the bundle that block B has no count for, kept so the run can say so. Empty for the six the planner sets today. */
  criteria_not_counted: Array<{ metric: string; minimum: number }>;
  /** The planner's request allowances. Reported with the run; block B's own budget setting is what limits it. */
  budget: { max_searches: number; reserved_followups: number; max_fetches: number; results_per_search: number } | null;
}

export function isKeenableInput(input: unknown): input is Json {
  return isRecord(input) && input.schema_version === KEENABLE_INPUT_V1;
}

export function readKeenableInput(input: unknown): IntakePlan {
  if (!isKeenableInput(input)) {
    throw new IntakePlanError(`Expected a "${KEENABLE_INPUT_V1}" bundle (the keenable-input.json written by scripts/research-plan.mjs).`);
  }
  const planId = asText(input.plan_id);
  if (!planId || !Array.isArray(input.queries)) {
    throw new IntakePlanError("The keenable-input bundle has no plan_id or no queries.");
  }
  const plan = isRecord(input.plan) ? input.plan : {};

  const queries: Array<IntakeQuery & { priority: number }> = [];
  const seen = new Set<string>();
  input.queries.forEach((entry, position) => {
    if (!isRecord(entry)) return;
    const query = asText(isRecord(entry.search) ? entry.search.query : undefined);
    const family = asText(entry.family) ?? "";
    const purpose = (PURPOSE_OF_FAMILY as Record<string, QueryPurpose>)[family];
    const id = asText(entry.id) ?? `q${position + 1}`;
    if (!query || !purpose || seen.has(query.toLowerCase())) return;
    seen.add(query.toLowerCase());
    queries.push({
      id,
      family,
      purpose,
      evidence_class: (EVIDENCE_OF_FAMILY as Record<string, QueryEvidenceClass>)[family]!,
      query,
      looking_for: asText(entry.purpose) ?? "",
      priority: typeof entry.priority === "number" ? entry.priority : position + 1,
    });
  });
  queries.sort((a, b) => a.priority - b.priority);

  const coverage: IntakePlan["coverage"] = {};
  const notCounted: IntakePlan["criteria_not_counted"] = [];
  const criteria = isRecord(plan.coverage) && Array.isArray(plan.coverage.criteria) ? plan.coverage.criteria : [];
  for (const criterion of criteria) {
    if (!isRecord(criterion) || typeof criterion.metric !== "string" || typeof criterion.minimum !== "number") continue;
    const setting = (COVERAGE_SETTING as Record<string, CoverageSetting>)[criterion.metric];
    if (setting && Number.isInteger(criterion.minimum) && criterion.minimum >= 0) coverage[setting] = criterion.minimum;
    else notCounted.push({ metric: criterion.metric, minimum: criterion.minimum });
  }

  const subject = isRecord(plan.subject) ? plan.subject : {};
  const subjectName = isRecord(subject.name) ? asText(subject.name.text) : asText(subject.name);
  const origin = typeof subject.website_origin === "string" ? originOf(subject.website_origin) : null;

  const allowance = isRecord(plan.budget) ? plan.budget : null;
  const count = (key: string) => (allowance && typeof allowance[key] === "number" ? (allowance[key] as number) : null);
  const [maxSearches, reserved, maxFetches, perSearch] = [
    count("max_searches"),
    count("reserved_followups"),
    count("max_fetches"),
    count("results_per_search"),
  ];

  return {
    plan_id: planId,
    profile_id: asText(plan.profile_id) ?? null,
    subject: { name: subjectName ?? null, website_origin: origin },
    queries: queries.map(({ priority: _, ...query }) => query),
    coverage,
    criteria_not_counted: notCounted,
    budget:
      maxSearches !== null && maxFetches !== null
        ? { max_searches: maxSearches, reserved_followups: reserved ?? 0, max_fetches: maxFetches, results_per_search: perSearch ?? 0 }
        : null,
  };
}
