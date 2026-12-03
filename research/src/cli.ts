import Anthropic from "@anthropic-ai/sdk";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { ZodError } from "zod";
import {
  CLASS_LABEL,
  DIMENSIONS,
  EmptyIdeaError,
  IntakePlanError,
  LlmOutputError,
  LlmRefusalError,
  NotConfirmedError,
  runBlockB,
  sendToBlockC,
  STAGES,
  type BlockBOptions,
  type ResearchEvent,
} from "./index";

/**
 * Runs block B on an idea profile JSON file: the flat shape of README §5 or
 * block A's `idea-profile/v1`.
 *
 *   npm run research -- fixtures/idea-profile.json --out out/round1.json
 *   npm run research -- fixtures/idea-profile-v1.json --plan fixtures/keenable-input.json --out out/round1.json
 *   npm run research -- profile-v2.json --previous out/round1.json
 *   npm run research -- fixtures/idea-profile.json --depth deep --out out/full.json
 *
 * The research stops after the scout stage unless --depth (or RESEARCH_DEPTH) says otherwise.
 *
 * Progress goes to stderr; the result goes to stdout, or to --out.
 */

try {
  process.loadEnvFile(".env");
} catch {
  // No .env file: credentials come from the environment.
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string" },
    previous: { type: "string" },
    plan: { type: "string" },
    round: { type: "string" },
    handoff: { type: "string" },
    depth: { type: "string" },
  },
});

const profilePath = positionals[0];
if (!profilePath) {
  console.error(
    "Usage: npm run research -- <idea-profile.json> [--out result.json] [--previous earlier-result.json]\n" +
      "         [--plan keenable-input.json] [--round N] [--depth scout|validate|deep]\n" +
      "         [--handoff http://localhost:3000/api/generate-landing]",
  );
  process.exit(2);
}
const depth = values.depth === undefined ? undefined : STAGES.find((stage) => stage === values.depth?.trim().toLowerCase());
if (values.depth !== undefined && !depth) {
  console.error(`--depth takes one of: ${STAGES.join(", ")}.`);
  process.exit(2);
}
const round = values.round === undefined ? undefined : Number(values.round);
if (round !== undefined && !(Number.isInteger(round) && round >= 1)) {
  console.error("--round takes a whole number from 1.");
  process.exit(2);
}

function progress(event: ResearchEvent): void {
  switch (event.type) {
    case "step":
      console.error(`\n== ${event.step}`);
      break;
    case "stage":
      if (event.result) {
        const { units_used, records, turns, stop_reason } = event.result;
        console.error(`   ${event.stage} done: ${units_used} of ${event.units} units, ${records} records, ${turns} turns${stop_reason && stop_reason !== "end_turn" ? ` (stopped: ${stop_reason})` : ""}`);
        break;
      }
      console.error(
        `\n-- ${event.stage}${event.pass && event.pass > 1 ? `, pass ${event.pass}` : ""}: up to ${event.units} units` +
          (event.open && event.open.length > 0 ? `, open: ${event.open.map((c) => CLASS_LABEL[c]).join(", ")}` : ""),
      );
      break;
    case "search": {
      // What the search is for, and "program" when code made it from the plan instead of the model.
      const tag = event.family ? ` [${CLASS_LABEL[event.family]}${event.by === "program" ? ", program" : ""}]` : "";
      const fresh = event.new_urls === undefined || event.cached ? "" : `, ${event.new_urls} new`;
      console.error(`  search${event.cached ? " (cached)" : ""}${tag}: ${event.query} -> ${event.results} results${fresh}`);
      break;
    }
    case "read":
      console.error(`  read ${event.urls.length} page(s): ${event.question.slice(0, 80)}`);
      break;
    case "record":
      console.error(`  + ${event.kind}: ${event.label.slice(0, 100)}`);
      break;
    case "rejected":
      console.error(`  x rejected ${event.kind}: ${event.label.slice(0, 70)}\n      ${event.reason.slice(0, 220)}`);
      break;
    case "unsupported_answer":
      console.error(`  ! reader answer not matching page ${event.url.slice(0, 70)}: ${event.missing.join("; ").slice(0, 140)}`);
      break;
    case "budget":
    case "handoff":
      break;
  }
}

try {
  const profile: unknown = JSON.parse(readFileSync(profilePath, "utf8"));
  const options: BlockBOptions = { onEvent: progress };
  if (values.previous) {
    const earlier = JSON.parse(readFileSync(values.previous, "utf8")) as NonNullable<BlockBOptions["previous"]>;
    options.previous = { report: earlier.report, ...(earlier.decision ? { decision: earlier.decision } : {}) };
  }
  if (values.plan) options.researchInput = JSON.parse(readFileSync(values.plan, "utf8"));
  if (round !== undefined) options.round = round;
  if (depth) options.config = { keenable: { depth } };

  const result = await runBlockB(profile, options);

  const json = JSON.stringify(result, null, 2);
  if (values.out) {
    mkdirSync(dirname(values.out), { recursive: true });
    writeFileSync(values.out, json);
    console.error(`\nWrote ${values.out}`);
  } else {
    console.log(json);
  }

  const { decision, report, trace } = result;
  if (report.evidence_coverage) {
    console.error("\nEvidence, by kind:");
    for (const c of report.evidence_coverage.classes) {
      if (c.status === "not_applicable") continue;
      console.error(`  ${CLASS_LABEL[c.evidence_class].padEnd(20)} ${(c.level === "unknown" ? "none" : c.level).padEnd(7)} ${c.status.padEnd(14)} ${c.note}`);
    }
    console.error(`  research stopped: ${report.evidence_coverage.stop_reason} (stages: ${report.evidence_coverage.stages.join(", ")})`);
  }
  if (report.claims && report.claims.length > 0) {
    console.error("\nClaims:");
    for (const claim of report.claims) console.error(`  ${claim.id} ${claim.status.padEnd(16)} ${claim.claim.slice(0, 110)}`);
  }
  console.error("");
  for (const dimension of DIMENSIONS) console.error(`  ${dimension.padEnd(19)} ${decision.checks[dimension]}`);
  for (const flag of decision.flags) {
    console.error(`  [${flag.kind}${flag.fixable ? ", fixable" : ""}] ${flag.reason}\n      advice: ${flag.advice}`);
  }
  console.error(
    `\nVerdict: ${decision.level}, passed ${decision.score.passed} of ${decision.score.total} checks` +
      ` -> ${decision.decision}${decision.iterate_reason ? ` (${decision.iterate_reason})` : ""}` +
      (decision.confidence ? ` | confidence ${decision.confidence}` : "") +
      ` | coverage ${report.coverage_met ? "met" : `not met: ${report.coverage.gaps.join("; ")}`}` +
      ` | Keenable ${trace.keenable.units_used}/${trace.keenable.budget} units (${trace.keenable.requests} requests)` +
      ` | checks: ${trace.checks.records_accepted} records accepted, ${trace.checks.records_rejected.length} rejected,` +
      ` ${trace.checks.answers_not_matching_page.length} reader answers not matching their page` +
      ` | LLM ${trace.llm.requests} requests, ${Math.round((trace.llm.input_tokens + trace.llm.cache_read_input_tokens + trace.llm.cache_creation_input_tokens) / 1000)}k in / ${Math.round(trace.llm.output_tokens / 1000)}k out` +
      (trace.llm.estimated_usd === null ? "" : `, about $${trace.llm.estimated_usd.toFixed(2)}`) +
      (trace.llm.by_step
        ? ` (${Object.entries(trace.llm.by_step)
            .map(([step, use]) => `${step} ${use.estimated_usd === null ? `${use.requests} requests` : `$${use.estimated_usd.toFixed(2)}`}`)
            .join(", ")})`
        : ""),
  );

  // Block C takes a "build" verdict and answers with the landing page it made.
  const blockC = values.handoff ?? process.env.BLOCK_C_URL;
  if (blockC && decision.decision === "build") {
    try {
      const landing = await sendToBlockC(result, { url: blockC });
      if (landing) console.error(`\nHanded to block C. Landing page: ${landing.landing_url}${landing.claim_url ? `\nClaim the Creem store: ${landing.claim_url}` : ""}`);
    } catch (error) {
      console.error(`\nThe result is saved, but the hand-off to block C failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
  } else if (blockC) {
    console.error(`\nNot handed to block C: that is only for a "build" verdict, and this one goes back to the founder.`);
  }
} catch (error) {
  if (error instanceof NotConfirmedError || error instanceof EmptyIdeaError || error instanceof IntakePlanError) {
    console.error(error.message);
  } else if (error instanceof ZodError) {
    console.error(`The idea profile does not match the contract:\n${error.message}`);
  } else if (error instanceof LlmRefusalError || error instanceof LlmOutputError) {
    console.error(error.message);
  } else if (error instanceof Anthropic.AuthenticationError) {
    console.error("Anthropic rejected the credentials. Set ANTHROPIC_API_KEY in research/.env.");
  } else if (error instanceof Anthropic.RateLimitError) {
    console.error("Anthropic rate limit reached after retries. Wait and run again.");
  } else if (error instanceof Anthropic.APIConnectionError) {
    console.error(`Could not reach the Anthropic API: ${error.message}`);
  } else if (error instanceof Anthropic.APIError) {
    console.error(`Anthropic API error ${error.status}: ${error.message}`);
  } else {
    throw error;
  }
  process.exit(1);
}
