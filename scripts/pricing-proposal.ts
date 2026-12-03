import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { buildPricingProposal } from "../lib/pricing/proposal.ts";
import type { PricingInput, PricingOptions } from "../lib/pricing/contracts.ts";

const [inputFile, outputFile, optionsFile, ...extra] = process.argv.slice(2);
if (!inputFile || !outputFile || extra.length) throw new Error("Usage: node scripts/pricing-proposal.ts INPUT.json OUTPUT.json [OPTIONS.json]");
if ([inputFile, optionsFile].some(file => file && resolve(file) === resolve(outputFile))) throw new Error("Use a separate output file.");
const input = JSON.parse(await readFile(inputFile, "utf8")) as PricingInput;
const options = optionsFile ? JSON.parse(await readFile(optionsFile, "utf8")) as PricingOptions : {};
const proposal = buildPricingProposal(input, options);
const temporary = outputFile + "." + randomUUID() + ".tmp";
try {
  await writeFile(temporary, JSON.stringify(proposal, null, 2) + "\n", { flag: "wx" });
  await rename(temporary, outputFile);
} finally {
  await rm(temporary, { force: true });
}
console.log(proposal.status + " · " + proposal.recommendation.strategy + " · " +
  (proposal.recommendation.price === null ? "price pending" : proposal.recommendation.currency + " " + proposal.recommendation.price));
