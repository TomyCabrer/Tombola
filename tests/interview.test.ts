import test from 'node:test';
import assert from 'node:assert/strict';
import { deterministicExtractProfile } from '../lib/intake/deterministic-extract.ts';
import { analyzeGaps } from '../lib/interview/gap-analysis.ts';
import { createInterviewPlan } from '../lib/interview/question-plan.ts';
import { incorporateFounderAnswers } from '../lib/interview/merge-answers.ts';
import { createPlayback } from '../lib/interview/playback.ts';
import { applyConfirmationDecision } from '../lib/interview/confirmation.ts';
import { loadFixtureBundle } from './fixture-utils.ts';

test('gap analysis and question plan prioritize missing required fields', async () => {
  const bundle = await loadFixtureBundle();
  const { profile } = deterministicExtractProfile(bundle);
  const gaps = analyzeGaps(profile);
  const plan = createInterviewPlan(profile, gaps);

  assert.ok(gaps.missing_required.some((gap) => gap.field === 'current_alternative'));
  assert.ok(gaps.missing_required.some((gap) => gap.field === 'unit_costs'));
  assert.ok(plan.questions.length <= 8);
  assert.equal(plan.questions[0].field, 'problem');
  assert.ok(plan.budget.estimated_minutes <= 5);
});

test('founder answers are incorporated with provenance and playback reflects them', async () => {
  const bundle = await loadFixtureBundle();
  const { profile } = deterministicExtractProfile(bundle);
  const merged = incorporateFounderAnswers(profile, [
    { field: 'problem', answer: 'Finance teams cannot see which AI experiments are burning runway.', question_id: 'q-test' },
    { field: 'stage', answer: 'prototype' },
    { field: 'target_customer', answer: 'SMB finance teams at startups in Europe and the United States' },
    { field: 'competitor_hypotheses', answer: 'Cloudability, Vantage, manual spreadsheets' },
    { field: 'unit_costs', answer: 'About $0.002 per inference request' },
  ]);

  assert.equal(merged.profile.fields.problem.value, 'Finance teams cannot see which AI experiments are burning runway.');
  assert.equal(merged.profile.fields.problem.provenance.at(-1)?.source, 'founder_answer');
  assert.equal(merged.profile.fields.stage.value, 'prototype');
  assert.equal(merged.profile.fields.target_customer.value.segment, 'smb');
  assert.deepEqual(merged.profile.fields.target_customer.value.geography, ['Europe', 'United States']);
  assert.deepEqual(merged.profile.fields.competitor_hypotheses.value, ['Cloudability', 'Vantage', 'manual spreadsheets']);
  assert.equal(merged.profile.fields.unit_costs.value[0].cost_per_unit, 0.002);
  assert.match(createPlayback(merged.profile), /Finance teams cannot see/);
});

test('correction does not confirm profile and explicit confirm marks handoff ready', async () => {
  const bundle = await loadFixtureBundle();
  const { profile } = deterministicExtractProfile(bundle);
  const corrected = applyConfirmationDecision(profile, {
    type: 'correct',
    field: 'problem',
    correction: 'The real problem is unpredictable AI infrastructure spend.',
  });

  assert.equal(corrected.profile.status, 'interviewing');
  assert.equal(corrected.profile.fields.problem.value, 'The real problem is unpredictable AI infrastructure spend.');
  assert.equal(corrected.profile.fields.problem.provenance.at(-1)?.source, 'founder_correction');
  assert.equal(corrected.profile.confirmation.corrections.length, 1);

  const confirmed = applyConfirmationDecision(corrected.profile, { type: 'confirm' });
  assert.equal(confirmed.profile.status, 'confirmed');
  assert.equal(confirmed.profile.confirmation.confirmed_by_user, true);
  assert.ok(confirmed.profile.confirmation.confirmed_at);
});
