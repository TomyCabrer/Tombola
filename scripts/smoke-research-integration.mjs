#!/usr/bin/env node
/**
 * HTTP smoke for the integrated confirmation → research handoff → demo/live
 * research execution path. Start the app separately, for example:
 *
 *   TOMBOLA_LLM_PROVIDER=disabled TOMBOLA_RESEARCH_MODE=demo npm start -- -p 3377
 *   node scripts/smoke-research-integration.mjs http://localhost:3377
 */

const base = process.argv[2] ?? process.env.TOMBOLA_URL ?? 'http://localhost:3377';

async function post(payload) {
  const response = await fetch(`${base}/api/copilot`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`${payload.action} HTTP ${response.status}: ${data?.error?.message ?? JSON.stringify(data)}`);
  return data;
}

function answer(bucket) {
  switch (bucket) {
    case 'customer': return 'developers at SaaS companies globally; they use manual spreadsheets today';
    case 'business_model': return 'monthly subscription around $29';
    case 'costs': return '$0.01 per AI request';
    case 'market': return 'Stripe and Paddle; the market is global developer tooling';
    case 'goals': return 'first 10 paying customers; bootstrapped';
    case 'stage': return 'prototype with no users yet';
    default: return 'AI founders cannot attribute inference cost per customer, and the product reconciles model usage with billing events';
  }
}

let state = await post({ action: 'start', mode: 'website' });
state = await post({ action: 'message', sessionId: state.sessionId, text: 'https://example.com' });
for (let i = 0; i < 14 && !state.awaitingConfirmation; i += 1) {
  if (!state.asking) throw new Error('interview stalled without a question');
  state = await post({ action: 'message', sessionId: state.sessionId, text: answer(state.asking) });
}
if (!state.awaitingConfirmation) throw new Error('playback was not reached');

state = await post({ action: 'confirm', sessionId: state.sessionId });
if (!state.confirmed) throw new Error('profile was not confirmed');
if (state.research?.status !== 'ready') throw new Error(`research input was not ready: ${state.research?.error ?? 'unknown error'}`);

for (let i = 0; i < 20; i += 1) {
  state = await post({ action: 'refresh', sessionId: state.sessionId });
  if (state.research?.execution?.status !== 'running') break;
  await new Promise((resolve) => setTimeout(resolve, 500));
}

const execution = state.research?.execution;
if (execution?.status !== 'completed') throw new Error(`research execution did not complete: ${execution?.error ?? execution?.status ?? 'missing'}`);

const input = await post({ action: 'research-export', sessionId: state.sessionId });
if (input.schema_version !== 'copilot-research-handoff/v1' || input.research_input.bundle.queries.length === 0) {
  throw new Error('research input export is invalid');
}

const result = await post({ action: 'research-result', sessionId: state.sessionId });
if (!result.summary?.verdict) throw new Error('research result export is invalid');

console.log(JSON.stringify({
  ok: true,
  plan_id: input.research_input.bundle.plan_id,
  planned_queries: input.research_input.bundle.queries.length,
  execution: {
    mode: execution.mode,
    sample: execution.sample === true,
    verdict: execution.verdict,
    competitors: execution.competitors,
    coverage_met: execution.coverageMet,
  },
}, null, 2));
