import test from 'node:test';
import assert from 'node:assert/strict';
import type { IdeaProfile, ProfileField, ProfileFieldName } from '../lib/contracts/intake.ts';
import { createEmptyProfile, createProvenance, setFieldValue } from '../lib/contracts/profile.ts';
import { applyConfirmationDecision } from '../lib/interview/confirmation.ts';
import { blockBResearchArgs, executeBlockBResearch, toBlockBProfile } from '../lib/server/research-execution.ts';

function confirmedProfile(): IdeaProfile {
  const profile = createEmptyProfile('https://example.com');
  setKnown(profile, 'name', 'CostLens');
  setKnown(profile, 'one_liner', 'AI cost attribution for SaaS teams');
  setKnown(profile, 'problem', 'AI founders cannot attribute inference cost to each customer');
  setKnown(profile, 'solution', 'Reconciles model usage with billing events per customer');
  setKnown(profile, 'target_customer', {
    segment: 'developers',
    geography: ['global'],
    description: 'developers at SaaS companies globally',
  });
  setKnown(profile, 'current_alternative', 'manual spreadsheets');
  setKnown(profile, 'business_model', 'monthly subscription');
  setKnown(profile, 'unit_costs', [{ driver: 'inference', cost_per_unit: 0.01, unit: 'request', currency: 'USD' }]);
  setKnown(profile, 'competitor_hypotheses', ['Stripe', 'Paddle']);
  setKnown(profile, 'revenue_goal', 'first 10 paying customers');
  setKnown(profile, 'stage', 'prototype');
  setKnown(profile, 'differentiation', 'customer-level inference cost attribution');
  return applyConfirmationDecision(profile, { type: 'confirm' }).profile;
}

function setKnown<T>(profile: IdeaProfile, field: ProfileFieldName, value: T): void {
  setFieldValue({
    field: profile.fields[field] as ProfileField<T>,
    value,
    provenance: createProvenance({ source: 'founder_answer', source_ref: `test-${field}`, confidence: 0.9 }),
  });
}

test('rich confirmed profiles adapt into the flat Block B input shape', () => {
  const flat = toBlockBProfile(confirmedProfile());
  assert.equal(flat.name, 'CostLens');
  assert.equal(flat.one_liner, 'AI cost attribution for SaaS teams');
  assert.equal(flat.business_model_guess, 'monthly subscription');
  assert.equal(flat.confirmed_by_user, true);
  assert.equal(flat.stage, 'prototype');
  assert.equal(flat.differentiation, 'customer-level inference cost attribution');
  assert.deepEqual((flat.target_customer as { geography: string[] }).geography, ['global']);
  assert.deepEqual((flat.founder_expectations as { competitors: string[] }).competitors, ['Stripe', 'Paddle']);
  assert.equal((flat.unit_costs as { cost_per_unit: number }[])[0].cost_per_unit, 0.01);
});

test('demo execution loads the bundled Block B result as an explicitly labelled sample', async () => {
  const result = await executeBlockBResearch(confirmedProfile(), { mode: 'demo' });
  assert.equal(result.mode, 'demo');
  assert.equal(result.summary.sample, true);
  assert.equal(result.schema_version, 'copilot-research-result/v1');
  assert.equal(result.summary.verdict, 'no');
  assert.equal(result.summary.decision, 'iterate');
  assert.equal(result.summary.coverageMet, false);
  assert.equal(result.summary.competitors, 25);
  assert.equal(result.summary.confidence, 'medium');
  assert.deepEqual(result.summary.evidenceStages, ['scout']);
  assert.equal(result.summary.evidenceStopReason, 'depth');
  assert.ok(result.summary.openEvidenceClasses.includes('willingness_to_pay'));
  assert.equal(result.summary.openQuestionCount, 4);
});

test('demo execution can intentionally load the saved build-verdict handoff fixture', async () => {
  const result = await executeBlockBResearch(confirmedProfile(), {
    mode: 'demo',
    env: { ...process.env, TOMBOLA_RESEARCH_DEMO_RESULT: 'research/examples/superseded/shiftswap-round2-build.json' },
  });
  assert.equal(result.mode, 'demo');
  assert.equal(result.summary.sample, true);
  assert.equal(result.summary.verdict, 'yes');
  assert.equal(result.summary.decision, 'build');
});

test('demo execution refuses fixture paths outside research examples', async () => {
  await assert.rejects(
    executeBlockBResearch(confirmedProfile(), {
      mode: 'demo',
      env: { ...process.env, TOMBOLA_RESEARCH_DEMO_RESULT: '../secret.json' },
    }),
    /inside research\/examples/,
  );
});

test('live research arguments pin scout depth and disable the CLI automatic Block C handoff', () => {
  const args = blockBResearchArgs('/tmp/profile.json', '/tmp/result.json', 'scout', '/tmp/plan.json');
  assert.ok(args.includes('--depth'));
  assert.equal(args[args.indexOf('--depth') + 1], 'scout');
  assert.ok(args.includes('--handoff='));
  assert.ok(args.includes('--plan'));
});

test('live research rejects unsupported depth configuration before spawning Block B', async () => {
  await assert.rejects(
    executeBlockBResearch(confirmedProfile(), {
      mode: 'live',
      env: { ...process.env, TOMBOLA_RESEARCH_DEPTH: 'exhaustive' },
    }),
    /scout, validate, or deep/,
  );
});
