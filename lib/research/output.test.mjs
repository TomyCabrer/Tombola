import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildMarketReport } from './market-report.mjs';
import { emptyReturn } from './returns.mjs';
import { buildResearchInput } from './planner.mjs';

const load = async name=>JSON.parse(await readFile(new URL('./examples/b2b-saas/'+name+'.json',import.meta.url)));
const bundle = await load('keenable-input');
const fixture = await load('synthetic-return');
const score = capture=>buildMarketReport(bundle,capture);
const counts = output=>output.coverage.criteria.map(c=>c.count);

test('confirmed intake through report, all six criteria and auditable claims',async ()=>{
  const p = await load('profile');
  const actual = (await buildResearchInput(p)).bundle;
  const r = buildMarketReport(actual,fixture);
  assert.deepEqual(counts(r),[5,3,1,1,1,2]);
  assert.equal(r.market_report.coverage_met,true);
  assert.equal(r.market_report.competitors.length,5);
  assert.equal(r.evidence.items.length,12);
  assert.equal(r.evidence.issues.length,0);
  assert.equal(r.market_report.market_size[0].value,12);
  assert.equal(r.market_report.market_size[0].unit,'million');
  for (const e of r.evidence.items) {
    assert.ok(fixture.fetches.some(f=>f.url===e.source && f.text.includes(e.excerpt)));
  }
  assert.deepEqual(r,score(structuredClone(fixture)));
  assert.deepEqual(r,await load('synthetic-output'));
});

test('Devin optional answer ID gets a profile-local reference, uncertain fields stay excluded',async ()=>{
  const p = await load('profile');
  const original = p.fields.solution.provenance[0];
  p.fields.solution.provenance.push({...original,source:'founder_correction',source_ref:undefined});
  p.fields.target_customer.status = 'uncertain';
  const {plan} = await buildResearchInput(p);
  assert.deepEqual(plan.anchors.find(a=>a.id==='solution').references,['#/fields/solution/provenance/1']);
  assert.ok(!plan.anchors.some(a=>a.field==='target_customer'));
});

test('an empty return creates an empty draft without facts or coverage',()=>{
  const r = score(emptyReturn(bundle));
  assert.deepEqual(counts(r),[0,0,0,0,0,0]);
  assert.deepEqual(r.market_report.competitors,[]);
  assert.equal(r.coverage.status,'incomplete');
});

test('an altered bundle, unexpected query, untraced fetch and exhausted reserve fail',()=>{
  for (const change of [
    c=>c.bundle_sha256='wrong',c=>c.plan_id='other',c=>c.searches[0].query='off-plan',
    c=>c.fetches[0].url='https://unseen.test/',c=>c.fetches.push(c.fetches[0]),
    c=>c.searches.push(...Array(4).fill(c.searches[0]))
  ]) {
    const capture = structuredClone(fixture);
    change(capture);
    assert.throws(()=>score(capture));
  }
  const other = structuredClone(bundle);
  other.expansion_status='validated';
  assert.throws(()=>buildMarketReport(other,fixture),/bundle_sha256/);
});

test('rejects unsupported numbers, fake currencies, unmatched excerpts and reviewed unknowns by row',()=>{
  const c = structuredClone(fixture);
  const [a,b,d] = c.observations.filter(o=>o.family==='pricing');
  a.data.amount=2; b.data.currency='USD'; d.excerpt='A made-up price';
  c.observations.find(o=>o.family==='direct').status='unknown';
  const r = score(c);
  assert.equal(r.evidence.issues.length,4);
  assert.equal(counts(r)[1],0);
  assert.equal(r.market_report.coverage_met,false);
});

test('normalizes URL tracking, deduplicates replayed observations, retains all observation IDs',()=>{
  const c = structuredClone(fixture);
  const row = {...c.observations[0],id:'repeat',source_url:c.observations[0].source_url+'?utm_source=demo#about'};
  c.observations.push(row);
  const r = score(c);
  assert.equal(r.evidence.items.length,12);
  assert.deepEqual(r.evidence.items[0].observation_ids,['o01','repeat']);
  assert.deepEqual(counts(r),[5,3,1,1,1,2]);
});

test('reports incompatible prices without counting or publishing a winning tier',()=>{
  const c = structuredClone(fixture);
  const p = c.observations.find(o=>o.family==='pricing');
  const other = structuredClone(p);
  other.id='other-price';
  other.data.amount=42;
  other.excerpt=other.excerpt.replace('24','42');
  c.fetches.find(f=>f.url===p.source_url).text+=' '+other.excerpt;
  c.observations.push(other);
  const r = score(c);
  assert.equal(r.market_report.conflicts[0].evidence_ids.length,2);
  assert.equal(counts(r)[1],2);
  assert.deepEqual(r.market_report.competitors.find(v=>v.name===p.data.vendor).pricing.tiers,[]);
});

test('proxy geography, list prices and syndication do not satisfy their criteria',()=>{
  const c = structuredClone(fixture);
  const market = c.observations.find(o=>o.family==='market');
  market.data.geography='Europe';
  market.excerpt=market.excerpt.replace('United Kingdom','Europe');
  c.fetches.find(f=>f.url===market.source_url).text=market.excerpt;
  c.observations.find(o=>o.family==='demand').data.basis='list_price';
  const [a,b]=c.observations.filter(o=>o.family==='category');
  b.excerpt=a.excerpt;
  c.fetches.find(f=>f.url===b.source_url).text=b.excerpt;
  const r=score(c);
  assert.deepEqual(counts(r),[5,3,1,0,0,1]);
  assert.equal(r.market_report.market_size[0].qualifies_for_coverage,false);
});

test('fetches may follow captured links, follow-ups use a prior result, failed retries consume budget',()=>{
  const c = emptyReturn(bundle);
  const search = structuredClone(fixture.searches[0]);
  c.searches.push(search);
  const f = {...fixture.fetches[0],links:[fixture.fetches[0].url+'details']};
  c.fetches.push(f,{...f,url:f.links[0],parent_url:f.url,status:'failed'});
  c.searches.push({query_id:'u1',family:'pricing',query:'Bay Roster booking',parent_query_id:search.query_id,
    trigger_url:f.url,result_urls:[]});
  const r=score(c);
  assert.equal(r.coverage.usage.fetches,2);
  assert.equal(r.coverage.usage.followup_searches,1);
  c.searches[1].trigger_url='https://absent.test/';
  assert.throws(()=>score(c),/lineage/);
});

test('price without a currency stays unknown; pricing alone never establishes a competitor',()=>{
  const c=structuredClone(fixture);
  const p=c.observations.find(o=>o.family==='pricing');
  delete p.data.currency;
  p.excerpt=p.excerpt.replace('GBP ','');
  c.fetches.find(f=>f.url===p.source_url).text=p.excerpt;
  const r=score(c);
  assert.equal(r.market_report.competitors[0].pricing.tiers[0].currency,null);
  c.observations=c.observations.filter(o=>o.family==='pricing');
  assert.equal(score(c).market_report.competitors.length,0);
  assert.equal(counts(score(c))[1],0);
});

test('budget exhaustion and empty results never manufacture coverage',()=>{
  const c=structuredClone(fixture);
  c.observations=[];
  const base=c.searches[0];
  c.searches.push(...Array(3).fill(base));
  c.searches.push(...Array(3).fill({query_id:'u1',family:'direct',query:'follow up on named vendor',
    parent_query_id:base.query_id,trigger_url:base.result_urls[0],result_urls:[]}));
  const r=score(c);
  assert.equal(r.coverage.status,'budget_exhausted');
  assert.equal(r.market_report.coverage_met,false);
});

test('same study with contradictory values is retained for review',()=>{
  const c=structuredClone(fixture);
  const a=c.observations.find(o=>o.family==='market');
  const b=structuredClone(a);
  b.id='revised-estimate'; b.data.value=13; b.excerpt=b.excerpt.replace('12 million','13 million');
  c.fetches.find(f=>f.url===a.source_url).text+=' '+b.excerpt;
  c.observations.push(b);
  const r=score(c);
  assert.equal(r.market_report.market_size.length,0);
  assert.equal(counts(r)[3],0);
  assert.equal(r.market_report.conflicts[0].family,'market');
});

test('currency symbols stay exactly as quoted, without conversion into an ISO currency',()=>{
  const c=structuredClone(fixture);
  const p=c.observations.find(o=>o.family==='pricing');
  p.data.currency='$'; p.excerpt=p.excerpt.replace('GBP 24','$24');
  c.fetches.find(f=>f.url===p.source_url).text=p.excerpt;
  assert.equal(score(c).market_report.competitors[0].pricing.tiers[0].currency,'$');
});
