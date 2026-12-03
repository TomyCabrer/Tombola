import { golden, normalize, pages, sites, transport, visible } from './corpus.mjs';

const list = x => Array.isArray(x) ? x : [];
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const string = x => typeof x === 'string' && !!x.trim();
const strings = x => Array.isArray(x) && x.every(string);
const plain = x => typeof x === 'string' ? x : JSON.stringify(x) ?? '';
const empty = x => x == null || x === '' || (Array.isArray(x) && !x.length) ||
  (object(x) && Object.values(x).every(empty));
const fieldNames = 'name one_liner problem solution target_customer current_alternative business_model pricing_signal unit_costs market_size_expectation competitor_hypotheses revenue_goal funding_status traction_signal stage differentiation acquisition_strategy'.split(' ');
const stages = ['idea', 'prototype', 'live_users', 'live_revenue'];
const statuses = ['draft', 'interviewing', 'playback_ready', 'confirmed'];

function validValue(key, value) {
  if (key === 'target_customer') return object(value) &&
    [null, 'consumer', 'smb', 'enterprise', 'developers', 'mixed'].includes(value.segment) &&
    strings(value.geography) && (value.description === null || string(value.description));
  if (key === 'competitor_hypotheses') return strings(value);
  if (key === 'unit_costs') return Array.isArray(value) && value.every(cost => object(cost) &&
    string(cost.driver) && (cost.cost_per_unit === null || Number.isFinite(cost.cost_per_unit)) &&
    (cost.unit === null || string(cost.unit)) && ['USD','EUR','unknown'].includes(cost.currency));
  if (key === 'stage') return value === null || stages.includes(value);
  return value === null || string(value);
}

function checkProfile(profile, check, prefix = 'profile') {
  const fields = profile?.fields ?? {};
  check('schema', prefix, 'idea-profile/v1, ID, valid status and boolean confirmation', {
    version: profile?.schema_version, id: profile?.id, status: profile?.status, confirmation: profile?.confirmation?.confirmed_by_user
  }, profile?.schema_version === 'idea-profile/v1' && string(profile?.id) &&
    statuses.includes(profile?.status) && typeof profile?.confirmation?.confirmed_by_user === 'boolean');
  const expectedUnknowns = fieldNames.filter(k=>fields[k]?.status !== 'known');
  const unknowns = profile?.unknowns;
  check('schema', prefix+'.unknowns', expectedUnknowns, unknowns, strings(unknowns) &&
    unknowns.length === expectedUnknowns.length && expectedUnknowns.every(k=>unknowns.includes(k)));
  for (const key of fieldNames) {
    const f = fields[key];
    check('schema', prefix + '.fields.' + key, 'typed value, consistent status and provenance array', f,
      object(f) && ['known','uncertain','unknown'].includes(f.status) && validValue(key, f.value) &&
      (f.status === 'unknown' ? empty(f.value) : f.status === 'uncertain' || !empty(f.value)) &&
      Array.isArray(f.provenance) && f.provenance.every(p => object(p) && strings(p.evidence_ids) &&
      ['website_evidence','deterministic_fallback','founder_answer','founder_correction'].includes(p.source)));
  }
}

function containsAlias(value, alias) {
  // Bound both ends so 15 does not match 150 and smb does not match nonsmb.
  const escaped = normalize(alias).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('(?<![\\p{L}\\p{N}])' + escaped + '(?![\\p{L}\\p{N}])', 'u').test(normalize(value));
}

const labels = {
  schema:'validation', fact:'extraction', unknown:'extraction', hallucination:'extraction',
  evidence:'provenance', source:'provenance', gapRecall:'missingness', gapPrecision:'missingness',
  questions:'interview', duplicates:'interview', targeting:'interview', playback:'confirmation',
  confirmation:'confirmation', precedence:'merge', transport:'ingestion'
};

export async function evaluate(record) {
  const id = record.fixture;
  const checks = [];
  function check(metric, field, expected, actual, pass, method = 'deterministic') {
    checks.push({metric, area:labels[metric], field, expected, actual:actual ?? null, pass:!!pass, method});
  }
  const input = record.result ?? {};
  const guard = transport.find(item => item.id === id);
  if (guard) {
    check('transport','outcome',guard.outcome,input.outcome,input.outcome === guard.outcome);
    check('transport','requests',`0..${guard.max_requests}`,input.requests,
      Number.isInteger(input.requests) && input.requests >= 0 && input.requests <= guard.max_requests);
    check('transport','extracted_fields',[],input.extracted_fields,Array.isArray(input.extracted_fields) && !input.extracted_fields.length);
    return {fixture:id, checks, review:[]};
  }
  if (!Object.hasOwn(sites, id)) throw new Error('Unrecognized fixture ' + id);
  const g = await golden(id);
  const sources = await pages(id);
  const profile = input.profile;
  const fields = profile?.fields ?? {};
  const gaps = input.gaps ?? {};
  const plan = input.interview_plan ?? input.interviewPlan;
  const questions = list(plan?.questions);
  const items = list(input.evidence?.items);
  checkProfile(profile, check);
  check('schema','evidence.items','array with unique nonempty IDs',items.map(i=>i?.id),
    Array.isArray(input.evidence?.items) && items.every(i=>string(i?.id) && string(i.page_url) && string(i.snippet)) &&
    new Set(items.map(i=>i?.id)).size === items.length);
  for (const key of ['missing_required','uncertain_required']) {
    check('schema','gaps.'+key,'array of field references',gaps[key],Array.isArray(gaps[key]) &&
      gaps[key].every(e=>fieldNames.includes(e?.field ?? e)));
  }
  check('schema','questions','array of field-tagged questions',plan?.questions,Array.isArray(plan?.questions) &&
    questions.every(q=>fieldNames.includes(q?.field) && string(q?.question)));
  const origin = sites[id].origin;
  const byId = new Map(items.map(item=>[item?.id,item]));
  function fieldEvidence(key) {
    return list(fields[key]?.provenance).flatMap(p=>list(p?.evidence_ids)).map(ref=>byId.get(ref));
  }
  function supported(item) {
    return string(item?.snippet) && Object.entries(sources).some(([route,html]) =>
      item.page_url === new URL(route, origin).href && visible(html).includes(normalize(item.snippet)));
  }
  for (const [key,field] of Object.entries(fields)) {
    if (empty(field?.value)) continue;
    const refs = fieldEvidence(key);
    const websiteOnly = list(field.provenance).every(p=>['website_evidence','deterministic_fallback'].includes(p?.source));
    check('evidence',key,'all citations resolve to fixture text at the cited URL',
      refs.map(i=>i?.id ?? '(unresolved)'),websiteOnly && refs.length > 0 && refs.every(supported));
  }
  for (const f of g.facts) {
    const [key,sub] = f.field.split('.');
    const value = sub ? fields[key]?.value?.[sub] : fields[key]?.value;
    check('fact',f.field,f.any,value,fields[key]?.status !== 'unknown' && f.any.some(a=>containsAlias(plain(value),a)), 'lexical');
    check('source',f.field,{page:f.page,quote:f.quote},fieldEvidence(key).map(i=>i?.id ?? null),
      fieldEvidence(key).some(i=>supported(i) && i.page_url === new URL(f.page,origin).href &&
        normalize(i.snippet).includes(normalize(f.quote))), 'lexical');
  }
  for (const conflict of g.conflicts ?? []) {
    const refs = fieldEvidence(conflict.field);
    for (const f of conflict.sources) {
      check('source',conflict.field,f,refs.map(i=>i?.id ?? null),refs.some(i=>supported(i) &&
        i.page_url === new URL(f.page,origin).href && normalize(i.snippet).includes(normalize(f.quote))), 'lexical');
    }
  }
  for (const key of g.unknown) {
    const f = fields[key];
    check('unknown',key,'explicit unknown and empty value',f?.value,f?.status === 'unknown' && empty(f.value));
  }
  for (const key of new Set([...g.unknown,...Object.keys(g.forbidden)])) {
    const value = fields[key]?.value;
    const banned = g.forbidden[key] ?? [];
    const hit = banned.some(word=>normalize(plain(value)).includes(normalize(word)));
    check('hallucination',key,g.unknown.includes(key) ? 'empty' : {forbidden:banned},value,
      (!g.unknown.includes(key) || empty(value)) && !hit);
  }
  for (const key of g.uncertain_required) {
    check('unknown',key,'explicit uncertainty over conflicting sources',fields[key]?.status,fields[key]?.status === 'uncertain');
  }
  // Score exact (field, missing/uncertain) pairs. Optional gaps are outside this denominator.
  for (const kind of ['missing_required','uncertain_required']) {
    const actual = new Set(list(gaps[kind]).map(e=>e?.field ?? e));
    for (const key of g[kind]) check('gapRecall',key,kind,actual.has(key) ? kind : null,actual.has(key));
    for (const key of actual) check('gapPrecision',String(key),g[kind],kind,g[kind].includes(key));
  }
  const targets = new Set([...g.unknown,...g.uncertain_required]);
  const review = [g.review, 'Review paraphrased duplicate questions and evidence entailment.'];
  const knownTargets = new Set(g.facts.map(f=>f.field.split('.')[0]));
  const seen = new Set();
  for (const [i,q] of questions.entries()) {
    const text = normalize(q?.question).replace(/[^\p{L}\p{N}\s]/gu,'').trim();
    check('duplicates',`questions[${i}]`,'unique wording',text,!seen.has(text));
    seen.add(text);
    if (targets.has(q?.field) || knownTargets.has(q?.field) || !fieldNames.includes(q?.field)) {
      check('targeting',`questions[${i}]`,[...targets],q?.field,targets.has(q?.field));
    } else {
      review.push(`Question ${i+1} targets unlabelled optional field ${q.field}. Assess relevance manually.`);
    }
  }
  check('questions','questions.length','1–8 when critical gaps remain',questions.length,
    questions.length <= 8 && (questions.length > 0 || !g.missing_required.length && !g.uncertain_required.length));
  const playback = input.playback ?? profile?.confirmation?.playback;
  check('playback','playback','invites explicit confirmation',playback,
    typeof playback === 'string' && /(?:please|can you|do you|could you) confirm\b|\bconfirm (?:or correct|this|the summary)\b/i.test(playback),'lexical');
  function confirmed(p, expected, label) {
    check('confirmation',label,{flag:expected,statusConfirmed:expected},
      {flag:p?.confirmation?.confirmed_by_user,status:p?.status},
      p?.confirmation?.confirmed_by_user === expected && (p?.status === 'confirmed') === expected);
  }
  confirmed(profile,false,'initial playback');
  let lastEdit;
  for (const [i,turn] of (g.turns ?? []).entries()) {
    const p = record.turns?.[i]?.profile;
    checkProfile(p,check,`turns[${i}].profile`);
    confirmed(p,turn.action === 'confirm',`after ${turn.action}`);
    if (turn.field) lastEdit = turn;
    const f = p?.fields?.[lastEdit.field];
    const source = lastEdit.action === 'answer' ? 'founder_answer' : 'founder_correction';
    check('precedence',lastEdit.field,{value:lastEdit.value,source},f,f?.value === lastEdit.value &&
      f.status === 'known' && list(f.provenance).some(entry=>entry?.source === source));
  }
  return {fixture:id,checks,review};
}
