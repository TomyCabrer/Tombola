import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { emptyReturn } from '../lib/research/returns.mjs';
import { buildMarketReport } from '../lib/research/market-report.mjs';

const [bundlePath,capturePath,outPath,...extra] = process.argv.slice(2);
if (!outPath || extra.length) throw new Error('Usage: node scripts/research-report.mjs BUNDLE.json RETURN.json|--init OUTPUT.json');
if ([bundlePath,capturePath].some(path=>resolve(path) === resolve(outPath))) throw new Error('Use a distinct output file.');
const read = async path=>JSON.parse(await readFile(path,'utf8'));
const bundle = await read(bundlePath);
const result = capturePath === '--init' ? emptyReturn(bundle) : buildMarketReport(bundle,await read(capturePath));
const tempPath = outPath+'.'+randomUUID()+'.tmp';
try {
  await writeFile(tempPath,JSON.stringify(result,null,2)+'\n',{flag:'wx'});
  await rename(tempPath,outPath);
} finally {
  await rm(tempPath,{force:true});
}
console.log(result.coverage ? result.coverage.status+' · '+result.evidence.items.length+' normalized evidence records' : 'Created empty return for '+result.plan_id);
