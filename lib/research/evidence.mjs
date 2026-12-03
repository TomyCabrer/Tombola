import { clean, fingerprint, host, key, urlKey } from './returns.mjs';

const specs = {
  direct:{strings:['vendor','positioning'],vendor:true},
  indirect:{strings:['substitute','workflow'],optionalVendor:true},
  pricing:{strings:['vendor'], optional:['tier','currency','period','unit'],vendor:true,number:'amount'},
  market:{strings:['study','metric','unit','geography','category','methodology'],optional:['currency'],number:'value'},
  demand:{strings:['buyer_or_study'], choices:{basis:['transaction','survey','list_price']}},
  category:{strings:['term']}
};

function includesTerm(excerpt, value) {
  const escaped = key(value).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const left = /^[\p{L}\p{N}]/u.test(value) ? '(?<![\\p{L}\\p{N}])' : '';
  const right = /[\p{L}\p{N}]$/u.test(value) ? '(?![\\p{L}\\p{N}])' : '';
  return new RegExp(left+escaped+right,'u').test(key(excerpt));
}

function numericMention(excerpt, value) {
  const tokens = excerpt.match(/(?<![\p{L}\p{N}.,-])-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?![\p{L}\p{N}]|[.,]\d)/gu) ?? [];
  return tokens.some(t=>Number(t.replaceAll(',','')) === value);
}

function normalizeData(row, page, subject) {
  const spec = specs[row.family];
  const raw = row.data;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('missing typed data');
  const data = {};
  const vendor = spec.vendor || (spec.optionalVendor && (raw.vendor != null || raw.vendor_url != null));
  const strings = new Set([...spec.strings,...(vendor ? ['vendor'] : [])]);
  for (const field of [...strings,...(spec.optional ?? [])]) {
    const value = clean(raw[field]);
    if (!strings.has(field) && raw[field] == null) { data[field] = null; continue; }
    if (!value || !includesTerm(row.excerpt,value)) throw new Error('excerpt does not support '+field);
    data[field] = value;
  }
  if (vendor) {
    const url = urlKey(raw.vendor_url);
    if (!url || host(url) !== host(page.url)) throw new Error('vendor evidence needs its official host');
    if (key(data.vendor) === key(subject.name?.text) ||
        (subject.website_origin && host(url) === host(subject.website_origin))) throw new Error('founder offering excluded');
    data.vendor_url = url;
  }
  for (const [field,options] of Object.entries(spec.choices ?? {})) {
    if (!options.includes(raw[field])) throw new Error('invalid '+field);
    data[field] = raw[field];
  }
  if (spec.number) {
    const n = raw[spec.number];
    if (row.family === 'pricing' && n === null) data.amount = null;
    else {
      if (!Number.isFinite(n) || n < 0 || !numericMention(row.excerpt,n)) throw new Error('missing or unsupported '+spec.number);
      data[spec.number] = n;
    }
  }
  if (row.family === 'market') {
    if (!Number.isInteger(raw.year) || raw.year < 1000 || raw.year > 9999 || !numericMention(row.excerpt,raw.year)) throw new Error('unsupported reference year');
    if (typeof raw.original !== 'boolean' || !['matched','proxy'].includes(raw.scope)) throw new Error('market study needs originality and scope assessment');
    Object.assign(data,{year:raw.year,original:raw.original,scope:raw.scope});
  }
  return data;
}

export function normalizeEvidence(observations, ledger, subject) {
  const unique = new Map();
  const issues = [];
  const ids = new Set();
  for (const row of observations) {
    if (!clean(row?.id) || ids.has(row.id)) throw new Error('Missing or duplicate observation ID');
    ids.add(row.id);
    try {
      if (!ledger.executed.has(row.query_id) || ledger.executed.get(row.query_id).family !== row.family) throw new Error('query or family mismatch');
      if (row.status !== 'verified') throw new Error(row.status === 'unknown' ? 'reported unknown' : 'unverified observation');
      const excerpt = clean(row.excerpt);
      const pages = ledger.fetched.get(JSON.stringify([row.query_id,urlKey(row.source_url)])) ?? [];
      const page = pages.find(p=>excerpt && clean(p.text).includes(excerpt) &&
        (row.publisher == null || row.publisher === p.publisher) && (row.accessed_at == null || row.accessed_at === p.accessed_at));
      if (!page) throw new Error('excerpt or attribution does not match a successful fetch');
      const data = normalizeData(row,page,subject);
      // The exact excerpt is the reportable claim. Free-form executor summaries are never elevated.
      const id = fingerprint([row.family,page.url,excerpt,data,page.publisher,page.accessed_at]);
      if (!unique.has(id)) unique.set(id,{id,family:row.family,data,source:page.url,excerpt,
        publisher:page.publisher,accessed_at:page.accessed_at,query_ids:[],observation_ids:[]});
      const item = unique.get(id);
      if (!item.query_ids.includes(row.query_id)) item.query_ids.push(row.query_id);
      item.observation_ids.push(row.id);
    } catch (error) {
      issues.push({observation_id:row.id,query_id:row.query_id ?? null,reason:error.message});
    }
  }
  return {items:[...unique.values()],issues};
}
