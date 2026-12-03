import { randomUUID } from 'node:crypto';
import type {
  GapAnalysis,
  IdeaProfile,
  InterviewPlan,
  InterviewQuestion,
  IntakeRunResult,
  LLMProviderMode,
  ProfileFieldName,
  TargetCustomer,
  UnitCost,
} from '../contracts/intake.ts';
import { createEmptyProfile, isEffectivelyEmpty } from '../contracts/profile.ts';
import { createChatIntakeRunner, type ChatIntakeRunner } from './chat-intake.ts';
import { defaultLLMProviderMode } from '../llm/provider.ts';
import {
  buildInterviewState,
  runWebsiteIntake,
  submitConfirmationDecision,
  submitFounderAnswers,
  type RunWebsiteIntakeOptions,
} from './intake-service.ts';
import {
  generateResearchArtifacts,
  researchArtifactSummary,
  type ResearchArtifacts,
  type ResearchPlanner,
} from './research-planning.ts';
import {
  executeBlockBResearch,
  type ResearchExecutionKind,
  type ResearchExecutionResult,
  type ResearchExecutor,
} from './research-execution.ts';

export type CopilotStage = 'interview' | 'research' | 'proposal' | 'checkout';
export type CopilotStartMode = 'chat' | 'website';
export type CopilotProfileKey = 'product' | 'customer' | 'business_model' | 'costs' | 'market' | 'goals' | 'stage' | 'acquisition';
export type CopilotMessageRole = 'copilot' | 'founder' | 'system';

export interface CopilotProfileField {
  key: CopilotProfileKey;
  label: string;
  value: string | null;
}

export interface CopilotPlayback {
  round: number;
  summary: string;
  fields: CopilotProfileField[];
}

export type CopilotStepState = 'done' | 'active' | 'pending' | 'blocked';

export interface CopilotProgressStep {
  label: string;
  state: CopilotStepState;
  note?: string;
}

export interface CopilotProgress {
  title: string;
  steps: CopilotProgressStep[];
}

export interface CopilotExtraction {
  source: string;
  found: { label: string; value: string }[];
  missing: string[];
}

export interface CopilotMessage {
  id: string;
  role: CopilotMessageRole;
  text: string;
  playback?: CopilotPlayback;
  extraction?: CopilotExtraction;
  progress?: CopilotProgress;
}

export interface CopilotResearchExecutionSummary {
  status: 'running' | 'completed' | 'failed';
  mode?: ResearchExecutionKind;
  verdict?: string;
  decision?: string;
  coverageMet?: boolean | null;
  competitors?: number;
  competitorsWithPricing?: number | null;
  marketSizeFigures?: number;
  sample?: boolean;
  confidence?: string | null;
  evidenceStages?: string[];
  evidenceStopReason?: string | null;
  openEvidenceClasses?: string[];
  gapCount?: number;
  openQuestionCount?: number;
  error?: string;
}

export interface CopilotResearchSummary {
  status: 'ready' | 'failed';
  planId?: string;
  queryCount?: number;
  objectiveCount?: number;
  topSearches?: { id: string; family: string; query: string }[];
  error?: string;
  execution?: CopilotResearchExecutionSummary;
}

export interface CopilotInterviewSnapshot {
  sessionId: string;
  stage: CopilotStage;
  round: number;
  messages: CopilotMessage[];
  profile: CopilotProfileField[];
  asking: CopilotProfileKey | null;
  awaitingConfirmation: boolean;
  confirmed: boolean;
  research?: CopilotResearchSummary;
}

export interface CopilotResearchHandoff {
  schema_version: 'copilot-research-handoff/v1';
  exported_at: string;
  profile: IdeaProfile;
  research_input: ResearchArtifacts;
}

type IntakeRunner = (url: string, options?: RunWebsiteIntakeOptions) => Promise<IntakeRunResult>;

interface ResearchExecutionRecord {
  status: 'running' | 'completed' | 'failed';
  mode: ResearchExecutionKind | 'auto';
  started_at: string;
  completed_at?: string;
  result?: ResearchExecutionResult;
  error?: string;
  announced: boolean;
}

interface SessionRecord {
  id: string;
  mode: CopilotStartMode;
  stage: CopilotStage;
  round: number;
  profile: IdeaProfile;
  gaps: GapAnalysis;
  plan: InterviewPlan;
  playback: string;
  messages: CopilotMessage[];
  askedFields: Set<ProfileFieldName>;
  pendingQuestion: InterviewQuestion | null;
  awaitingConfirmation: boolean;
  confirmed: boolean;
  correctionPending: boolean;
  intakeCompleted: boolean;
  researchArtifacts: ResearchArtifacts | null;
  researchError: string | null;
  researchExecution: ResearchExecutionRecord | null;
}

interface CopilotSessionServiceOptions {
  providerMode?: LLMProviderMode;
  intakeRunner?: IntakeRunner;
  chatIntakeRunner?: ChatIntakeRunner;
  researchPlanner?: ResearchPlanner;
  researchExecutor?: ResearchExecutor;
}

export class CopilotSessionService {
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly providerMode: LLMProviderMode;
  private readonly intakeRunner: IntakeRunner;
  private readonly chatIntakeRunner: ChatIntakeRunner;
  private readonly researchPlanner: ResearchPlanner;
  private readonly researchExecutor: ResearchExecutor;

  constructor(options: CopilotSessionServiceOptions = {}) {
    this.providerMode = options.providerMode ?? parseProviderMode(process.env.TOMBOLA_LLM_PROVIDER) ?? defaultLLMProviderMode();
    this.intakeRunner = options.intakeRunner ?? runWebsiteIntake;
    this.chatIntakeRunner = options.chatIntakeRunner ?? createChatIntakeRunner({ providerMode: this.providerMode });
    this.researchPlanner = options.researchPlanner ?? generateResearchArtifacts;
    this.researchExecutor = options.researchExecutor ?? ((profile, researchInput) => executeBlockBResearch(profile, { researchInput }));
  }

  start(mode: CopilotStartMode): CopilotInterviewSnapshot {
    const profile = createEmptyProfile();
    const initial = buildInterviewState(profile, { round: 1 });
    const session: SessionRecord = {
      id: `copilot_${randomUUID()}`,
      mode,
      stage: 'interview',
      round: 1,
      profile: initial.profile,
      gaps: initial.gaps,
      plan: initial.interviewPlan,
      playback: initial.playback,
      messages: [],
      askedFields: new Set(),
      pendingQuestion: null,
      awaitingConfirmation: false,
      confirmed: false,
      correctionPending: false,
      intakeCompleted: mode === 'chat',
      researchArtifacts: null,
      researchError: null,
      researchExecution: null,
    };
    this.sessions.set(session.id, session);

    if (mode === 'chat') {
      const first = session.plan.questions[0] ?? null;
      session.pendingQuestion = first;
      if (first) session.askedFields.add(first.field);
    }
    return this.snapshot(session);
  }

  async send(sessionId: string, textInput: string): Promise<CopilotInterviewSnapshot> {
    const session = this.requireSession(sessionId);
    const text = textInput.trim();
    if (!text) throw sessionError(400, 'message text must not be empty');
    appendMessage(session, 'founder', text);

    if (session.confirmed) {
      this.announceResearchExecution(session);
      const execution = session.researchExecution;
      if (execution?.status === 'running') {
        appendMessage(session, 'system', 'Market research is still running in the background. I will update this thread when the report and build decision are ready.');
      } else if (execution?.status === 'completed') {
        appendMessage(session, 'system', 'Market research is complete. Export the research result or use the decision summary above for the next product iteration.');
      } else if (execution?.status === 'failed') {
        appendMessage(session, 'system', 'Market research execution failed, but the confirmed profile and research input bundle are still available.');
      } else {
        appendMessage(session, 'system', 'This profile is confirmed. Research execution has not started because the research plan is unavailable.');
      }
      return this.snapshot(session);
    }

    if (session.correctionPending || session.awaitingConfirmation) {
      this.applyCorrectionMessage(session, text);
      return this.snapshot(session);
    }

    if (session.mode === 'website' && !session.intakeCompleted) {
      await this.runWebsiteIntakeMessage(session, text);
      return this.snapshot(session);
    }

    const founderMessageCount = session.messages.filter((message) => message.role === 'founder').length;
    if (session.mode === 'chat' && founderMessageCount === 1 && isRichBrief(text)) {
      const extracted = await this.runChatIntakeMessage(session, text);
      if (extracted) return this.snapshot(session);
    }

    if (!session.pendingQuestion) {
      appendMessage(session, 'copilot', 'I do not have a structured question open yet, so I will treat that as context and reassess the profile.');
      this.advanceInterview(session);
      return this.snapshot(session);
    }

    const question = session.pendingQuestion;
    const merged = submitFounderAnswers(session.profile, [{
      question_id: question.id,
      field: question.field,
      answer: text,
    }], { round: session.round });
    const targetFields = question.fields ?? [question.field];
    if (targetFields.length > 1) {
      const enriched = await this.enrichGroupedAnswer(merged.profile, text, targetFields);
      if (enriched) {
        const rebuilt = buildInterviewState(enriched, { round: session.round });
        merged.profile = rebuilt.profile;
        merged.gaps = rebuilt.gaps;
        merged.interviewPlan = rebuilt.interviewPlan;
        merged.playback = rebuilt.playback;
      }
    }
    session.profile = merged.profile;
    session.gaps = merged.gaps;
    session.plan = merged.interviewPlan;
    session.playback = merged.playback;
    if (merged.warnings.length > 0) {
      appendMessage(session, 'system', merged.warnings[0]);
    }
    this.advanceInterview(session);
    return this.snapshot(session);
  }

  async confirm(sessionId: string): Promise<CopilotInterviewSnapshot> {
    const session = this.requireSession(sessionId);
    appendMessage(session, 'founder', 'Confirmed.');
    const result = submitConfirmationDecision(session.profile, { type: 'confirm' });
    session.profile = result.profile;
    session.confirmed = true;
    session.awaitingConfirmation = false;
    session.correctionPending = false;
    session.pendingQuestion = null;
    session.stage = 'research';
    session.researchArtifacts = null;
    session.researchError = null;
    session.researchExecution = null;

    await this.prepareResearchPlan(session);
    if (session.researchArtifacts) {
      this.startResearchExecution(session);
      const summary = researchArtifactSummary(session.researchArtifacts);
      appendMessage(
        session,
        'copilot',
        `Profile confirmed. I generated a grounded research plan with ${summary.queryCount} searches across ${summary.objectiveCount} research objectives and started market research in the background.`,
        {
          progress: {
            title: 'Market research running',
            steps: [
              { label: 'Profile confirmed', state: 'done' },
              { label: `Research plan generated (${summary.queryCount} searches)`, state: 'done' },
              { label: 'Research competitors, their prices and the market size', state: 'active', note: 'running in the background' },
              { label: 'Propose pricing for your review', state: 'pending' },
              { label: 'Set up checkout', state: 'pending' },
            ],
          },
        },
      );
      appendMessage(session, 'system', `Research plan ${summary.planId} is ready. First search: ${summary.topSearches[0]?.query ?? 'none'}.`);
    } else {
      const error = session.researchError ?? 'unknown research planning error';
      appendMessage(
        session,
        'copilot',
        `Profile confirmed, but I could not generate a grounded research plan yet: ${error}`,
        {
          progress: {
            title: 'Research handoff incomplete',
            steps: [
              { label: 'Profile confirmed', state: 'done' },
              { label: 'Research plan generation', state: 'blocked', note: error },
              { label: 'Research competitors, their prices and the market size', state: 'pending' },
              { label: 'Propose pricing for your review', state: 'pending' },
            ],
          },
        },
      );
    }
    return this.snapshot(session);
  }

  exportProfile(sessionId: string): IdeaProfile {
    const session = this.requireSession(sessionId);
    if (!session.confirmed) {
      throw sessionError(409, 'profile must be explicitly confirmed before it can be exported for research');
    }
    return structuredClone(session.profile);
  }

  exportLatestProfile(): IdeaProfile {
    let latest: SessionRecord | null = null;
    for (const session of this.sessions.values()) {
      if (!session.confirmed) continue;
      if (!latest || String(session.profile.confirmation.confirmed_at) > String(latest.profile.confirmation.confirmed_at)) {
        latest = session;
      }
    }
    if (!latest) throw sessionError(404, 'no confirmed profile is available for research export');
    return structuredClone(latest.profile);
  }

  exportResearchInput(sessionId: string): CopilotResearchHandoff {
    const session = this.requireSession(sessionId);
    if (!session.confirmed) {
      throw sessionError(409, 'profile must be explicitly confirmed before research input can be exported');
    }
    if (session.researchError) {
      throw sessionError(409, `research input was not generated: ${session.researchError}`);
    }
    if (!session.researchArtifacts) {
      throw sessionError(404, 'research input has not been generated for this session');
    }
    return {
      schema_version: 'copilot-research-handoff/v1',
      exported_at: new Date().toISOString(),
      profile: structuredClone(session.profile),
      research_input: structuredClone(session.researchArtifacts),
    };
  }

  exportResearchResult(sessionId: string): ResearchExecutionResult {
    const session = this.requireSession(sessionId);
    const execution = session.researchExecution;
    if (!execution || execution.status !== 'completed' || !execution.result) {
      throw sessionError(execution?.status === 'failed' ? 409 : 404, execution?.error ?? 'research execution has not completed');
    }
    return structuredClone(execution.result);
  }

  refresh(sessionId: string): CopilotInterviewSnapshot {
    const session = this.requireSession(sessionId);
    this.announceResearchExecution(session);
    return this.snapshot(session);
  }

  requestCorrection(sessionId: string): CopilotInterviewSnapshot {
    const session = this.requireSession(sessionId);
    session.correctionPending = true;
    session.awaitingConfirmation = false;
    appendMessage(
      session,
      'copilot',
      'What should I change? Reply in the form “field: correction”, for example “problem: teams cannot see inference costs per customer” or “stage: prototype”.',
    );
    return this.snapshot(session);
  }

  private startResearchExecution(session: SessionRecord): void {
    const record: ResearchExecutionRecord = {
      status: 'running',
      mode: 'auto',
      started_at: new Date().toISOString(),
      announced: false,
    };
    session.researchExecution = record;

    void this.researchExecutor(structuredClone(session.profile), structuredClone(session.researchArtifacts?.bundle))
      .then((result) => {
        if (session.researchExecution !== record) return;
        record.status = 'completed';
        record.mode = result.mode;
        record.completed_at = result.completed_at;
        record.result = result;
      })
      .catch((error) => {
        if (session.researchExecution !== record) return;
        record.status = 'failed';
        record.completed_at = new Date().toISOString();
        record.error = error instanceof Error ? error.message : String(error);
      });
  }

  private announceResearchExecution(session: SessionRecord): void {
    const execution = session.researchExecution;
    if (!execution || execution.announced || execution.status === 'running') return;

    if (execution.status === 'failed') {
      const error = execution.error ?? 'unknown research execution error';
      appendMessage(
        session,
        'copilot',
        `Market research could not complete: ${error}. The grounded research plan is still available, so this is an execution failure rather than a lost profile.`,
        {
          progress: {
            title: 'Market research failed',
            steps: [
              { label: 'Profile confirmed', state: 'done' },
              { label: 'Research plan generated', state: 'done' },
              { label: 'Research execution', state: 'blocked', note: error },
              { label: 'Propose pricing for your review', state: 'pending' },
            ],
          },
        },
      );
      execution.announced = true;
      return;
    }

    const summary = execution.result?.summary;
    if (!summary) return;
    const score = summary.scorePassed !== null && summary.scoreTotal !== null
      ? `${summary.scorePassed}/${summary.scoreTotal} checks passed`
      : 'check score unavailable';
    const openEvidence = summary.openEvidenceClasses.length > 0
      ? ` Open evidence: ${summary.openEvidenceClasses.map((name) => name.replaceAll('_', ' ')).join(', ')}.`
      : '';
    const depth = summary.evidenceStages.length > 0
      ? `${summary.evidenceStages.join(' + ')} stage${summary.evidenceStages.length === 1 ? '' : 's'}${summary.evidenceStopReason ? `, stopped on ${summary.evidenceStopReason}` : ''}`
      : null;
    const coverage = summary.coverageMet === true
      ? `coverage met; ${summary.competitors} competitors, ${summary.competitorsWithPricing ?? 'unknown'} with pricing, ${summary.marketSizeFigures} market-size figure${summary.marketSizeFigures === 1 ? '' : 's'}`
      : depth
        ? `configured ${depth}.${openEvidence}`
        : `coverage incomplete.${openEvidence}`;
    const confidence = summary.confidence ? ` Confidence: ${summary.confidence}.` : '';
    const text = summary.sample
      ? `Sample research output loaded with verdict “${summary.verdict}” (${score}). ${coverage}.${confidence} This is the bundled ShiftSwap example, not live research on your startup, because this server is running in demo research mode.`
      : `Market research completed with verdict “${summary.verdict}” (${score}). ${coverage}.${confidence}`;

    appendMessage(session, 'copilot', text, {
      progress: {
        title: summary.sample ? 'Sample market research loaded' : 'Market research complete',
        steps: [
          { label: 'Profile confirmed', state: 'done' },
          { label: 'Research plan generated', state: 'done' },
          { label: summary.sample ? 'Sample report and decision loaded' : 'Market report and build decision completed', state: 'done' },
          { label: 'Propose pricing for your review', state: 'pending' },
          { label: 'Set up checkout', state: 'pending' },
        ],
      },
    });
    if (summary.questions.length > 0) {
      appendMessage(session, 'system', `The decision layer documented a next question for a future iteration: ${summary.questions[0]}`);
    }
    execution.announced = true;
  }

  private async prepareResearchPlan(session: SessionRecord): Promise<void> {
    try {
      session.researchArtifacts = await this.researchPlanner(structuredClone(session.profile));
      session.researchError = null;
    } catch (error) {
      session.researchArtifacts = null;
      session.researchError = error instanceof Error ? error.message : String(error);
    }
  }

  private async runWebsiteIntakeMessage(session: SessionRecord, input: string): Promise<void> {
    const url = normalizeUrl(input);
    if (!url) {
      appendMessage(session, 'copilot', 'That does not look like a public website URL. Paste a URL such as https://example.com, or correct the link.');
      return;
    }

    try {
      const result = await this.intakeRunner(url, {
        providerMode: this.providerMode,
        maxPages: 3,
      });
      session.intakeCompleted = true;
      session.profile = result.profile;
      session.gaps = result.gaps;
      session.plan = result.interview_plan;
      session.playback = result.playback;

      const evidenceCount = result.evidence.stats.evidence_items;
      const pageCount = result.evidence.stats.pages_fetched;
      const llmStatus = result.llm.status === 'used'
        ? `LLM extraction used (${result.llm.model ?? result.llm.mode})`
        : `deterministic fallback used (${result.llm.status})`;
      const host = new URL(result.evidence.root_url).hostname.replace(/^www\./, '');
      appendMessage(session, 'copilot', '', {
        progress: {
          title: `Read ${host}`,
          steps: [
            { label: `Fetched ${host}`, state: 'done' },
            { label: `Read ${pageCount} public page${pageCount === 1 ? '' : 's'}`, state: 'done' },
            { label: `Built ${evidenceCount} evidence items`, state: 'done' },
            { label: llmStatus, state: 'done' },
          ],
        },
      });
      appendMessage(
        session,
        'copilot',
        `Here's what I could take from ${host}. I will only ask about what is missing or uncertain.`,
        { extraction: extractionCard(session.profile, host) },
      );
      const importantWarnings = result.warnings.filter((warning) => !warning.startsWith('LLM warning:')).slice(0, 2);
      for (const warning of importantWarnings) {
        appendMessage(session, 'system', warning);
      }
      this.advanceInterview(session);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      appendMessage(session, 'copilot', `I could not safely ingest that website: ${message}. Check that it is a public http(s) page, or paste another URL.`);
    }
  }

  private async enrichGroupedAnswer(profile: IdeaProfile, text: string, targetFields: ProfileFieldName[]): Promise<IdeaProfile | null> {
    if (text.trim().length < 24) return null;
    try {
      const result = await this.chatIntakeRunner(text);
      useFounderAnswerProvenance(result.profile);
      return mergeMissingTargetFields(profile, result.profile, targetFields);
    } catch {
      return null;
    }
  }

  private async runChatIntakeMessage(session: SessionRecord, text: string): Promise<boolean> {
    try {
      const result = await this.chatIntakeRunner(text);
      useFounderAnswerProvenance(result.profile);
      if (countSatisfiedRequiredFields(result.profile) < 4) return false;

      const rebuilt = buildInterviewState(result.profile, { round: session.round });
      session.profile = rebuilt.profile;
      session.gaps = rebuilt.gaps;
      session.plan = rebuilt.interviewPlan;
      session.playback = rebuilt.playback;
      appendMessage(
        session,
        'copilot',
        'I extracted several parts of your profile from that brief, so I will not ask you to repeat them. I will only ask about what is still missing or uncertain.',
        { extraction: extractionCard(session.profile, 'your brief') },
      );
      for (const warning of result.warnings.filter((warning) => !warning.startsWith('LLM warning:')).slice(0, 2)) {
        appendMessage(session, 'system', warning);
      }
      this.advanceInterview(session);
      return true;
    } catch {
      return false;
    }
  }

  private applyCorrectionMessage(session: SessionRecord, text: string): void {
    const parsed = parseCorrection(text);
    if (!parsed) {
      session.correctionPending = true;
      appendMessage(session, 'copilot', 'I could not tell which profile field to correct. Reply as “field: correction” — for example “customer: SMB finance teams in Europe” or “competitors: Stripe, Paddle”.');
      return;
    }

    const result = submitConfirmationDecision(session.profile, {
      type: 'correct',
      field: parsed.field,
      correction: parsed.correction,
    });
    session.profile = result.profile;
    session.round += 1;
    const rebuilt = buildInterviewState(session.profile, { round: session.round });
    session.profile = rebuilt.profile;
    session.gaps = rebuilt.gaps;
    session.plan = rebuilt.interviewPlan;
    session.playback = rebuilt.playback;
    session.correctionPending = false;
    session.awaitingConfirmation = false;
    session.pendingQuestion = null;
    if (result.warnings.length > 0) {
      appendMessage(session, 'system', result.warnings[0]);
    }
    appendMessage(session, 'copilot', `Updated ${fieldLabel(parsed.field)} as a founder correction.`);
    this.advanceInterview(session);
  }

  private advanceInterview(session: SessionRecord): void {
    const next = session.plan.questions.find((question) => !session.askedFields.has(question.field)) ?? null;
    session.pendingQuestion = next;
    session.awaitingConfirmation = false;

    if (next) {
      for (const field of next.fields ?? [next.field]) session.askedFields.add(field);
      appendMessage(session, 'copilot', next.question);
      return;
    }

    const playback: CopilotPlayback = {
      round: session.round,
      summary: playbackSummary(session),
      fields: mapProfileFields(session.profile),
    };
    appendMessage(session, 'copilot', session.playback, { playback });
    session.awaitingConfirmation = true;
  }

  private snapshot(session: SessionRecord): CopilotInterviewSnapshot {
    return {
      sessionId: session.id,
      stage: session.stage,
      round: session.round,
      messages: structuredClone(session.messages),
      profile: mapProfileFields(session.profile),
      asking: session.pendingQuestion ? bucketForField(session.pendingQuestion.field) : null,
      awaitingConfirmation: session.awaitingConfirmation,
      confirmed: session.confirmed,
      ...((session.researchArtifacts || session.researchError) ? { research: researchSummary(session) } : {}),
    };
  }

  private requireSession(sessionId: string): SessionRecord {
    const session = this.sessions.get(sessionId);
    if (!session) throw sessionError(404, 'copilot session was not found or expired; start a new interview');
    return session;
  }
}

const GLOBAL_KEY = Symbol.for('tombola.copilot-session-service');

export function getCopilotSessionService(): CopilotSessionService {
  const scope = globalThis as typeof globalThis & { [GLOBAL_KEY]?: CopilotSessionService };
  scope[GLOBAL_KEY] ??= new CopilotSessionService();
  return scope[GLOBAL_KEY];
}

function researchSummary(session: SessionRecord): CopilotResearchSummary {
  const execution = executionSummary(session.researchExecution);
  if (!session.researchArtifacts) {
    return {
      status: 'failed',
      error: session.researchError ?? 'research planning failed',
      ...(execution ? { execution } : {}),
    };
  }
  return {
    status: 'ready',
    ...researchArtifactSummary(session.researchArtifacts),
    ...(execution ? { execution } : {}),
  };
}

function executionSummary(execution: ResearchExecutionRecord | null): CopilotResearchExecutionSummary | null {
  if (!execution) return null;
  if (execution.status === 'running') {
    return { status: 'running' };
  }
  if (execution.status === 'failed') {
    return { status: 'failed', error: execution.error ?? 'research execution failed' };
  }
  const summary = execution.result?.summary;
  return {
    status: 'completed',
    mode: execution.result?.mode,
    verdict: summary?.verdict,
    decision: summary?.decision,
    coverageMet: summary?.coverageMet ?? null,
    competitors: summary?.competitors,
    competitorsWithPricing: summary?.competitorsWithPricing ?? null,
    marketSizeFigures: summary?.marketSizeFigures,
    sample: summary?.sample,
    confidence: summary?.confidence ?? null,
    evidenceStages: summary?.evidenceStages ?? [],
    evidenceStopReason: summary?.evidenceStopReason ?? null,
    openEvidenceClasses: summary?.openEvidenceClasses ?? [],
    gapCount: summary?.gapCount ?? 0,
    openQuestionCount: summary?.openQuestionCount ?? 0,
  };
}

function appendMessage(session: SessionRecord, role: CopilotMessageRole, text: string, extra: Partial<CopilotMessage> = {}): void {
  session.messages.push({
    id: `msg_${randomUUID()}`,
    role,
    text,
    ...extra,
  });
}

function normalizeUrl(input: string): string | null {
  const trimmed = input.trim();
  if (!/^[^\s]+\.[^\s]{2,}/.test(trimmed) && !/^https?:\/\//i.test(trimmed)) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    return url.toString();
  } catch {
    return null;
  }
}

function parseProviderMode(value: string | undefined): LLMProviderMode | null {
  return value === 'mock' || value === 'lmstudio' || value === 'anthropic' || value === 'disabled' ? value : null;
}

function isRichBrief(text: string): boolean {
  if (text.length < 240) return false;
  const sentenceEnds = (text.match(/[.!?](?:\s|$)/g) ?? []).length;
  const lines = text.split('\n').filter((line) => line.trim().length > 0).length;
  return sentenceEnds >= 3 || lines >= 3;
}

function countSatisfiedRequiredFields(profile: IdeaProfile): number {
  const required: ProfileFieldName[] = [
    'problem',
    'solution',
    'target_customer',
    'current_alternative',
    'business_model',
    'stage',
    'unit_costs',
    'market_size_expectation',
    'competitor_hypotheses',
    'revenue_goal',
  ];
  return required.filter((field) => profile.fields[field].status !== 'unknown').length;
}

function mergeMissingTargetFields(base: IdeaProfile, extracted: IdeaProfile, targetFields: ProfileFieldName[]): IdeaProfile | null {
  const next = structuredClone(base);
  let changed = false;
  for (const fieldName of targetFields) {
    const current = next.fields[fieldName];
    const incoming = extracted.fields[fieldName];
    if (!incoming || incoming.status === 'unknown' || isEffectivelyEmpty(incoming.value)) continue;
    if (current.status === 'known' && !isEffectivelyEmpty(current.value)) continue;
    (next.fields as unknown as Record<ProfileFieldName, unknown>)[fieldName] = structuredClone(incoming);
    changed = true;
  }
  return changed ? next : null;
}

function useFounderAnswerProvenance(profile: IdeaProfile): void {
  for (const field of Object.values(profile.fields) as Array<{ provenance: { source: string }[] }>) {
    for (const provenance of field.provenance) {
      if (provenance.source === 'website_evidence') provenance.source = 'founder_answer';
    }
  }
}

function extractionCard(profile: IdeaProfile, host: string): CopilotExtraction {
  const candidates: [string, ProfileFieldName][] = [
    ['Name', 'name'],
    ['One-liner', 'one_liner'],
    ['Problem', 'problem'],
    ['Solution', 'solution'],
    ['Customer', 'target_customer'],
    ['Business model', 'business_model'],
    ['Pricing', 'pricing_signal'],
    ['Competitors', 'competitor_hypotheses'],
    ['Acquisition', 'acquisition_strategy'],
    ['Funding', 'funding_status'],
  ];
  const found = candidates
    .map(([label, field]) => {
      const box = profile.fields[field];
      if (box.status === 'unknown') return null;
      const value = formatProfileValue(field, box.value);
      return value ? { label, value: truncate(value, 180) } : null;
    })
    .filter((item): item is { label: string; value: string } => item !== null)
    .slice(0, 7);
  const missing = mapProfileFields(profile)
    .filter((field) => field.value === null)
    .map((field) => field.label);
  return { source: host, found, missing };
}

function playbackSummary(session: SessionRecord): string {
  const uncertain = session.profile.unknowns.length;
  return uncertain > 0
    ? `Confirm what is right or correct what is off. ${uncertain} structured fields are still missing or uncertain; they will remain explicit rather than invented.`
    : 'Confirm this profile before it is used for market research, pricing, or checkout generation.';
}

interface BucketDefinition {
  key: CopilotProfileKey;
  label: string;
  fields: ProfileFieldName[];
}

const BUCKETS: BucketDefinition[] = [
  { key: 'product', label: 'Product', fields: ['problem', 'solution', 'differentiation'] },
  { key: 'customer', label: 'Customer', fields: ['target_customer', 'current_alternative'] },
  { key: 'business_model', label: 'Business model', fields: ['business_model', 'pricing_signal'] },
  { key: 'costs', label: 'Costs', fields: ['unit_costs'] },
  { key: 'market', label: 'Market', fields: ['market_size_expectation', 'competitor_hypotheses'] },
  { key: 'acquisition', label: 'Acquisition', fields: ['acquisition_strategy'] },
  { key: 'goals', label: 'Goals', fields: ['revenue_goal', 'funding_status'] },
  { key: 'stage', label: 'Stage', fields: ['stage', 'traction_signal'] },
];

const FIELD_DISPLAY: Partial<Record<ProfileFieldName, string>> = {
  problem: 'Problem',
  solution: 'Solution',
  differentiation: 'Differentiation',
  target_customer: 'Customer',
  current_alternative: 'Alternative',
  business_model: 'Model',
  pricing_signal: 'Pricing',
  unit_costs: 'Costs',
  market_size_expectation: 'Market',
  competitor_hypotheses: 'Competitors',
  revenue_goal: 'Goal',
  funding_status: 'Funding',
  stage: 'Stage',
  traction_signal: 'Traction',
  acquisition_strategy: 'Acquisition',
};

function mapProfileFields(profile: IdeaProfile): CopilotProfileField[] {
  return BUCKETS.map((bucket) => {
    const parts: string[] = [];
    let uncertain = false;
    for (const fieldName of bucket.fields) {
      const field = profile.fields[fieldName];
      if (field.status === 'unknown') continue;
      const formatted = formatProfileValue(fieldName, field.value);
      if (!formatted) continue;
      uncertain ||= field.status === 'uncertain';
      const label = FIELD_DISPLAY[fieldName] ?? fieldName;
      parts.push(`${label}: ${formatted}`);
    }
    const joined = parts.join(' · ');
    return {
      key: bucket.key,
      label: bucket.label,
      value: joined ? truncate(`${joined}${uncertain ? ' (uncertain)' : ''}`, 650) : null,
    };
  });
}

function formatProfileValue(fieldName: ProfileFieldName, value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value.trim() || null;
  if (fieldName === 'target_customer' && typeof value === 'object') {
    const customer = value as TargetCustomer;
    return [
      customer.segment,
      customer.geography.length > 0 ? customer.geography.join(', ') : null,
      customer.description,
    ].filter(Boolean).join(' — ') || null;
  }
  if (fieldName === 'unit_costs' && Array.isArray(value)) {
    return (value as UnitCost[]).map((cost) => {
      if (cost.cost_per_unit === null) return cost.driver;
      const currency = cost.currency === 'USD' ? '$' : cost.currency === 'EUR' ? '€' : '';
      return `${cost.driver} ${currency}${cost.cost_per_unit}${cost.unit ? ` per ${cost.unit}` : ''}`;
    }).join('; ') || null;
  }
  if (Array.isArray(value)) return value.map(String).filter(Boolean).join(', ') || null;
  if (fieldName === 'stage') return String(value).replaceAll('_', ' ');
  return String(value);
}

function bucketForField(field: ProfileFieldName): CopilotProfileKey {
  return BUCKETS.find((bucket) => bucket.fields.includes(field))?.key ?? 'product';
}

function fieldLabel(field: ProfileFieldName): string {
  return FIELD_DISPLAY[field] ?? field.replaceAll('_', ' ');
}

function truncate(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

const CORRECTION_ALIASES: [string, ProfileFieldName][] = [
  ['target customer', 'target_customer'],
  ['customer', 'target_customer'],
  ['audience', 'target_customer'],
  ['current alternative', 'current_alternative'],
  ['alternative', 'current_alternative'],
  ['business model', 'business_model'],
  ['pricing', 'pricing_signal'],
  ['price', 'pricing_signal'],
  ['unit costs', 'unit_costs'],
  ['costs', 'unit_costs'],
  ['cost', 'unit_costs'],
  ['market size', 'market_size_expectation'],
  ['market', 'market_size_expectation'],
  ['competitors', 'competitor_hypotheses'],
  ['competitor', 'competitor_hypotheses'],
  ['revenue goal', 'revenue_goal'],
  ['goals', 'revenue_goal'],
  ['acquisition', 'acquisition_strategy'],
  ['distribution', 'acquisition_strategy'],
  ['first customers', 'acquisition_strategy'],
  ['goal', 'revenue_goal'],
  ['funding', 'funding_status'],
  ['traction', 'traction_signal'],
  ['stage', 'stage'],
  ['differentiation', 'differentiation'],
  ['one liner', 'one_liner'],
  ['name', 'name'],
  ['problem', 'problem'],
  ['solution', 'solution'],
  ['product', 'solution'],
];

function parseCorrection(input: string): { field: ProfileFieldName; correction: string } | null {
  let text = input.trim().replace(/^correction\s*[:\-]\s*/i, '').trim();
  const colon = text.match(/^([A-Za-z][A-Za-z /_-]{1,42})\s*:\s*([\s\S]+)$/);
  if (colon) {
    const field = aliasToField(colon[1]);
    if (field && colon[2].trim()) return { field, correction: colon[2].trim() };
  }

  const verb = text.match(/^(?:the\s+)?([A-Za-z][A-Za-z /_-]{1,42})\s+(?:is|are|should be|should become)\s+([\s\S]+)$/i);
  if (verb) {
    const field = aliasToField(verb[1]);
    if (field && verb[2].trim()) return { field, correction: verb[2].trim() };
  }

  const lower = text.toLowerCase();
  for (const [alias, field] of CORRECTION_ALIASES) {
    if (lower.includes(alias)) return { field, correction: text };
  }
  return null;
}

function aliasToField(aliasInput: string): ProfileFieldName | null {
  const alias = aliasInput.trim().toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ');
  for (const [candidate, field] of CORRECTION_ALIASES) {
    if (alias === candidate) return field;
  }
  return null;
}

function sessionError(status: number, message: string): Error & { status: number } {
  const error = new Error(message) as Error & { status: number };
  error.status = status;
  return error;
}
