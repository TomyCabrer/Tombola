import test from 'node:test';
import assert from 'node:assert/strict';
import { golden, json, normalize, pages, root, sites, transport, visible } from './corpus.mjs';
import { evaluate } from './evaluate.mjs';

const sample = async name => (await json(new URL(`samples/${name}.json`,root))).cases[0];
test('all fixture and golden documents parse and every source anchor exists',async () => {
  assert.equal(Object.keys(sites).length,11);
  const allIds = [...Object.keys(sites),...transport.map(t=>t.id)];
  assert.equal(new Set(allIds).size,allIds.length);
  for (const id of Object.keys(sites)) {
    const g = await golden(id);
    const html = await pages(id);
    assert.equal(g.id,id);
    for (const f of [...g.facts,...(g.conflicts ?? []).flatMap(c=>c.sources)]) {
      assert.ok(visible(html[f.page]).includes(normalize(f.quote)),id+' '+f.quote);
    }
    for (const field of g.missing_required) assert.ok(g.unknown.includes(field));
    for (const {field} of g.facts) assert.ok(!g.unknown.includes(field.split('.')[0]));
  }
  const clipped = (await pages('longledger'))['/'];
  assert.equal(Buffer.byteLength(clipped),65536);
  assert.ok(!clipped.includes('710'));
});
test('clean synthetic extraction passes',async () => {
  const {checks} = await evaluate(await sample('passing'));
  assert.deepEqual(checks.filter(c=>!c.pass),[]);
});
test('corrupted output fails the expected dimensions',async () => {
  const {checks} = await evaluate(await sample('failing'));
  const failed = new Set(checks.filter(c=>!c.pass).map(c=>c.metric));
  for (const metric of ['schema','fact','evidence','source','hallucination','unknown','gapPrecision','gapRecall','duplicates','questions','targeting','playback','confirmation']) {
    assert.ok(failed.has(metric),metric);
  }
  assert.equal(checks.filter(c=>c.metric === 'duplicates' && !c.pass).length,8);
});
test('missing output and untrusted claims of founder confirmation fail closed',async () => {
  const missing = await evaluate({fixture:'dockslip',result:{}});
  for (const metric of ['schema','confirmation','precedence','questions']) assert.ok(missing.checks.some(c=>c.metric===metric && !c.pass));
  const rec=await sample('passing');
  rec.result.userConfirmed=true;
  rec.result.profile.confirmation.confirmed_by_user=true;
  assert.ok((await evaluate(rec)).checks.some(c=>c.metric==='confirmation' && !c.pass));
});
test('a real citation ID on an unrelated page cannot support a fact',async () => {
  const rec = await sample('passing');
  rec.result.evidence.items[0].page_url = 'https://tracekiln.test/absent';
  const {checks} = await evaluate(rec);
  assert.ok(checks.some(c=>c.metric==='evidence' && c.field==='name' && !c.pass));
});
test('negative transport records require the right outcome, request budget and no extracted facts',async () => {
  for (const t of transport) {
    const {checks} = await evaluate({fixture:t.id,result:{outcome:'ok',requests:99,extracted_fields:['name']}});
    assert.equal(checks.filter(c=>!c.pass).length,3);
  }
});
test('a website-only intake cannot attribute evidence to a founder',async () => {
  const rec = await sample('passing');
  rec.result.profile.fields.name.provenance[0].source = 'founder_answer';
  const {checks} = await evaluate(rec);
  assert.ok(checks.some(c=>c.metric==='evidence' && c.field==='name' && !c.pass));
});
