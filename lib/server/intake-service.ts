import type {
  ConfirmationDecision,
  FounderAnswer,
  GapAnalysis,
  IdeaProfile,
  IntakeRunResult,
  InterviewPlan,
  LLMProviderMode,
} from '../contracts/intake.ts';
import { refreshUnknowns, touchProfile } from '../contracts/profile.ts';
import { fetchWebsiteEvidence } from '../intake/fetch-site.ts';
import { analyzeGaps } from '../interview/gap-analysis.ts';
import { createInterviewPlan } from '../interview/question-plan.ts';
import { incorporateFounderAnswers } from '../interview/merge-answers.ts';
import { createPlayback } from '../interview/playback.ts';
import { applyConfirmationDecision } from '../interview/confirmation.ts';
import { extractProfileUsingProvider } from '../llm/extract-profile.ts';
import { createLLMProvider, defaultLLMProviderMode, type LMStudioProviderOptions, type MockResponder } from '../llm/provider.ts';

export interface RunWebsiteIntakeOptions {
  providerMode?: LLMProviderMode;
  lmStudio?: LMStudioProviderOptions;
  mockResponder?: MockResponder;
  maxPages?: number;
  maxBytesPerPage?: number;
  timeoutMs?: number;
  includeKeyPages?: boolean;
}

export async function runWebsiteIntake(url: string, options: RunWebsiteIntakeOptions = {}): Promise<IntakeRunResult> {
  const evidence = await fetchWebsiteEvidence(url, {
    maxPages: options.maxPages,
    maxBytesPerPage: options.maxBytesPerPage,
    timeoutMs: options.timeoutMs,
    includeKeyPages: options.includeKeyPages,
  });

  const providerMode = options.providerMode ?? defaultLLMProviderMode();
  const provider = createLLMProvider(providerMode, {
    lmStudio: options.lmStudio,
    mockResponder: options.mockResponder,
  });
  const extraction = await extractProfileUsingProvider(evidence, provider);
  const state = buildInterviewState(extraction.profile);

  return {
    schema_version: 'intake-run/v1',
    evidence,
    profile: state.profile,
    gaps: state.gaps,
    interview_plan: state.interviewPlan,
    playback: state.playback,
    llm: extraction.llm,
    warnings: extraction.warnings,
  };
}

export function buildInterviewState(inputProfile: IdeaProfile, options: { round?: number; maxQuestions?: number } = {}): {
  profile: IdeaProfile;
  gaps: GapAnalysis;
  interviewPlan: InterviewPlan;
  playback: string;
} {
  const profile = structuredClone(inputProfile) as IdeaProfile;
  const gaps = analyzeGaps(profile);
  const interviewPlan = createInterviewPlan(profile, gaps, {
    round: options.round,
    maxQuestions: options.maxQuestions,
  });
  const playback = createPlayback(profile);
  profile.confirmation.playback = playback;
  profile.status = gaps.ready_for_playback ? 'playback_ready' : 'interviewing';
  refreshUnknowns(profile);
  touchProfile(profile);
  return { profile, gaps, interviewPlan, playback };
}

export function submitFounderAnswers(inputProfile: IdeaProfile, answers: FounderAnswer[], options: { round?: number } = {}): {
  profile: IdeaProfile;
  gaps: GapAnalysis;
  interviewPlan: InterviewPlan;
  playback: string;
  warnings: string[];
} {
  const merged = incorporateFounderAnswers(inputProfile, answers);
  const state = buildInterviewState(merged.profile, options);
  return {
    ...state,
    warnings: merged.warnings,
  };
}

export function submitConfirmationDecision(inputProfile: IdeaProfile, decision: ConfirmationDecision): {
  profile: IdeaProfile;
  playback: string;
  warnings: string[];
} {
  const result = applyConfirmationDecision(inputProfile, decision);
  const playback = createPlayback(result.profile);
  result.profile.confirmation.playback = playback;
  return {
    profile: result.profile,
    playback,
    warnings: result.warnings,
  };
}
