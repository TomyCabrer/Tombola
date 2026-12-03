import { createHash } from 'node:crypto';
import { validateBundle } from './validate.mjs';

export const clean = value => typeof value === 'string' ? value.trim().replace(/\s+/gu, ' ') : '';
export const key = value => clean(value).normalize('NFKC').toLowerCase();
export function urlKey(input) {
  if (typeof input !== 'string' || !URL.canParse(input)) return null;
  const url = new URL(input);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
  url.hash = '';
  for (const k of [...url.searchParams.keys()]) if (/^(utm_|fbclid$|gclid$)/i.test(k)) url.searchParams.delete(k);
  return url.href;
}
export function host(url) { return new URL(url).hostname.toLowerCase().replace(/^www\./,''); }

function ordered(value) {
  if (Array.isArray(value)) return value.map(ordered);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(k=>[k,ordered(value[k])]));
  }
  return value;
}
export const fingerprint = value => createHash('sha256').update(JSON.stringify(ordered(value))).digest('hex');

export function emptyReturn(bundle) {
  validateBundle(bundle);
  return {schema_version:'keenable-return/v1', plan_id:bundle.plan_id, bundle_sha256:fingerprint(bundle),
    searches:[], fetches:[], observations:[]};
}

export function inspectReturn(bundle, capture) {
  const identity = emptyReturn(bundle);
  for (const k of ['schema_version','plan_id','bundle_sha256']) {
    if (capture?.[k] !== identity[k]) throw new Error('Return does not match delivered bundle: '+k);
  }
  for (const k of ['searches','fetches','observations']) {
    if (!Array.isArray(capture[k])) throw new Error('Expected array for '+k);
  }
  const { budget } = bundle.plan;
  const planned = new Map(bundle.queries.map(q=>[q.id,q]));
  const executed = new Map();
  const results = new Map();
  let initial = 0;
  for (const s of capture.searches) {
    if (!clean(s?.query_id) || !clean(s.query) || !Array.isArray(s.result_urls) ||
        s.result_urls.length > budget.results_per_search) throw new Error('Invalid search attempt');
    const base = planned.get(s.query_id);
    if (base) {
      initial++;
      if (s.family !== base.family || s.query !== base.search.query) throw new Error('Planned search mismatch for '+s.query_id);
    } else {
      const trigger = urlKey(s.trigger_url);
      if (!bundle.plan.objectives.some(o=>o.family === s.family) ||
          !trigger || !results.get(s.parent_query_id)?.has(trigger) || s.parent_query_id === s.query_id) {
        throw new Error('Invalid follow-up lineage for '+s.query_id);
      }
    }
    const identity = JSON.stringify([s.family,s.query,s.parent_query_id ?? null,urlKey(s.trigger_url)]);
    if (executed.has(s.query_id) && executed.get(s.query_id).identity !== identity) throw new Error('Query ID reused for a different search');
    executed.set(s.query_id,{family:s.family,identity});
    const urls = results.get(s.query_id) ?? new Set();
    for (const raw of s.result_urls) {
      const url = urlKey(raw);
      if (!url) throw new Error('Invalid search result URL');
      urls.add(url);
    }
    results.set(s.query_id,urls);
  }
  if (initial > budget.max_searches-budget.reserved_followups || capture.searches.length > budget.max_searches ||
      capture.fetches.length > budget.max_fetches) throw new Error('Captured attempts exceed the plan budget');

  const fetched = new Map();
  const outgoing = new Map();
  for (const f of capture.fetches) {
    const url = urlKey(f?.url);
    const parent = JSON.stringify([f?.query_id,urlKey(f?.parent_url)]);
    if (!url || !(results.get(f.query_id)?.has(url) || outgoing.get(parent)?.has(url))) {
      throw new Error('Fetch URL absent from returned results and captured parent links');
    }
    if (!['ok','failed'].includes(f.status)) throw new Error('Invalid fetch status');
    if (f.status === 'failed') continue;
    if (!clean(f.text) || !clean(f.publisher) || !/^\d{4}-\d{2}-\d{2}T/.test(f.accessed_at) ||
        !Number.isFinite(Date.parse(f.accessed_at))) throw new Error('Incomplete successful fetch');
    const k = JSON.stringify([f.query_id,url]);
    if (f.links !== undefined && (!Array.isArray(f.links) || f.links.some(link=>!urlKey(link)))) throw new Error('Invalid captured page links');
    const links = outgoing.get(k) ?? new Set();
    for (const link of f.links ?? []) links.add(urlKey(link));
    outgoing.set(k,links);
    const pages = fetched.get(k) ?? [];
    pages.push({...f,url});
    fetched.set(k,pages);
  }
  return {executed,fetched,usage:{searches:capture.searches.length, planned_searches:initial,
    followup_searches:capture.searches.length-initial, fetches:capture.fetches.length,
    remaining_searches:budget.max_searches-capture.searches.length, remaining_fetches:budget.max_fetches-capture.fetches.length}};
}
