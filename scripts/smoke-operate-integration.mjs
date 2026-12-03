#!/usr/bin/env node
/* Smoke the website's same-origin proxy to the standalone Operate backend. */

const base = process.argv[2] ?? 'http://localhost:3400';

async function json(method, path, body) {
  const response = await fetch(`${base}${path}`, {
    method,
    ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`${path} HTTP ${response.status}: ${data?.error?.message ?? JSON.stringify(data)}`);
  return data;
}
const getJson = (path) => json('GET', path);

const health = await getJson('/api/operate/health');
const { companies } = await getJson('/api/operate/companies');
if (!Array.isArray(companies) || companies.length === 0) throw new Error('Operate returned no companies');
const company = companies[0];
const snapshot = await getJson(`/api/operate/companies/${encodeURIComponent(company.company_id)}`);
let writeCheck = 'skipped:not-demo';
if (company.mode === 'demo') {
  const tick = await json('POST', `/api/operate/companies/${encodeURIComponent(company.company_id)}/tick`, { wait: false });
  writeCheck = tick.snapshot ? 'tick-accepted' : 'tick-response-unexpected';
}

const summary = {
  ok: health.ok === true,
  proxy: '/api/operate',
  modes: health.modes,
  companies: companies.length,
  demo_company: company.company_id,
  company_mode: company.mode,
  snapshot_company: snapshot.company?.name ?? snapshot.name ?? null,
  snapshot_mode: snapshot.mode ?? null,
  products: snapshot.products?.length ?? 0,
  competitors: snapshot.competitors?.length ?? 0,
  write_check: writeCheck,
};
console.log(JSON.stringify(summary, null, 2));
if (!summary.ok || summary.companies < 1 || !summary.snapshot_company || (company.mode === 'demo' && writeCheck !== 'tick-accepted')) {
  throw new Error('Operate integration smoke assertions failed');
}
