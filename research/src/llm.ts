import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";
import type { Effort } from "./config";

/**
 * The Claude calls shared by the LLM steps. Swapping the model provider means
 * changing this file and the tool loop in `research.ts`; nothing else imports
 * the Anthropic SDK.
 */

/**
 * Server-side fallback: if the model declines a request for policy reasons,
 * the API re-runs it on the model's default fallback instead of failing.
 */
export const FALLBACK_BETA = "server-side-fallback-2026-07-01";

export type Step = "plan" | "research" | "report" | "decision" | "operate";

/** The model (and its fallback) declined the request. */
export class LlmRefusalError extends Error {
  constructor(step: Step, category: string | null | undefined) {
    super(`The model declined the ${step} step${category ? ` (category: ${category})` : ""}.`);
    this.name = "LlmRefusalError";
  }
}

/** The model answered, but not with usable output. */
export class LlmOutputError extends Error {
  constructor(step: Step, reason: string) {
    super(`The ${step} step returned no usable output: ${reason}.`);
    this.name = "LlmOutputError";
  }
}

export interface StepUsage {
  requests: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  /** Rough cost at list prices, or null for a model whose prices are not in the table below. */
  estimated_usd: number | null;
}

export interface LlmUsage extends StepUsage {
  /** The same counts for each step that ran, so it shows where the cost goes. */
  by_step?: Partial<Record<Step, StepUsage>>;
}

/** US dollars per million tokens: input, output, cached input read. A cache write costs 1.25 times input. */
const PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
};

/** Adds up what the API reports for every request made through one client. */
type Counts = Omit<StepUsage, "estimated_usd">;
const noCounts = (): Counts => ({ requests: 0, input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });

export class UsageMeter {
  private totals = noCounts();
  private steps = new Map<Step, Counts>();

  add(usage: Anthropic.Beta.BetaUsage, step?: Step): void {
    const targets = [this.totals];
    if (step) {
      if (!this.steps.has(step)) this.steps.set(step, noCounts());
      targets.push(this.steps.get(step)!);
    }
    for (const t of targets) {
      t.requests += 1;
      t.input_tokens += usage.input_tokens;
      t.output_tokens += usage.output_tokens;
      t.cache_read_input_tokens += usage.cache_read_input_tokens ?? 0;
      t.cache_creation_input_tokens += usage.cache_creation_input_tokens ?? 0;
    }
  }

  summary(model: string): LlmUsage {
    const price = PRICES[model];
    const priced = (t: Counts): StepUsage => {
      const usd = price
        ? (t.input_tokens * price.input +
            t.cache_creation_input_tokens * price.input * 1.25 +
            t.cache_read_input_tokens * price.cacheRead +
            t.output_tokens * price.output) /
          1_000_000
        : null;
      return { ...t, estimated_usd: usd === null ? null : Math.round(usd * 100) / 100 };
    };
    const by_step: Partial<Record<Step, StepUsage>> = {};
    for (const [step, counts] of this.steps) by_step[step] = priced(counts);
    return { ...priced(this.totals), ...(this.steps.size > 0 ? { by_step } : {}) };
  }
}

const meters = new WeakMap<Anthropic, UsageMeter>();

/** Starts metering `client`: every LLM step that uses it reports its token usage to the returned meter. */
export function meterUsage(client: Anthropic): UsageMeter {
  const meter = meters.get(client) ?? new UsageMeter();
  meters.set(client, meter);
  return meter;
}

export function recordUsage(client: Anthropic, message: Anthropic.Beta.BetaMessage, step?: Step): void {
  meters.get(client)?.add(message.usage, step);
}

/** Reads credentials from the environment (`ANTHROPIC_API_KEY`). */
export function createAnthropic(): Anthropic {
  return new Anthropic();
}

export function assertNotRefused(message: Anthropic.Beta.BetaMessage, step: Step): void {
  if (message.stop_reason === "refusal") throw new LlmRefusalError(step, message.stop_details?.category);
}

export function textOf(message: Anthropic.Beta.BetaMessage): string {
  return message.content
    .filter((block): block is Anthropic.Beta.BetaTextBlock => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();
}

/** One request whose answer must match `schema`. */
export async function structuredCall<Schema extends z.ZodType>(
  client: Anthropic,
  args: { step: Step; model: string; effort: Effort; system: string; user: string; schema: Schema },
): Promise<z.infer<Schema>> {
  const message = await client.beta.messages.parse({
    model: args.model,
    max_tokens: 16000,
    betas: [FALLBACK_BETA],
    fallbacks: "default",
    output_config: { effort: args.effort, format: betaZodOutputFormat(args.schema) },
    system: args.system,
    messages: [{ role: "user", content: args.user }],
  });
  recordUsage(client, message, args.step);
  assertNotRefused(message, args.step);
  if (message.stop_reason === "max_tokens") throw new LlmOutputError(args.step, "the answer was cut off at max_tokens");
  if (message.parsed_output === null) throw new LlmOutputError(args.step, "the answer did not match the schema");
  return message.parsed_output;
}

/** Pretty JSON for prompts. Key order follows the object, so the same input gives the same prompt. */
export function asJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
}
