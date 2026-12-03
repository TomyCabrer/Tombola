import { loadConfig } from "../src/config";
import { ResearchSession, createKeenable } from "../src/session";

/**
 * Live check of the Keenable layer, without any LLM: one search, then one
 * page read with a question. Uses KEENABLE_API_KEY if set, otherwise the
 * keyless endpoints.
 *
 *   npm run smoke:keenable
 */

try {
  process.loadEnvFile(".env");
} catch {
  // No .env file.
}

const config = loadConfig({ keenable: { budget: 3 } });
const session = new ResearchSession(createKeenable(), config.keenable);

const hits = await session.search("employee shift scheduling software for restaurants pricing");
console.log(`search: ${hits.length} results`);
for (const hit of hits.slice(0, 5)) console.log(`  ${hit.title}\n    ${hit.url}`);

const first = hits[0];
if (!first) throw new Error("Search returned no results.");

const [page] = await session.read([first.url], "What product or company is this page about? Answer in one sentence.");
console.log(`\nread: ${page?.url ?? page?.requestedUrl}`);
console.log(`  ${page?.error ? `error: ${page.error}` : page?.content}`);

console.log(
  `\nbudget: ${session.unitsUsed}/${session.budget} units used, ${session.ledger.size} URLs in the evidence ledger`,
);
console.log(`ledger has first result: ${session.ledger.has(first.url)}`);
