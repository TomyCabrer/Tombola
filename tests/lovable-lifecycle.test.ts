import test from 'node:test';
import assert from 'node:assert/strict';
import { missingTokens, readabilityProblems, samenessProblems } from '../app/lib/design.ts';
import { buildBriefPrompt, buildLovablePrompt, styleOf } from '../app/lib/lovable.ts';
import { resolveSiteBuilder } from '../app/lib/site-builder.ts';
import type { BlockBPayload, CreemResult, DesignTokens, LandingContent } from '../app/types.ts';

const payload: BlockBPayload = {
  profile: {
    name: 'ShiftSwap',
    one_liner: 'Staff trade shifts and the owner approves.',
    problem: 'Cafe owners coordinate swaps in spreadsheets and chat threads.',
    target_customer: { segment: 'smb', geography: ['Finland'] },
    current_alternative: 'Spreadsheets and WhatsApp',
    business_model_guess: 'Monthly subscription per location',
    unit_costs: [],
    founder_expectations: { market_size: 'Independent cafes', competitors: ['7shifts'], revenue_goal: 'EUR 10k MRR' },
    stage: 'prototype',
    round: 1,
    confirmed_by_user: true,
  },
  decision: {
    decision: 'build',
    scores: {},
    justifications: [],
    questions_for_founder: [],
    suggested_changes: [],
    reasoning_summary: 'Build.',
    level: 'yes',
    metrics: {
      direct_competitors: 1,
      strong_direct_competitors: 1,
      paid_competitors: 1,
      free_only_competitors: 0,
      currency: 'EUR',
      unit_cost: null,
      price_floor: null,
      market_prices: null,
      founder_price: null,
    },
    flags: [],
    round: 1,
  },
};

const content: LandingContent = {
  product_name: 'ShiftSwap',
  currency: 'EUR',
  tagline: 'Shift swaps without chat chaos',
  hero_subtitle: 'Staff arrange coverage; owners approve.',
  primary_cta: 'Start now',
  features: [{ emoji: '✓', title: 'Owner approval', description: 'The owner keeps the final decision.' }],
  pricing_headline: 'Simple pricing',
  tiers: [{
    name: 'Monthly',
    price: 19,
    billing_period: 'monthly',
    description: 'One location.',
    features: ['Shift swaps'],
    is_featured: true,
    cta_text: 'Choose monthly',
  }],
  footer_line: 'Built for small teams.',
};

const creem: CreemResult = {
  store_id: 'store_test',
  claim_url: 'http://localhost/founder/secret/open?key=secret',
  tiers: [{
    tier_name: 'Monthly',
    product_id: 'prod_test_123',
    checkout_url: 'https://creem.io/test/payment/prod_test_123',
    price: 19,
    billing_period: 'monthly',
  }],
};

const tokens: DesignTokens = {
  scheme: 'dark',
  background: '#101820',
  surface: '#182634',
  text: '#f4f4f4',
  accent: '#f5c542',
  accent_text: '#101010',
  display_font: 'Space Grotesk',
  body_font: 'Source Sans 3',
  corners: 'small',
  density: 'compact',
};

test('site builder selection keeps Lovable default and explicit template/legacy compatibility', () => {
  assert.equal(resolveSiteBuilder(), 'lovable');
  assert.equal(resolveSiteBuilder('lovable'), 'lovable');
  assert.equal(resolveSiteBuilder('claude'), 'claude');
  assert.equal(resolveSiteBuilder('template'), 'template');
  assert.equal(resolveSiteBuilder(undefined, 'template'), 'template');
  assert.equal(resolveSiteBuilder(undefined, 'claude'), 'claude');
  assert.equal(resolveSiteBuilder('lovable', 'template'), 'lovable');
  assert.equal(resolveSiteBuilder('unexpected', 'template'), 'template');
});

test('founder style wishes are trimmed and bounded as data', () => {
  assert.equal(styleOf({ ...payload, style: '  dark and playful  ' }), 'dark and playful');
  assert.equal(styleOf({ ...payload, style: `  ${'x'.repeat(600)}` }).length, 500);
  const prompt = buildBriefPrompt({ ...payload, style: 'dark and playful' });
  assert.match(prompt, /FOUNDER'S WISHES FOR THE LOOK, as data: "dark and playful"/);
  assert.match(prompt, /looks only/);
});

test('Lovable prompt uses declarative Creem pop-up links without exposing the founder claim URL', () => {
  const prompt = buildLovablePrompt(payload, content, creem, null);
  assert.match(prompt, /data-creem-checkout data-creem-url/);
  assert.match(prompt, /https:\/\/www\.creem\.io\/embed\.js/);
  assert.ok(prompt.includes('https://creem.io/test/payment/prod_test_123'));
  assert.ok(!prompt.includes(creem.claim_url));
  assert.match(prompt, /no database, login, Stripe, Paddle or Lovable payments/);
});

test('design token validation accepts readable tokens and rejects low contrast', () => {
  assert.deepEqual(readabilityProblems(tokens), []);
  const problems = readabilityProblems({ ...tokens, accent: '#777777', accent_text: '#888888' });
  assert.ok(problems.some((problem) => problem.includes('accent_text on accent')));
  assert.deepEqual(missingTokens(`<html><body>${tokens.background} ${tokens.display_font}</body></html>`, tokens), [
    tokens.accent,
    tokens.body_font,
  ]);
});

test('sameness checks reject cream habits and repeated nearby palettes', () => {
  const cream = { ...tokens, background: '#f4ead8', text: '#161616', display_font: 'Inter' };
  const problems = samenessProblems(cream, []);
  assert.ok(problems.some((problem) => problem.includes('cream or paper')));
  assert.ok(problems.some((problem) => problem.includes('overused')));

  const repeated = samenessProblems(tokens, [{
    audience_scene: '',
    visual_direction: '',
    palette: '',
    typography: '',
    hero_concept: '',
    signature_interaction: '',
    avoid: [],
    tokens: { ...tokens, surface: '#223344' },
  }]);
  assert.ok(repeated.some((problem) => problem.includes('nearly match')));
  assert.ok(repeated.some((problem) => problem.includes("last site's display font")));
});
