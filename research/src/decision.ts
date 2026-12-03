import type Anthropic from "@anthropic-ai/sdk";
import type { ResearchConfig } from "./config";
import { DIMENSIONS, type BuildDecision, type CheckResult, type Dimension, type IdeaProfile, type MarketReport } from "./contracts";
import { asJson, structuredCall } from "./llm";
import { AssessmentSchema, judge, type Assessment, type Verdict } from "./verdict";

/**
 * "Do we keep building?" (README §3 B), in two halves. The model reads the
 * evidence and fills in a fact sheet (`assessIdea`). A program applies fixed
 * rules to the fact sheet and returns the verdict: the result of each check,
 * why, and advice (`judge` in `verdict.ts`). The model never scores the idea
 * and never sees the verdict.
 */

const SYSTEM = `You prepare the facts for the build decision in Founder Copilot, a tool that helps an early-stage founder decide whether an idea is worth building.

You get the founder's confirmed idea profile and a market report whose every fact has a source. Fill in the fact sheet. A program then applies fixed rules to it and returns the verdict with its reasons, so that the same evidence always leads to the same decision and the founder can see exactly which fact produced which finding. That only works if every answer describes the evidence rather than your impression of the idea:

- Do not score the idea or say whether it should be built, and do not lean an answer toward the verdict you expect. Pick the category the evidence supports and let the program decide.
- Answer from the profile and the report only. What you know about a company from elsewhere does not count, because the founder is shown every finding next to its source.
- Apply each field's definition as written. Two readings of the same report must give the same fact sheet, so when two categories seem to fit, take the one whose definition names evidence the report contains.
- For the difference, start from the profile: write down what it says this product does that the alternatives do not, then list every competitor whose record shows it already offers that. Do not credit the idea with a difference the profile does not state, such as a better way of doing the same thing.
- The report's \`claims\` are what the research set out to prove or disprove, each with how it stands, counted by code from the signals recorded for it. Read them first. A claim that is contradicted or mixed counts against the answer it bears on. One that is under_evidenced, no_evidence or not_searchable is not evidence either way.
- Each signal says what it is evidence of (\`kind\`), who published it (\`publisher\`) and whether that is someone other than a vendor (\`independent\`). What customers suffer, want or pay rests on independent signals: a vendor describing its customers' problem is marketing. A vendor's page is still the source for what that vendor sells, charges and reports about itself.
- \`evidence_coverage\` says how well each kind of evidence was covered. A kind that is exhausted was searched from several angles without result.
- When the report and the profile do not settle a question, answer "unknown". The program turns an unknown into a question for the founder, which serves them better than a confident guess. The report's \`unknowns\` list holds what the research looked for and could not find: treat those as unknown, not as evidence against the idea.
- Do no arithmetic. Copy numbers exactly as the profile states them, with their period and currency. The program annualises, converts currencies and computes costs, price floors and margins.
- Point at the report instead of restating it: competitor names and plan names exactly as written, market figures by their \`index\`. The program reads the numbers from the report itself.
- A plan is comparable when a customer of this idea could buy it instead and its price can be set next to the founder's. A flat price per account, per company or per location can be set next to a price per location. A price per user or per employee cannot: answer null.
- Each note is one line a non-technical founder can follow. Cite the report's source URLs for market facts. Facts the founder stated need no URL, but say they are the founder's.

Questions for the founder are only for answers you had to mark unknown and that the founder could settle in a sentence or two.

Pivots are shown only if the program decides the idea is not worth building as stated. Give the two or three nearest directions this evidence would support, each specific to what the research found.`;

/** The model's half: profile and report in, fact sheet out. */
export async function assessIdea(
  client: Anthropic,
  config: ResearchConfig,
  profile: IdeaProfile,
  report: MarketReport,
): Promise<Assessment> {
  // Market figures are picked by position, so each one carries its index.
  const view = { ...report, market_size: report.market_size.map((figure, index) => ({ index, ...figure })) };
  return structuredCall(client, {
    step: "decision",
    model: config.model,
    effort: config.effort.decision,
    system: SYSTEM,
    schema: AssessmentSchema,
    user: [
      `Idea profile (round ${profile.round}), confirmed by the founder:\n${asJson(profile)}`,
      `Market report:\n${asJson(view)}`,
    ].join("\n\n"),
  });
}

/** The program's half, with the round cap applied (README §9, question 5). */
export function decide(profile: IdeaProfile, report: MarketReport, assessment: Assessment, config: ResearchConfig): Verdict {
  return judge(profile, report, assessment, {
    round: profile.round,
    finalRound: profile.round >= config.maxRounds,
    config: config.rubric,
    // Absent in a configuration saved before prices were worked out per team.
    ...(config.evidence?.defaultTeamSizes ? { teamSizes: config.evidence.defaultTeamSizes } : {}),
  });
}

/** What turns a "not yet" into a "yes": the fixes for what fails, and the weak points when too few checks pass. */
function toGetToYes(verdict: Verdict): string[] {
  const tooFewPass = verdict.score.passed < verdict.score.needed;
  return verdict.flags.filter((f) => (f.kind === "fail" && f.fixable) || (tooFewPass && f.kind === "weak")).map((f) => f.advice);
}

/** The verdict in the shape blocks A and C read (README §5). */
export function toBuildDecision(verdict: Verdict): BuildDecision {
  const checks = {} as Record<Dimension, CheckResult>;
  const scores = {} as Record<Dimension, number>;
  for (const dimension of DIMENSIONS) {
    const { result, flags } = verdict.dimensions[dimension];
    checks[dimension] = result;
    const fixable = flags.every((f) => f.kind !== "fail" || f.fixable);
    scores[dimension] = result === "pass" ? 5 : result === "fail" ? (fixable ? 2 : 1) : 3;
  }

  return {
    decision: verdict.proceed ? "build" : "iterate",
    iterate_reason: verdict.proceed ? null : verdict.level === "cannot_tell" ? "missing_data" : "weak_idea",
    scores,
    justifications: DIMENSIONS.map((dimension) => {
      const { flags, note, sources } = verdict.dimensions[dimension];
      return { dimension, text: flags.length > 0 ? flags.map((f) => f.reason).join(" ") : note, sources };
    }),
    // Kept on "build" too: answering one settles a check that is still unknown.
    questions_for_founder: verdict.questions.map((q) => q.question),
    suggested_changes: verdict.level === "no" ? verdict.pivots : verdict.level === "not_yet" ? toGetToYes(verdict) : [],
    reasoning_summary: verdict.summary,
    level: verdict.level,
    checks,
    score: verdict.score,
    flags: verdict.flags,
    metrics: verdict.metrics,
    insufficient_evidence: verdict.unknown,
    round: verdict.round,
    final_recommendation: !verdict.proceed && verdict.final,
    ...(verdict.confidence ? { confidence: verdict.confidence } : {}),
    ...(verdict.evidence ? { evidence: verdict.evidence } : {}),
    ...(verdict.assumptions ? { assumptions_to_test: verdict.assumptions } : {}),
    gaps: verdict.gaps,
    ...(verdict.estimatedChecks.length > 0 ? { estimated_checks: verdict.estimatedChecks } : {}),
  };
}
