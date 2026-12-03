import test from 'node:test';
import assert from 'node:assert/strict';
import type { IntakeRunResult } from '../lib/contracts/intake.ts';
import { createEmptyProfile, nowIso } from '../lib/contracts/profile.ts';
import { buildInterviewState } from '../lib/server/intake-service.ts';
import { incorporateFounderAnswers } from '../lib/interview/merge-answers.ts';
import { chatEvidenceBundle } from '../lib/server/chat-intake.ts';
import { CopilotSessionService, type CopilotInterviewSnapshot } from '../lib/server/copilot-session.ts';
import type { ResearchExecutionResult, ResearchExecutor } from '../lib/server/research-execution.ts';

function mockIntakeResult(url: string): IntakeRunResult {
  const state = buildInterviewState(createEmptyProfile(url));
  const timestamp = nowIso();
  return {
    schema_version: 'intake-run/v1',
    evidence: {
      schema_version: 'evidence-bundle/v1',
      id: 'evidence_test',
      root_url: url,
      fetched_at: timestamp,
      pages: [],
      items: [],
      warnings: [],
      stats: {
        pages_attempted: 1,
        pages_fetched: 1,
        bytes_read: 0,
        links_seen: 0,
        evidence_items: 0,
      },
    },
    profile: state.profile,
    gaps: state.gaps,
    interview_plan: state.interviewPlan,
    playback: state.playback,
    llm: { mode: 'mock', status: 'used', model: 'test', warnings: [] },
    warnings: [],
  };
}

function serviceWithMockIntake(researchExecutor?: ResearchExecutor): CopilotSessionService {
  return new CopilotSessionService({
    providerMode: 'mock',
    intakeRunner: async (url) => mockIntakeResult(url),
    ...(researchExecutor ? { researchExecutor } : {}),
  });
}

function fakeResearchExecution(): ResearchExecutionResult {
  return {
    schema_version: 'copilot-research-result/v1',
    mode: 'live',
    started_at: new Date().toISOString(),
    completed_at: new Date().toISOString(),
    summary: {
      verdict: 'not_yet',
      decision: 'iterate',
      scorePassed: 3,
      scoreTotal: 6,
      coverageMet: true,
      competitors: 6,
      competitorsWithPricing: 5,
      marketSizeFigures: 1,
      questions: ['What monthly price do you have in mind?'],
      suggestedChanges: ['Reposition around a cheaper narrow segment'],
      reasoningSummary: 'The market exists, but the current positioning is crowded.',
      confidence: 'medium',
      evidenceStages: ['scout'],
      evidenceStopReason: 'depth',
      openEvidenceClasses: ['willingness_to_pay'],
      gapCount: 2,
      openQuestionCount: 1,
      sample: false,
    },
    result: { decision: { level: 'not_yet' }, report: { competitors: [] } },
  };
}

async function confirmInterview(service: CopilotSessionService): Promise<CopilotInterviewSnapshot> {
  let state: CopilotInterviewSnapshot = service.start('website');
  state = await service.send(state.sessionId, 'https://example.com');
  for (let i = 0; i < 12 && !state.awaitingConfirmation; i += 1) {
    state = await service.send(state.sessionId, answerForBucket(state.asking));
  }
  return service.confirm(state.sessionId);
}

test('website session ingests a URL and opens the first real interview question', async () => {
  const service = serviceWithMockIntake();
  const started = service.start('website');
  assert.equal(started.messages.length, 0);
  assert.equal(started.asking, null);

  const after = await service.send(started.sessionId, 'creem.io');
  assert.equal(after.confirmed, false);
  assert.equal(after.awaitingConfirmation, false);
  assert.equal(after.asking, 'product');
  assert.ok(after.messages.some((message) => message.progress?.title === 'Read creem.io'));
  assert.ok(after.messages.some((message) => message.extraction?.source === 'creem.io'));
  assert.ok(after.messages.some((message) => /Here's what I could take from creem.io/.test(message.text)));
  assert.ok(after.messages.some((message) => /What painful problem/.test(message.text)));
});



test('chat evidence splitting preserves decimal prices and unit costs', () => {
  const bundle = chatEvidenceBundle('Hosting and SMS notifications cost about EUR 3.50 per location per month. The price is EUR 19 per location.');
  const text = bundle.items.map((item) => item.snippet).join(' ');
  assert.ok(text.includes('EUR 3.50 per location per month'));
  assert.ok(!bundle.items.some((item) => item.snippet.trim().startsWith('50 per location')));
});

test('a rich first chat brief is extracted across the whole profile instead of re-asked field by field', async () => {
  const service = new CopilotSessionService({
    providerMode: 'mock',
    intakeRunner: async (url) => mockIntakeResult(url),
    chatIntakeRunner: async () => richChatExtraction(),
  });
  let state = service.start('chat');
  state = await service.send(state.sessionId, RICH_SHIFTSWAP_BRIEF);

  assert.equal(state.asking, null);
  assert.equal(state.awaitingConfirmation, true);
  assert.ok(state.messages.some((message) => message.extraction?.source === 'your brief'));
  assert.ok(state.messages.some((message) => /will not ask you to repeat them/.test(message.text)));
  for (const key of ['customer', 'business_model', 'costs', 'market', 'goals', 'stage'] as const) {
    assert.notEqual(state.profile.find((field) => field.key === key)?.value ?? null, null, `${key} should be filled`);
  }

  state = await service.confirm(state.sessionId);
  assert.equal(state.confirmed, true);
  const exported = service.exportProfile(state.sessionId);
  assert.equal(exported.fields.market_size_expectation.status, 'known');
  assert.equal(exported.fields.competitor_hypotheses.status, 'known');
});



test('profiles saved before acquisition strategy existed are migrated instead of crashing', () => {
  const legacy = createEmptyProfile();
  delete (legacy.fields as unknown as Record<string, unknown>).acquisition_strategy;
  const state = buildInterviewState(legacy);
  assert.equal(state.profile.fields.acquisition_strategy.status, 'unknown');
  assert.ok(state.profile.unknowns.includes('acquisition_strategy'));
  assert.ok(state.playback.includes('Acquisition strategy'));
});

test('an empty interview starts with six batched high-value questions', () => {
  const state = buildInterviewState(createEmptyProfile());
  assert.equal(state.interviewPlan.questions.length, 6);
  assert.deepEqual(state.interviewPlan.questions[0]?.fields, ['problem', 'solution']);
  assert.deepEqual(state.interviewPlan.questions[1]?.fields, ['target_customer', 'current_alternative']);
  assert.ok(state.interviewPlan.questions.some((question) => question.fields?.includes('acquisition_strategy')));
  assert.ok(state.interviewPlan.questions.every((question) => (question.fields?.length ?? 0) >= 2));
  assert.ok(state.interviewPlan.budget.estimated_minutes <= 4);
});

test('a grouped answer is mined into multiple missing fields before the next question', async () => {
  let extractionCalls = 0;
  const service = new CopilotSessionService({
    providerMode: 'mock',
    intakeRunner: async (url) => mockIntakeResult(url),
    chatIntakeRunner: async () => {
      extractionCalls += 1;
      return extractionFromAnswers([
        ['problem', 'Café owners lose hours to last-minute shift-swap chaos.'],
        ['solution', 'Staff arrange swaps themselves and the owner only approves.'],
      ]);
    },
  });
  let state = service.start('chat');
  state = await service.send(state.sessionId, 'Café owners lose hours to shift-swap chaos. Staff arrange swaps themselves and the owner only approves.');

  assert.equal(extractionCalls, 1);
  assert.equal(state.asking, 'customer');
  assert.ok(state.messages.some((message) => /Who are the first customers/.test(message.text)));
  assert.match(state.profile.find((field) => field.key === 'product')?.value ?? '', /Staff arrange swaps/);
});

test('founder answers progress to playback, correction, and explicit confirmation', async () => {
  const service = serviceWithMockIntake();
  let state: CopilotInterviewSnapshot = service.start('website');
  state = await service.send(state.sessionId, 'https://example.com');

  for (let i = 0; i < 12 && !state.awaitingConfirmation; i += 1) {
    const answer = answerForBucket(state.asking);
    state = await service.send(state.sessionId, answer);
  }

  assert.equal(state.awaitingConfirmation, true);
  assert.equal(state.asking, null);
  assert.ok(state.messages.some((message) => message.playback));

  state = service.requestCorrection(state.sessionId);
  state = await service.send(state.sessionId, 'stage: prototype');
  assert.ok(state.messages.some((message) => /Updated Stage/.test(message.text)));
  assert.equal(state.awaitingConfirmation, true);

  state = await service.confirm(state.sessionId);
  assert.equal(state.confirmed, true);
  assert.equal(state.stage, 'research');
  assert.ok(state.messages.some((message) => /Profile confirmed/.test(message.text)));
  assert.equal(state.research?.status, 'ready');
  assert.ok((state.research?.queryCount ?? 0) > 0);

  const handoff = service.exportResearchInput(state.sessionId);
  assert.equal(handoff.schema_version, 'copilot-research-handoff/v1');
  assert.equal(handoff.research_input.bundle.schema_version, 'keenable-input/v1');
  assert.ok(handoff.research_input.bundle.queries.length > 0);
  assert.ok(handoff.research_input.brief.includes('Research brief'));

  const exported = service.exportProfile(state.sessionId);
  assert.equal(exported.schema_version, 'idea-profile/v1');
  assert.equal(exported.confirmation.confirmed_by_user, true);
  assert.equal(service.exportLatestProfile().id, exported.id);
});

test('background research completion is announced through refresh and can be exported', async () => {
  let receivedProfile: unknown;
  let receivedResearchInput: unknown;
  const service = serviceWithMockIntake(async (profile, researchInput) => {
    receivedProfile = profile;
    receivedResearchInput = researchInput;
    return fakeResearchExecution();
  });
  let state = await confirmInterview(service);
  assert.equal(state.research?.execution?.status, 'running');

  await new Promise((resolve) => setImmediate(resolve));
  state = service.refresh(state.sessionId);
  assert.equal(state.research?.execution?.status, 'completed');
  assert.equal(state.research?.execution?.mode, 'live');
  assert.equal(state.research?.execution?.verdict, 'not_yet');
  assert.equal(state.research?.execution?.confidence, 'medium');
  assert.deepEqual(state.research?.execution?.evidenceStages, ['scout']);
  assert.equal(state.research?.execution?.evidenceStopReason, 'depth');
  assert.deepEqual(state.research?.execution?.openEvidenceClasses, ['willingness_to_pay']);
  assert.ok(state.messages.some((message) => /Market research completed with verdict/.test(message.text)));
  assert.ok(state.messages.some((message) => /future iteration: What monthly price do you have in mind/.test(message.text)));

  assert.equal((receivedProfile as { schema_version?: string }).schema_version, 'idea-profile/v1');
  assert.equal((receivedResearchInput as { schema_version?: string }).schema_version, 'keenable-input/v1');

  const result = service.exportResearchResult(state.sessionId);
  assert.equal(result.summary.verdict, 'not_yet');
  assert.equal(result.summary.sample, false);

  const again = service.refresh(state.sessionId);
  assert.equal(again.messages.length, state.messages.length);
});

test('background research failure is announced without losing the research input handoff', async () => {
  const service = serviceWithMockIntake(async () => {
    throw new Error('research backend unavailable');
  });
  let state = await confirmInterview(service);
  assert.equal(state.research?.execution?.status, 'running');

  await new Promise((resolve) => setImmediate(resolve));
  state = service.refresh(state.sessionId);
  assert.equal(state.research?.execution?.status, 'failed');
  assert.ok(state.messages.some((message) => /research backend unavailable/.test(message.text)));
  assert.equal(service.exportResearchInput(state.sessionId).schema_version, 'copilot-research-handoff/v1');
  assert.throws(() => service.exportResearchResult(state.sessionId), /research backend unavailable/);
});

test('unconfirmed profiles cannot be exported for research', () => {
  const service = serviceWithMockIntake();
  const started = service.start('website');
  assert.throws(() => service.exportProfile(started.sessionId), /explicitly confirmed/);
  assert.throws(() => service.exportLatestProfile(), /no confirmed profile/);
});

test('invalid website input is rejected conversationally without advancing intake', async () => {
  const service = serviceWithMockIntake();
  const started = service.start('website');
  const after = await service.send(started.sessionId, 'not a website');
  assert.ok(after.messages.some((message) => /does not look like a public website URL/.test(message.text)));
  assert.equal(after.asking, null);
  assert.equal(after.awaitingConfirmation, false);
});


const RICH_SHIFTSWAP_BRIEF = 'ShiftSwap is shift scheduling for independent cafes at one flat price per location. Owners lose hours every week to last-minute swap requests in spreadsheets and WhatsApp groups. The customers are independent cafe owners in Finland, Sweden and Germany. They currently use spreadsheets, paper rotas and WhatsApp groups. The business model is a monthly subscription of EUR 19 per location. Hosting and SMS notifications cost about EUR 3.50 per location per month. There are tens of thousands of independent cafes in the Nordics and Germany. Competitors include 7shifts, Deputy, Planday, Papershift and Caspeco. The first customers can be reached through the local cafe owners association, where the founder sits on the board and has access to about 200 members. The goal is EUR 10k monthly recurring revenue within 12 months, bootstrapped. The product is currently a prototype.';


function extractionFromAnswers(entries: [string, string][]) {
  const merged = incorporateFounderAnswers(createEmptyProfile(), entries.map(([field, answer]) => ({ field: field as never, answer })));
  return {
    profile: merged.profile,
    llm: { mode: 'mock' as const, status: 'used' as const, model: 'test', warnings: [] },
    warnings: [],
  };
}

function richChatExtraction() {
  const merged = incorporateFounderAnswers(createEmptyProfile(), [
    { field: 'name', answer: 'ShiftSwap' },
    { field: 'one_liner', answer: 'Shift scheduling for independent cafes at one flat price per location.' },
    { field: 'problem', answer: 'Owners lose hours every week to last-minute swap requests in spreadsheets and WhatsApp groups.' },
    { field: 'solution', answer: 'Shift scheduling for independent cafes at one flat price per location.' },
    { field: 'target_customer', answer: 'small business independent cafe owners in Finland, Sweden and Germany' },
    { field: 'current_alternative', answer: 'Spreadsheets, paper rotas and WhatsApp groups' },
    { field: 'business_model', answer: 'Monthly subscription of EUR 19 per location' },
    { field: 'unit_costs', answer: 'EUR 3.50 per location per month for hosting and SMS notifications' },
    { field: 'market_size_expectation', answer: 'Tens of thousands of independent cafes in the Nordics and Germany' },
    { field: 'competitor_hypotheses', answer: '7shifts, Deputy, Planday, Papershift, Caspeco' },
    { field: 'revenue_goal', answer: 'EUR 10k monthly recurring revenue within 12 months' },
    { field: 'acquisition_strategy', answer: 'Direct access to about 200 cafe owners through the local cafe owners association' },
    { field: 'stage', answer: 'prototype' },
  ]);
  return {
    profile: merged.profile,
    llm: { mode: 'mock' as const, status: 'used' as const, model: 'test', warnings: [] },
    warnings: [],
  };
}

function answerForBucket(bucket: CopilotInterviewSnapshot['asking']): string {
  switch (bucket) {
    case 'customer':
      return 'developers at SaaS companies globally; they use manual spreadsheets today';
    case 'business_model':
      return 'monthly subscription around $29';
    case 'costs':
      return '$0.01 per AI request';
    case 'market':
      return 'Stripe and Paddle; the market is global developer tooling';
    case 'goals':
      return 'first 10 paying customers; bootstrapped';
    case 'acquisition':
      return 'direct outreach through a cafe owners association and local founder network';
    case 'stage':
      return 'prototype with no users yet';
    default:
      return 'AI founders cannot attribute inference cost per customer, and the product reconciles model usage with billing events';
  }
}
