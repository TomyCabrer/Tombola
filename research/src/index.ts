import type Anthropic from "@anthropic-ai/sdk";
import { loadConfig, type ResearchConfig, type ResearchConfigOverrides } from "./config";
import { MarketReportSchema, parseIdeaProfile, type BuildDecision, type IdeaProfile, type MarketReport } from "./contracts";
import { assessIdea, decide, toBuildDecision } from "./decision";
import { claimLedger, coverageOf, gradeEvidence, openClasses } from "./evidence";
import { Findings } from "./findings";
import { IntakePlanError, readKeenableInput, type IntakePlan } from "./intake";
import { siteOf, type EvidenceEntry } from "./ledger";
import { createAnthropic, meterUsage, type LlmUsage } from "./llm";
import { makePlan, type ResearchPlan } from "./plan";
import { buildReport } from "./report";
import { runResearch, type StageReport } from "./research";
import { runKey } from "./runkey";
import { ResearchSession, createKeenable, type KeenableLike, type ResearchEvent } from "./session";
import type { Assessment } from "./verdict";
import type { FamilyYield, SearchYield } from "./yield";

export * from "./contracts";
export { STAGES, defaultConfig, loadConfig, type ResearchConfig, type ResearchConfigOverrides, type StageName } from "./config";
export { CLASS_LABEL, claimLedger, confidenceOf, dimensionEvidence, gradeEvidence } from "./evidence";
export { priceScenarios } from "./normalize";
export type { StageReport } from "./research";
export type { FamilyYield, SearchYield } from "./yield";
export { decide, toBuildDecision } from "./decision";
export {
  IDEA_PROFILE_V1,
  KEENABLE_INPUT_V1,
  IntakePlanError,
  fromIdeaProfileV1,
  isIdeaProfileV1,
  isKeenableInput,
  readKeenableInput,
  type IntakePlan,
} from "./intake";
export { DEFAULT_BLOCK_C_URL, HandoffError, sendToBlockC, toBlockCPayload, type BlockCHandoff, type BlockCPayload } from "./handoff";
export { LlmOutputError, LlmRefusalError } from "./llm";
export type { PlannedQuery, ResearchPlan } from "./plan";
export { BudgetExhaustedError, type KeenableLike, type ResearchEvent } from "./session";
export { LEVEL_MEANING, judge, type Assessment, type Verdict } from "./verdict";

export interface BlockBOptions {
  config?: ResearchConfigOverrides;
  /** Called as the run progresses, for the chat UI. */
  onEvent?: (event: ResearchEvent) => void;
  /**
   * The previous round's result (its report is enough), when the founder came back with an updated profile.
   * With its decision included, a profile that states no round is taken as the round after it.
   */
  previous?: { report: MarketReport; decision?: { round: number } };
  /** Which founder round this is, for a profile that does not say (`idea-profile/v1` has no round). */
  round?: number;
  /**
   * Block A's `keenable-input/v1` bundle for this profile. Its queued searches run first, its subject is
   * never recorded as a competitor, and its coverage minimums apply unless `config` sets them.
   */
  researchInput?: unknown;
  anthropic?: Anthropic;
  keenable?: KeenableLike;
}

export interface BlockBResult {
  profile: IdeaProfile;
  plan: ResearchPlan;
  report: MarketReport;
  decision: BuildDecision;
  /** The "why we concluded this" summaries (README §4) and what the run cost in Keenable calls. */
  trace: {
    reasoning: { plan: string; research: string; report: string; decision: string };
    /** The fact sheet the verdict was computed from: `judge` on it gives the same decision again, without the model. */
    assessment: Assessment;
    keenable: { units_used: number; budget: number; searches: number; pages_read: number; requests: number; sources_seen: number };
    /** Tokens used by all LLM steps of this run, with a rough cost, in total and for each step. */
    llm: LlmUsage;
    /** For every source the report cites: the text Keenable returned for it, so each fact can be checked by eye. */
    evidence: EvidenceEntry[];
    /** What the code-side checks did during research. */
    checks: {
      records_accepted: number;
      /** Records the checks refused, with the reason the model was given. It may have corrected and re-recorded them. */
      records_rejected: Array<{ kind: string; label: string; reason: string }>;
      /** Answers from Keenable's page reader that stated things the page's own text does not contain. */
      answers_not_matching_page: Array<{ url: string; missing: string[] }>;
    };
    research_stopped_at_turn_cap: boolean;
    /** What each stage of the research did: units, searches, records, and which kinds of evidence it left open. */
    stages?: StageReport[];
    /**
     * What every search brought in, and the same added up for each kind of evidence: new pages, pages read,
     * facts recorded from them, and the units one recorded fact cost.
     */
    search_yield?: { searches: SearchYield[]; families: FamilyYield[] };
    config: ResearchConfig;
    /** What this run is found again by among saved runs: its profile, block A's plan and the earlier round's report. */
    run_key?: string;
  };
}

/**
 * The confirmed profile block B runs on, with its round settled. A profile
 * that states a round keeps it. Otherwise the round is `options.round`, or the
 * one after the previous result's, or 1.
 */
export function prepareProfile(ideaProfile: unknown, options: Pick<BlockBOptions, "previous" | "round"> = {}): IdeaProfile {
  const profile = parseIdeaProfile(ideaProfile);
  const stated = typeof ideaProfile === "object" && ideaProfile !== null && typeof (ideaProfile as { round?: unknown }).round === "number";
  if (!stated) {
    const round = options.round ?? (options.previous?.decision ? options.previous.decision.round + 1 : undefined);
    if (round !== undefined && Number.isInteger(round) && round >= 1) profile.round = round;
  }
  return profile;
}

/** A report as its contract has it, so that the same report gives the same run key however it was loaded. */
export function comparableReport(report: MarketReport): MarketReport {
  const parsed = MarketReportSchema.safeParse(report);
  return parsed.success ? parsed.data : report;
}

/** The founder's own product, from the profile and from block A's bundle: it is never a competitor. */
function ownProduct(profile: IdeaProfile, intake: IntakePlan | undefined): { names: string[]; sites: string[] } {
  const urls = [typeof profile.website_url === "string" ? profile.website_url : null, intake?.subject.website_origin ?? null];
  const sites = urls.map((url) => (url ? siteOf(url) : null)).filter((site): site is string => site !== null);
  const names = [profile.name, intake?.subject.name ?? ""].map((name) => name.trim()).filter(Boolean);
  return { names: [...new Set(names)], sites: [...new Set(sites)] };
}

/** Block A's coverage minimums sit under the caller's own settings: an explicit setting wins. */
function configWithIntake(overrides: ResearchConfigOverrides | undefined, intake: IntakePlan | undefined): ResearchConfigOverrides | undefined {
  if (!intake || Object.keys(intake.coverage).length === 0) return overrides;
  return { ...overrides, coverage: { ...intake.coverage, ...overrides?.coverage } };
}

/**
 * Block A's queued searches are paid from its own search allowance, on top of block B's budget: one unit
 * each. Without that they would take a quarter of the budget from the reading the research needs afterwards.
 */
export function withQueuedSearches(config: ResearchConfig, intake: IntakePlan | undefined): ResearchConfig {
  if (!intake || intake.queries.length === 0) return config;
  const funded = Math.min(intake.queries.length, intake.budget?.max_searches ?? intake.queries.length);
  return { ...config, keenable: { ...config.keenable, budget: config.keenable.budget + funded, queuedSearches: funded } };
}

/**
 * Block B, start to finish: confirmed IdeaProfile in, MarketReport and
 * BuildDecision out. Throws `NotConfirmedError` if the founder has not
 * confirmed the profile.
 */
export async function runBlockB(ideaProfile: unknown, options: BlockBOptions = {}): Promise<BlockBResult> {
  const profile = prepareProfile(ideaProfile, options);
  const intake = options.researchInput === undefined ? undefined : readKeenableInput(options.researchInput);
  if (intake?.profile_id && typeof profile.profile_id === "string" && intake.profile_id !== profile.profile_id) {
    throw new IntakePlanError(
      `The keenable-input bundle was planned for profile "${intake.profile_id}", but the profile given is "${profile.profile_id}".`,
    );
  }
  const config = withQueuedSearches(loadConfig(configWithIntake(options.config, intake)), intake);
  const report_ = options.onEvent ?? (() => {});
  const checks: BlockBResult["trace"]["checks"] = { records_accepted: 0, records_rejected: [], answers_not_matching_page: [] };
  const onEvent = (event: ResearchEvent) => {
    if (event.type === "record") checks.records_accepted++;
    else if (event.type === "rejected") checks.records_rejected.push({ kind: event.kind, label: event.label, reason: event.reason });
    else if (event.type === "unsupported_answer") checks.answers_not_matching_page.push({ url: event.url, missing: event.missing });
    report_(event);
  };
  const anthropic = options.anthropic ?? createAnthropic();
  const usage = meterUsage(anthropic);
  const session = new ResearchSession(options.keenable ?? createKeenable(), config.keenable, onEvent);
  const findings = new Findings(session.ledger, config.coverage, profile.target_customer.geography, ownProduct(profile, intake), config.evidence);
  if (options.previous) findings.seed(options.previous.report);

  onEvent({ type: "step", step: "plan" });
  const plan = await makePlan(anthropic, config, profile, options.previous?.report, intake);

  // The earlier round's "already offers it" answers hold only if the founder still names the same difference.
  findings.setStatedDifference(plan.stated_difference ?? null, options.previous?.report.stated_difference);
  // A fact can only be tied to a claim this plan states.
  findings.setClaims((plan.claims ?? []).map((claim) => claim.id));
  onEvent({ type: "step", step: "research" });
  const research = await runResearch(anthropic, config, { profile, plan, session, findings }, onEvent);

  onEvent({ type: "step", step: "report" });
  const merged = await buildReport(anthropic, config, profile, findings, session.ledger);
  // Coverage is graded again on the report as merged: two records of one product count once, and an excluded one not at all.
  const classes = coverageOf(
    gradeEvidence(
      {
        competitors: merged.competitors,
        marketSize: merged.market_size,
        customerCounts: merged.customer_counts ?? [],
        customerSizes: merged.customer_sizes ?? [],
        signals: merged.signals,
        geographies: profile.target_customer.geography,
        statedDifference: findings.statedDifference,
        differenceSearches: session.yields.searchesFor("differentiation").length,
        spaceDeclaredEmpty: merged.coverage.space_declared_empty,
      },
      config,
    ),
    { searches: session.yields.counts(), exhausted: session.yields.exhausted, notSearchable: findings.notSearchable() },
  );
  const report: MarketReport = {
    ...merged,
    stated_difference: findings.statedDifference,
    ...(findings.statedDifference
      ? { difference_searches: research.differenceSearches.map((search) => ({ query: search.query, results: search.hits.length })) }
      : {}),
    evidence_coverage: {
      classes,
      open: openClasses(classes),
      stop_reason: research.stopReason,
      stages: research.stages.map((stage) => stage.stage),
    },
    ...(plan.claims?.length ? { claims: claimLedger(plan.claims, merged.signals) } : {}),
  };

  onEvent({ type: "step", step: "decision" });
  const assessment = await assessIdea(anthropic, config, profile, report);
  const decision = toBuildDecision(decide(profile, report, assessment, config));

  return {
    profile,
    plan,
    report,
    decision,
    trace: {
      reasoning: {
        plan: plan.reasoning_summary,
        research: research.summary,
        report: report.reasoning_summary,
        decision: decision.reasoning_summary,
      },
      assessment,
      keenable: {
        units_used: session.unitsUsed,
        budget: session.budget,
        searches: session.searchCount,
        pages_read: session.pageCount,
        requests: session.requestCount,
        sources_seen: session.ledger.size,
      },
      llm: usage.summary(config.model),
      evidence: session.ledger.evidenceFor([
        ...report.competitors.flatMap((c) => c.sources),
        ...report.competitors.flatMap((c) => (c.offers_difference ? [c.offers_difference.source] : [])),
        ...report.market_size.map((m) => m.source),
        ...report.signals.map((s) => s.source),
        ...(report.customer_counts ?? []).map((c) => c.source),
        ...(report.customer_sizes ?? []).map((c) => c.source),
        ...report.conflicts.flatMap((c) => c.sources),
      ]),
      checks,
      research_stopped_at_turn_cap: research.stoppedAtTurnCap,
      stages: research.stages,
      search_yield: { searches: session.yields.searches, families: session.yields.families(config.evidence.saturationWindow) },
      config,
      run_key: runKey(profile, intake?.plan_id ?? null, options.previous ? comparableReport(options.previous.report) : undefined),
    },
  };
}
