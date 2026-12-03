#!/usr/bin/env node
/* Repeatable HTTP smoke for the integrated Block C landing/Creem lane. */

const base = process.argv[2] ?? 'http://localhost:3377';

const payload = {
  profile: {
    name: 'ShiftSwap',
    one_liner: 'Shift scheduling for independent cafes where staff swap shifts among themselves and the owner only approves.',
    problem: 'Owners lose hours to last-minute shift swaps in spreadsheets and group chats.',
    target_customer: { segment: 'smb', geography: ['Finland', 'Sweden', 'Germany'] },
    current_alternative: 'Spreadsheets and WhatsApp groups',
    business_model_guess: 'Monthly subscription per location',
    unit_costs: [{ driver: 'hosting and SMS notifications', cost_per_unit: 3.5, unit: 'location per month', currency: 'EUR' }],
    founder_expectations: {
      market_size: 'Tens of thousands of independent cafes',
      competitors: ['7shifts', 'Deputy'],
      revenue_goal: 'EUR 10k MRR',
    },
    stage: 'prototype',
    round: 1,
    confirmed_by_user: true,
  },
  decision: {
    decision: 'build',
    scores: { market: 5 },
    justifications: [],
    questions_for_founder: [],
    suggested_changes: [],
    reasoning_summary: 'Strong market with a pricing gap for small operators.',
    level: 'yes',
    metrics: {
      direct_competitors: 7,
      strong_direct_competitors: 3,
      paid_competitors: 9,
      free_only_competitors: 0,
      currency: 'EUR',
      unit_cost: 3.5,
      price_floor: 11.67,
      market_prices: { count: 6, min: 2, median: 18, max: 35 },
      founder_price: null,
    },
    flags: [],
    round: 1,
  },
};

const response = await fetch(`${base}/api/generate-landing`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(payload),
});
const body = await response.json();
if (!response.ok) {
  console.error(JSON.stringify(body, null, 2));
  throw new Error(`generate-landing failed with HTTP ${response.status}`);
}

const landing = await fetch(`${base}/l/${body.id}`);
const html = await landing.text();

// Exercise the new server-side lifecycle without printing the founder key.
const founder = new URL(body.founder_url);
const open = await fetch(`${base}${founder.pathname}${founder.search}`, { redirect: 'manual' });
const founderCookie = open.headers.get('set-cookie')?.split(';')[0] ?? '';
const dashboard = await fetch(`${base}/founder/${body.id}`, { headers: { cookie: founderCookie } });
const dashboardHtml = await dashboard.text();
const buy = await fetch(`${base}/l/${body.id}/buy/0`, { redirect: 'manual' });
const discount = await fetch(`${base}/founder/${body.id}/discount`, {
  method: 'POST',
  headers: { origin: base, cookie: founderCookie },
});
const feed = await fetch(`${base}/founder/${body.id}/feed`, { headers: { cookie: founderCookie } });

const summary = {
  ok: response.ok && landing.status === 200,
  id: body.id,
  copy_mode: body.copy_mode,
  site_mode: body.site_mode,
  lovable_present: typeof body.lovable?.url === 'string' && body.lovable.url.includes('lovable'),
  checkout_count: body.creem?.tiers?.length ?? 0,
  founder_url_present: typeof body.founder_url === 'string' && body.founder_url.includes(`/founder/${body.id}/open`),
  claim_url_present: typeof body.creem?.claim_url === 'string' && body.creem.claim_url.length > 0,
  landing_status: landing.status,
  landing_contains_product: html.includes(body.content.product_name),
  founder_open_status: open.status,
  founder_cookie_set: founderCookie.startsWith('founder_key='),
  dashboard_status: dashboard.status,
  dashboard_contains_product: dashboardHtml.includes(body.content.product_name),
  buy_status: buy.status,
  buy_redirects_to_creem: (buy.headers.get('location') ?? '').includes('creem.io'),
  discount_status: discount.status,
  feed_status: feed.status,
};
console.log(JSON.stringify(summary, null, 2));
if (
  !summary.ok ||
  summary.checkout_count < 1 ||
  !summary.founder_url_present ||
  !summary.claim_url_present ||
  !summary.lovable_present ||
  !summary.landing_contains_product ||
  open.status < 300 || open.status >= 400 ||
  !summary.founder_cookie_set ||
  summary.dashboard_status !== 200 ||
  !summary.dashboard_contains_product ||
  summary.buy_status !== 303 ||
  !summary.buy_redirects_to_creem ||
  summary.discount_status !== 200 ||
  summary.feed_status !== 200
) {
  throw new Error('Block C smoke assertions failed');
}
