import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { BILLING_PERIODS } from "../contracts";
import { structuredCall } from "../llm";
import { cleanMarkdown, extractPricePassages, mentionsNumber } from "../prices";
import type { TierReading } from "./contracts";

/**
 * Reading plans off a pricing page.
 *
 * A live page is read by Keenable's typed fetch (`schema`), a past copy by one
 * LLM call over the page's price passages. Either way the answer is only an
 * answer: a plan is kept as verified only when its price figure is in the
 * page's own text (README: every external fact is checked against its page).
 */

/** What Keenable's typed read is asked to fill in. */
export const PRICE_PAGE_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    plans: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          price: { type: ["number", "null"] },
          currency: { type: ["string", "null"] },
          billing_period: { type: "string", enum: [...BILLING_PERIODS] },
          unit: { type: ["string", "null"] },
        },
        required: ["name", "price", "currency", "billing_period", "unit"],
      },
    },
  },
  required: ["plans"],
};

/**
 * The same schema in the form Keenable Monitors take: one type per field, with `nullable: true` where the typed
 * read writes `["number", "null"]`.
 */
export const PRICE_PAGE_MONITOR_SCHEMA: Record<string, unknown> = (function nullable(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(nullable);
  if (!node || typeof node !== "object") return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) out[key] = nullable(value);
  if (Array.isArray(out.type)) {
    const types = (out.type as string[]).filter((type) => type !== "null");
    if (types.length !== (out.type as string[]).length) out.nullable = true;
    out.type = types[0];
  }
  return out;
})(PRICE_PAGE_SCHEMA) as Record<string, unknown>;

export const PRICE_PAGE_PROMPT =
  "List every plan on this pricing page. For each: its name as the page writes it, its price as a number (the price for " +
  "monthly billing when the page shows both monthly and annual billing; null when the page gives no number), the ISO currency code, " +
  "the billing period, and what the price is per (per user, per location, per account). Do not work out or convert any number.";

const PlanSchema = z.object({
  name: z.string().min(1),
  price: z.number().nullable(),
  currency: z.string().nullable(),
  billing_period: z.enum(BILLING_PERIODS).catch("unknown"),
  unit: z.string().nullable().catch(null),
});
const PlansSchema = z.object({ plans: z.array(z.unknown()) });

const SYMBOLS: Record<string, string> = { "€": "EUR", $: "USD", "£": "GBP", kr: "SEK", "¥": "JPY" };
const FREE = /\bfree\b|gratis|kostenlos|ilmainen|gratuit|[€$£]\s?0\b|\b0\s?[€$£]/i;

function currencyCode(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return (SYMBOLS[trimmed] ?? SYMBOLS[trimmed.toLowerCase()] ?? trimmed.toUpperCase()) || null;
}

/**
 * Turns a typed answer into plan readings. A plan whose price figure is not in `pageText` is kept, so the
 * founder can see it, but marked unverified, which keeps it out of every comparison.
 */
export function toTierReadings(plans: unknown, pageText: string): TierReading[] {
  const parsed = PlansSchema.safeParse(plans);
  if (!parsed.success) return [];
  const text = cleanMarkdown(pageText);
  const readings: TierReading[] = [];
  for (const entry of parsed.data.plans) {
    const plan = PlanSchema.safeParse(entry);
    if (!plan.success) continue;
    const { name, price, billing_period, unit } = plan.data;
    const verified = price === null ? false : price === 0 ? FREE.test(text) : mentionsNumber(text, price);
    readings.push({ name: name.trim(), price, currency: currencyCode(plan.data.currency), billing_period, unit, verified });
  }
  return readings;
}

/** Two readings show the same thing: the same plans at the same prices. */
export function sameTiers(a: TierReading[], b: TierReading[]): boolean {
  const key = (tiers: TierReading[]) =>
    tiers
      .map((tier) => `${tier.name.toLowerCase()}|${tier.price}|${tier.currency}|${tier.billing_period}|${tier.verified}`)
      .sort()
      .join("\n");
  return key(a) === key(b);
}

const SYSTEM =
  "You read the price passages of one copy of a company's pricing page and list its plans. Use only what the passages state. " +
  "Give each price as the page's number for monthly billing when both monthly and annual are shown; null when no number is given. " +
  "Never work out, convert or guess a number. If the passages show no plans, return an empty list.";

/** The plans on a past copy of a page (Keenable Time Machine returns text only), checked the same way as a live read. */
export async function extractPlans(client: Anthropic, model: string, pageText: string): Promise<TierReading[]> {
  const { text } = extractPricePassages(cleanMarkdown(pageText), 6000);
  if (!text.trim()) return [];
  const answer = await structuredCall(client, {
    step: "operate",
    model,
    effort: "low",
    system: SYSTEM,
    user: `Price passages of the page:\n\n${text}`,
    schema: z.object({ plans: z.array(PlanSchema) }),
  });
  return toTierReadings(answer, pageText);
}
