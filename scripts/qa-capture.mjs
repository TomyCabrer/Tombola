// Optional adapter for the sibling backend. Run as a standalone Node process.
import dns from 'node:dns/promises';
import { syncBuiltinESMExports } from 'node:module';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { golden, pages, sites, transport } from '../qa/corpus.mjs';

const [checkout, output] = process.argv.slice(2);
if (!checkout || !output) throw new Error('Usage: node scripts/qa-capture.mjs BACKEND_CHECKOUT OUTPUT.json');
const bodies = new Map();
for (const [id,site] of Object.entries(sites)) {
  for (const [route,html] of Object.entries(await pages(id))) bodies.set(new URL(route,site.origin).href,html);
}
bodies.set('https://oversize.test/', 'A'.repeat(2_200_000));
let requests = 0;
// Only fixture names resolve. The address is a synthetic return value and is never contacted.
dns.lookup = async hostname => {
  if (!hostname.endsWith('.test')) throw new Error('fixture DNS has no entry');
  return [{address:'93.184.216.34',family:4}];
};
syncBuiltinESMExports();
globalThis.fetch = async url => {
  requests++;
  const html = bodies.get(String(url));
  if (html === undefined) throw new Error('fixture transport unavailable');
  return new Response(html,{headers:{'content-type':'text/html'}});
};
const service = await import(pathToFileURL(resolve(checkout,'lib/server/intake-service.ts')));
const run = url => service.runWebsiteIntake(url,{providerMode:'disabled',maxBytesPerPage:100_000});
const cases = [];
for (const [id,site] of Object.entries(sites)) {
  const result = await run(site.origin);
  const turns = [];
  let profile = result.profile;
  for (const turn of (await golden(id)).turns ?? []) {
    const next = turn.action === 'answer'
      ? service.submitFounderAnswers(profile,[{field:turn.field,answer:turn.value}])
      : service.submitConfirmationDecision(profile,turn.action === 'correct'
        ? {type:'correct',field:turn.field,correction:turn.value} : {type:'confirm'});
    profile = next.profile;
    turns.push({profile});
  }
  cases.push({fixture:id,result,turns});
}
for (const item of transport) {
  requests = 0;
  const {profile,evidence} = await run(item.input);
  const error = evidence.pages[0]?.error ?? '';
  let outcome = 'unexpected';
  if (/invalid URL|not a public intake target|private or reserved|resolves to private/i.test(error)) outcome = 'rejected';
  if (/fixture transport unavailable/i.test(error)) outcome = 'unreachable';
  if (/byte budget/i.test(error)) outcome = 'size_limit';
  cases.push({fixture:item.id,result:{outcome,requests,extracted_fields:Object.keys(profile.fields).filter(k=>profile.fields[k].status !== 'unknown')}});
}
await writeFile(output,JSON.stringify({label:'Backend replay · fixture transport · LLM disabled',cases}));
console.log(`Captured ${cases.length} cases to ${output}`);
