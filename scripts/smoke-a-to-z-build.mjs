#!/usr/bin/env node
/**
 * End-to-end demo smoke: copilot interview → confirmation → sample research
 * build verdict → landing/Creem handoff → founder dashboard → Operate onboarding.
 * Uses the same HTTP calls as the frontend. Start with `npm run dev:demo:build`.
 */

import { chmod, writeFile } from 'node:fs/promises';

const base = process.argv[2] ?? process.env.TOMBOLA_URL ?? 'http://localhost:3400';
const artifactPath = process.argv[3] ?? '/tmp/tombola-a-to-z-build.json';

async function post(path, payload) {
  const response = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`${path} ${payload.action ?? ''} HTTP ${response.status}: ${data?.error?.message ?? data?.error ?? JSON.stringify(data)}`);
  return data;
}

const answers = {
  product: 'ShiftSwap is shift scheduling for independent cafes at one flat price per location, with no per-user fees and a price that stays fixed for as long as the cafe stays. Owners lose hours every week to last-minute swap requests in spreadsheets and WhatsApp groups.',
  customer: 'Independent cafe owners in Finland, Sweden and Germany, especially small cafes with about 4 to 12 employees. They currently use spreadsheets, paper rotas and WhatsApp groups.',
  business_model: 'Monthly subscription of EUR 19 per location, flat per-location pricing with no per-user fees.',
  costs: 'Hosting and SMS notifications cost about EUR 3.50 per location per month.',
  market: 'Tens of thousands of independent cafes in the Nordics and Germany. Competitors include 7shifts, Deputy, Planday, Papershift and Caspeco, but they often charge per user and include features a small cafe does not need.',
  goals: 'EUR 10k monthly recurring revenue within 12 months, bootstrapped. The founder ran a two-location cafe in Helsinki for four years.',
  acquisition: 'The first customers can be reached directly through the local cafe owners association, where the founder sits on the board and has access to about 200 members.',
  stage: 'Prototype, informed by the founder running a two-location cafe in Helsinki for four years.',
};

function answerFor(bucket) {
  return answers[bucket] ?? answers.product;
}

async function copilot(payload) {
  return post('/api/copilot', payload);
}

const initial = `${answers.product} ${answers.customer} ${answers.business_model} ${answers.costs} ${answers.market} ${answers.goals} ${answers.stage}`;
let state = await copilot({ action: 'start', mode: 'chat' });
state = await copilot({ action: 'message', sessionId: state.sessionId, text: initial });

for (let i = 0; i < 16 && !state.awaitingConfirmation; i += 1) {
  if (!state.asking) throw new Error('interview stalled without a question');
  state = await copilot({ action: 'message', sessionId: state.sessionId, text: answerFor(state.asking) });
}
if (!state.awaitingConfirmation) throw new Error('playback was not reached');

state = await copilot({ action: 'confirm', sessionId: state.sessionId });
if (!state.confirmed) throw new Error('profile was not confirmed');

for (let i = 0; i < 30; i += 1) {
  state = await copilot({ action: 'refresh', sessionId: state.sessionId });
  if (state.research?.execution?.status !== 'running') break;
  await new Promise((resolve) => setTimeout(resolve, 500));
}

const execution = state.research?.execution;
if (execution?.status !== 'completed') throw new Error(`research execution did not complete: ${execution?.error ?? execution?.status ?? 'missing'}`);
if (execution.decision !== 'build') throw new Error(`expected a build decision, received ${execution.decision ?? execution.verdict ?? 'unknown'}`);

const exported = await copilot({ action: 'research-result', sessionId: state.sessionId });
const result = exported.result ?? exported;
if (!result.profile || !result.report || !result.decision) throw new Error('exported research result is incomplete');

// Same payload shape and endpoint as components/copilot/handoff.ts.
const generated = await post('/api/generate-landing', {
  profile: result.profile,
  report: result.report,
  decision: result.decision,
  mode: 'new',
});
if (!generated.id || !generated.founder_url) throw new Error('landing generation did not return an id and founder URL');
const checkoutCount = generated.creem?.tiers?.length ?? 0;
if (checkoutCount < 1) throw new Error('landing generation returned no checkout tiers');
if (!generated.creem?.claim_url) throw new Error('landing generation returned no Creem claim URL');

const landingUrl = `${base}/l/${generated.id}`;
const landing = await fetch(landingUrl);
const landingHtml = await landing.text();
if (!landing.ok) throw new Error(`generated landing returned HTTP ${landing.status}`);
const productName = generated.content?.product_name;
if (typeof productName === 'string' && productName && !landingHtml.includes(productName)) {
  throw new Error('generated landing does not render the product name');
}

// Validate the founder key exchange without printing or persisting the key-bearing URL.
const founderOpenUrl = new URL(generated.founder_url, base);
const open = await fetch(founderOpenUrl, { redirect: 'manual' });
if (![302, 303, 307, 308].includes(open.status)) throw new Error(`founder open returned HTTP ${open.status}`);
const founderCookie = open.headers.get('set-cookie')?.split(';')[0] ?? '';
if (!founderCookie.startsWith('founder_key=')) throw new Error('founder open did not set the founder cookie');
const dashboard = await fetch(`${base}/founder/${generated.id}`, { headers: { cookie: founderCookie } });
const dashboardHtml = await dashboard.text();
if (dashboard.status !== 200) throw new Error(`founder dashboard returned HTTP ${dashboard.status}`);
if (typeof productName === 'string' && productName && !dashboardHtml.includes(productName)) {
  throw new Error('founder dashboard does not render the product name');
}

const operate = generated.operate ?? null;
if (operate?.status !== 'onboarded') throw new Error(`Operate handoff failed: ${operate?.error ?? operate?.status ?? 'missing'}`);

const artifact = {
  created_at: new Date().toISOString(),
  base,
  session_id: state.sessionId,
  verdict: execution.verdict,
  decision: execution.decision,
  sample: execution.sample === true,
  landing_id: generated.id,
  landing_url: landingUrl,
  founder_url_present: true,
  claim_url_present: true,
  copy_mode: generated.copy_mode,
  site_mode: generated.site_mode,
  checkout_count: checkoutCount,
  dashboard_status: dashboard.status,
  operate,
};
await writeFile(artifactPath, `${JSON.stringify(artifact, null, 2)}\n`, { mode: 0o600 });
await chmod(artifactPath, 0o600);

console.log(JSON.stringify(artifact, null, 2));
