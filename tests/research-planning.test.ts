import test from 'node:test';
import assert from 'node:assert/strict';
import type { IdeaProfile, ProfileField, ProfileFieldName } from '../lib/contracts/intake.ts';
import { createEmptyProfile, createProvenance, setFieldValue } from '../lib/contracts/profile.ts';
import { applyConfirmationDecision } from '../lib/interview/confirmation.ts';
import { generateResearchArtifacts } from '../lib/server/research-planning.ts';
import { createAnthropicExpansionCompletion, type ExpansionRequest } from '../lib/server/research-expansion.ts';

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

function expansionAnchors(request: ExpansionRequest): { id: string }[] {
  return JSON.parse(request.messages[request.messages.length - 1].content).anchors;
}

test('validated LLM expansion adds queries beyond the deterministic baseline', async () => {
  const deterministic = await generateResearchArtifacts(confirmedProfile(), { complete: null });
  assert.equal(deterministic.bundle.expansion_status, 'disabled');

  let sawRequest = false;
  const expanded = await generateResearchArtifacts(confirmedProfile(), {
    complete: async (request) => {
      sawRequest = true;
      const anchors = expansionAnchors(request);
      assert.ok(anchors.some((anchor) => anchor.id === 'solution'), 'expansion request carries the solution anchor');
      return {
        text: JSON.stringify({
          suggestions: [
            { family: 'pricing', intent: 'plans and fees', anchor_ids: ['candidate_0'] },
            { family: 'demand', intent: 'buyer willingness to pay survey', anchor_ids: ['problem', 'audience'] },
          ],
        }),
      };
    },
  });

  assert.equal(sawRequest, true);
  assert.equal(expanded.bundle.expansion_status, 'validated');
  const llmQueries = expanded.bundle.queries.filter((query) => query.origin === 'llm_expansion');
  assert.equal(llmQueries.length, 2);
  assert.ok(llmQueries.every((query) => query.search.query.length > 0));
  // The budget cap means expansion suggestions take priority over second-pass
  // deterministic seeds rather than growing the total; what matters is they
  // enter the plan without displacing the first-pass baseline.
  const baselineFirstPass = deterministic.bundle.queries.slice(0, 6).map((query) => query.search.query);
  for (const query of baselineFirstPass) {
    assert.ok(expanded.bundle.queries.some((q) => q.search.query === query), 'first-pass deterministic baseline is preserved');
  }
  const expandedPriorities = llmQueries.map((query) => query.priority);
  assert.ok(Math.min(...expandedPriorities) <= 9, 'expansion queries land inside the usable budget');
});

test('a failing expansion provider falls back to deterministic-only planning', async () => {
  const artifacts = await generateResearchArtifacts(confirmedProfile(), {
    complete: async () => {
      throw new Error('provider unavailable');
    },
  });
  assert.equal(artifacts.bundle.expansion_status, 'fallback');
  assert.ok(artifacts.bundle.queries.length > 0, 'deterministic queries still generated');
  assert.ok(artifacts.bundle.queries.every((query) => query.origin === 'deterministic'));
});

test('expansion with invented anchors is rejected, not trusted', async () => {
  const artifacts = await generateResearchArtifacts(confirmedProfile(), {
    complete: async () => ({
      text: JSON.stringify({
        suggestions: [
          { family: 'pricing', intent: 'plans and fees', anchor_ids: ['invented_anchor_that_does_not_exist'] },
        ],
      }),
    }),
  });
  assert.equal(artifacts.bundle.expansion_status, 'fallback');
  assert.ok(artifacts.bundle.queries.every((query) => query.origin === 'deterministic'));
});

test('anthropic completion is absent without a key and built with one', () => {
  assert.equal(createAnthropicExpansionCompletion({ env: {} as NodeJS.ProcessEnv }), null);
  const completion = createAnthropicExpansionCompletion({ env: { ANTHROPIC_API_KEY: 'sk-ant-test' } as unknown as NodeJS.ProcessEnv });
  assert.equal(typeof completion, 'function');
});

test('anthropic completion sanitizes model output through a mocked client', async () => {
  const calls: { model: string; system: string; max_tokens: number }[] = [];
  const fakeClient = {
    messages: {
      create: async (params: { model: string; system: string; max_tokens: number }) => {
        calls.push(params);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                suggestions: [
                  { family: 'pricing', intent: 'plans and fees', anchor_ids: ['candidate_0', 'invented'] },
                  { family: 'pricing', intent: 'not a real intent', anchor_ids: ['candidate_0'] },
                  { family: 'direct', intent: 'competing products', anchor_ids: ['nonexistent'] },
                ],
              }),
            },
          ],
        };
      },
    },
  };
  const completion = createAnthropicExpansionCompletion({
    env: { ANTHROPIC_API_KEY: 'sk-ant-test' } as unknown as NodeJS.ProcessEnv,
    client: fakeClient as never,
  });
  assert.ok(completion);
  const request: ExpansionRequest = {
    messages: [
      { role: 'system', content: 'Suggest searches.' },
      {
        role: 'user',
        content: JSON.stringify({
          intents: { pricing: ['plans and fees'], direct: ['competing products'] },
          anchors: [{ id: 'candidate_0', text: 'Stripe' }, { id: 'solution', text: 'cost attribution' }],
        }),
      },
    ],
    temperature: 0,
    maxTokens: 900,
    json: true,
  };
  const result = await completion(request);
  const payload = JSON.parse(result.text);
  assert.equal(payload.suggestions.length, 1, 'only the valid suggestion survives sanitization');
  assert.deepEqual(payload.suggestions[0], { family: 'pricing', intent: 'plans and fees', anchor_ids: ['candidate_0'] });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, 'claude-sonnet-5-5');
  assert.ok(calls[0].system.includes('Hard anchor rules'), 'system prompt carries the hardened anchor rules');
});
