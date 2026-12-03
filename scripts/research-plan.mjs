import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildResearchInput } from '../lib/research/planner.mjs';
import { renderBrief } from '../lib/research/brief.mjs';

export async function writeResearchInput(profile,dir,options) {
  const {plan,bundle} = await buildResearchInput(profile,options);
  await mkdir(dir,{recursive:true});
  await writeFile(join(dir,'research-plan.json'), JSON.stringify(plan,null,2)+'\n');
  await writeFile(join(dir,'keenable-input.json'), JSON.stringify(bundle,null,2)+'\n');
  await writeFile(join(dir,'brief.md'), renderBrief(bundle));
  return bundle;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file,dir,expansionFile,...extra] = process.argv.slice(2);
  if (!file || !dir || extra.length) throw new Error('Usage: node scripts/research-plan.mjs PROFILE.json OUTPUT_DIR [MODEL_SUGGESTIONS.json]');
  const readJson = async path => JSON.parse(await readFile(path,'utf8'));
  const options = expansionFile ? {expansion:await readFile(expansionFile,'utf8')} : {};
  const bundle = await writeResearchInput(await readJson(file),dir,options);
  console.log(`Wrote ${bundle.queries.length} planned queries to ${dir} (expansion: ${bundle.expansion_status}).`);
}
