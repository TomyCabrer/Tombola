#!/usr/bin/env tsx
import { readFileSync } from "node:fs";
import { DEFAULT_BLOCK_C_URL, HandoffError, sendToBlockC, type BlockCPayload } from "./handoff";

/**
 * Posts a saved block B result to block C, the way the server and `--handoff`
 * do at the end of a run. For trying block C without researching again.
 *
 *   npm run handoff -- out/run1.json
 *   npm run handoff -- out/run1.json http://localhost:3000/api/generate-landing
 *
 * Only a "build" verdict is sent. The address is the second argument, or
 * BLOCK_C_URL, or block C's default on localhost:3000.
 */

try {
  process.loadEnvFile(".env");
} catch {
  // No .env file: the address comes from the argument or the default.
}

const [file, address] = process.argv.slice(2);
if (!file) {
  console.error("Usage: npm run handoff -- <result.json> [http://localhost:3000/api/generate-landing]");
  process.exit(2);
}

try {
  const result = JSON.parse(readFileSync(file, "utf8")) as BlockCPayload;
  if (!result?.profile || !result.decision) throw new HandoffError(`${file} is not a block B result: it has no profile or no decision.`);
  const url = address ?? process.env.BLOCK_C_URL ?? DEFAULT_BLOCK_C_URL;
  const landing = await sendToBlockC(result, { url });
  if (!landing) {
    console.error(`Not sent: the verdict in ${file} is "${result.decision.level ?? result.decision.decision}", and only a "build" verdict is handed to block C.`);
    process.exit(1);
  }
  console.error(`Handed to block C at ${url}`);
  if (landing.claim_url) console.error(`Claim the Creem store: ${landing.claim_url}`);
  console.log(landing.landing_url);
} catch (error) {
  console.error(error instanceof HandoffError || error instanceof SyntaxError ? error.message : error);
  process.exit(1);
}
