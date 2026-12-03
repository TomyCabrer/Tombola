import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { evaluate } from '../qa/evaluate.mjs';
import { json, sites, transport } from '../qa/corpus.mjs';

const [input, outDir, option] = process.argv.slice(2);
if (!input || !outDir || (option && option !== '--full')) throw new Error('Usage: node scripts/qa-evaluate.mjs CAPTURE.json REPORT_DIR [--full]');
const capture = await json(input);
if (!Array.isArray(capture.cases) || !capture.cases.length) throw new Error('Expected nonempty cases array');
const ids = capture.cases.map(item=>item.fixture);
if (new Set(ids).size !== ids.length) throw new Error('Duplicate fixture IDs');
const omitted = [...Object.keys(sites),...transport.map(t=>t.id)].filter(id=>!ids.includes(id));
if (option === '--full' && omitted.length) throw new Error('Missing fixtures: '+omitted.join(', '));
const metrics = {};
const results = [];
for (const record of capture.cases) {
  const {fixture,checks,review} = await evaluate(record);
  const failures = checks.filter(c=>!c.pass);
  for (const c of checks) {
    const m = metrics[c.metric] ??= {passed:0,total:0};
    m.total++;
    if (c.pass) m.passed++;
  }
  results.push({fixture,passed:!failures.length,checks:checks.length,failures,review});
}
const passed = results.filter(r=>r.passed).length;
const report = {label:capture.label ?? 'Offline capture',passed,total:results.length,omitted,metrics,results};
const cell = value => String(typeof value === 'string' ? value : JSON.stringify(value)).replace(/\|/g,'\\|').replace(/\s+/g,' ').slice(0,320);
const lines = ['# Tombola intake scorecard','',String(report.label),'',`**${passed}/${results.length} cases passed.**`,
  '',`Omitted cases: ${omitted.join(', ') || 'none'}.`,'','| Metric | Passed | Total |','|---|---:|---:|'];
for (const [name,m] of Object.entries(metrics)) lines.push(`| ${name} | ${m.passed} | ${m.total} |`);
lines.push('','Hallucinated fields and duplicate questions are the failed checks in their respective rows. Fact, source-anchor and playback wording use lexical checks. See docs/QA.md for denominators.','');
for (const result of results) {
  lines.push(`## ${result.fixture} — ${result.passed ? 'PASS' : 'FAIL'}`,'');
  if (result.failures.length) {
    lines.push('| Area / metric | Field | Expected | Actual |','|---|---|---|---|');
    for (const f of result.failures) lines.push(`| ${f.area} / ${f.metric} | ${cell(f.field)} | ${cell(f.expected)} | ${cell(f.actual)} |`);
  }
  lines.push('',...result.review.map(r=>'Manual review: '+r),'');
}
await mkdir(outDir,{recursive:true});
await writeFile(join(outDir,'latest.json'),JSON.stringify(report,null,2)+'\n');
await writeFile(join(outDir,'latest.md'),lines.join('\n').trimEnd()+'\n');
console.log(`${report.label}: ${passed}/${results.length} passed (${outDir})`);
process.exitCode = passed === results.length ? 0 : 1;
