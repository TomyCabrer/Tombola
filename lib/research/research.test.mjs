import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildResearchInput } from './planner.mjs';
import { assertContract, validateBundle } from './validate.mjs';
import { queryKey } from './query-language.mjs';
import { renderBrief } from './brief.mjs';

const read = (id,file) => readFile(new URL('./examples/'+id+'/'+file,import.meta.url),'utf8');
const load = async (id,file='profile.json') => JSON.parse(await read(id,file));
const families = ['direct','pricing','indirect','market','demand','category'];
const vocab = {
  'b2b-saas': /warehouse|pallet|shift spreadsheets|Bay Roster/i,
  'ai-devtool': /inference|token usage|AI application developers/i,
  'consumer-service': /bicycle|cyclists/i
};
for (const [id,relevant] of Object.entries(vocab)) {
  test(id+' artifacts match regeneration, grounding, contracts and budgets',async () => {
    const profile = await load(id);
    const options = id === 'ai-devtool' ? {expansion:await load(id,'model-suggestions.json')} : {};
    const {plan,bundle} = await buildResearchInput(profile,options);
    assert.deepEqual(plan,await load(id,'research-plan.json'));
    assert.deepEqual(bundle,await load(id,'keenable-input.json'));
    assert.equal(renderBrief(bundle),await read(id,'brief.md'));
    validateBundle(bundle);
    assertContract('ResearchPlan',plan);
    assert.deepEqual(bundle.queries.slice(0,6).map(q=>q.family),families);
    assert.equal(bundle.queries.length+plan.budget.reserved_followups,plan.budget.max_searches);
    assert.equal(new Set(bundle.queries.map(q=>queryKey(q.search.query))).size,bundle.queries.length);
    assert.equal(plan.coverage.mode,'all');
    assert.deepEqual(plan.coverage.criteria.map(c=>c.minimum),[5,3,1,1,1,2]);
    for (const q of bundle.queries) {
      assert.match(q.search.query,relevant);
      assert.ok(q.purpose.length > 10 && q.fetch_prompt.includes('URL'));
      for (const ref of q.anchor_ids) {
        const a = plan.anchors.find(x=>x.id===ref);
        assert.ok(JSON.stringify(profile.fields[a.field].value).includes(a.text));
        assert.ok(q.search.query.includes(a.text)); // fixture terms are short enough to include verbatim
      }
    }
  });
}

test('rejects missing confirmation before invoking any expansion provider',async () => {
  for (const mutation of [p=>p.status='playback_ready',p=>p.confirmation.confirmed_by_user=false,
    p=>p.confirmation.confirmed_at=null,p=>p.schema_version='idea-profile/v2']) {
    const p = await load('b2b-saas');
    mutation(p);
    let invoked = false;
    await assert.rejects(buildResearchInput(p,{complete(){invoked = true;}}),/confirmed/);
    assert.equal(invoked,false);
  }
});

test('excludes uncertain and unattributed context, downstream expectations and superseded provenance',async () => {
  const p = await load('b2b-saas');
  p.fields.target_customer.status = 'uncertain';
  p.fields.competitor_hypotheses.provenance = [];
  p.fields.solution.provenance.push({source:'website_evidence',evidence_ids:['e14']});
  p.fields.market_size_expectation = {...p.fields.problem,value:'999 billion'};
  const {plan,bundle} = await buildResearchInput(p);
  assert.doesNotMatch(JSON.stringify(bundle),/999 billion|Bay Roster|United Kingdom|small warehouse operators|answer-solution/);
  assert.deepEqual(plan.anchors.find(a=>a.id==='solution').references,['e14']);
  for (const k of ['solution','problem','one_liner']) p.fields[k].status='unknown';
  await assert.rejects(buildResearchInput(p),/No known/);
});

test('validated model choices yield additional questions with deterministic priority',async () => {
  const p = await load('ai-devtool');
  const suggestions = await load('ai-devtool','model-suggestions.json');
  let calls = 0;
  const {bundle} = await buildResearchInput(p,{complete:async request=>{
    calls++;
    assert.equal(request.json,true);
    assert.ok(request.messages[1].content.includes('AI application developers'));
    return {text:JSON.stringify(suggestions)};
  }});
  assert.equal(calls,1);
  assert.equal(bundle.expansion_status,'validated');
  assert.equal(bundle.queries.filter(q=>q.origin==='llm_expansion').length,2);
  assert.deepEqual(bundle,(await buildResearchInput(p,{expansion:{suggestions:suggestions.suggestions.toReversed()}})).bundle);
});

test('malformed or unsupported expansions fall back without leaking proposed claims',async () => {
  const p = await load('ai-devtool');
  const base = await buildResearchInput(p);
  const suggest = {family:'market',intent:'market size methodology',anchor_ids:['solution']};
  const invalid = [
    {expansion:'not JSON'}, {expansion:{suggestions:[{...suggest,query:'NewCo has ten million customers'}]}},
    {expansion:{suggestions:[{...suggest,intent:'NewCo valuation'}]}},
    {expansion:{suggestions:[{...suggest,anchor_ids:['invented_vendor']}]}},
    {expansion:{suggestions:[{...suggest,anchor_ids:['audience']}]}},
    {expansion:{suggestions:Array(13).fill(suggest)}},
    {complete:async ()=>{throw new Error('model unavailable');}}
  ];
  for (const options of invalid) {
    const {bundle} = await buildResearchInput(p,options);
    assert.equal(bundle.expansion_status,'fallback');
    assert.deepEqual(bundle.queries,base.bundle.queries);
  }
});

test('reserve survives full model output, repeat suggestions and reordered duplicate terms',async () => {
  const p = await load('consumer-service');
  const s = {family:'direct',intent:'competing products',anchor_ids:['audience','solution']};
  const {bundle} = await buildResearchInput(p,{expansion:{suggestions:Array(12).fill(s)}});
  assert.equal(bundle.queries.filter(q=>q.origin==='llm_expansion').length,0);
  assert.equal((await buildResearchInput(p,{budget:{max_searches:7,reserved_followups:1}})).bundle.queries.length,6);
  for (const budget of [{max_searches:7},{max_searches:12.5},{results_per_search:0},{unknown:10}]) {
    await assert.rejects(buildResearchInput(p,{budget}));
  }
});

test('rejects altered search text, broken references, duplicate IDs and invalid nested structures',async () => {
  for (const change of [
    b=>b.queries[0].search.query+=' Unverified Brand',
    b=>b.queries[0].anchor_ids=['nonexistent'],
    b=>b.queries[1].id=b.queries[0].id,
    b=>b.plan.coverage.criteria[0].minimum='five',
    b=>b.queries[0].fetch_prompt='',
    b=>b.queries[0].search.max_results=20,
    b=>b.plan.budget.reserved_followups=10
  ]) {
    const b = await load('ai-devtool','keenable-input.json');
    change(b);
    assert.throws(()=>validateBundle(b));
  }
});
