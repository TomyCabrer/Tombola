import type { Json, MarketPrices, PricingInput, ValueMetric } from "./contracts.ts";

export const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
export const rows = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export const text = (value: unknown): string => typeof value === "string" ? value.trim() : "";
export const number = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

export function prices(value: unknown): MarketPrices | null {
  const v = object(value);
  const { count, min, median, max } = v;
  if (typeof count !== "number" || !Number.isInteger(count) || count < 2 ||
      number(min) === null || number(median) === null || number(max) === null ||
      (min as number) > (median as number) || (median as number) > (max as number)) return null;
  return { count, min: min as number, median: median as number, max: max as number };
}
export function json(value: unknown): Json {
  if (value === undefined) return null;
  return JSON.parse(JSON.stringify(value)) as Json;
}

export function readInput(input: PricingInput) {
  const profile = object(input.profile);
  const report = object(input.report);
  const decision = object(input.decision);
  const wrapped = profile.schema_version === "idea-profile/v1";
  if (wrapped ? profile.status !== "confirmed" || object(profile.confirmation).confirmed_by_user !== true
    : profile.confirmed_by_user !== true) throw new Error("Pricing requires an explicitly confirmed IdeaProfile.");
  if (!["build", "iterate"].includes(text(decision.decision))) throw new Error("Expected Block B build or iterate decision.");
  if (!decision.metrics || typeof decision.metrics !== "object") throw new Error("Expected Block B DecisionMetrics.");
  function field(key: string): unknown {
    if (!wrapped) return profile[key];
    const box = object(object(profile.fields)[key]);
    return box.status === "known" ? box.value : undefined;
  }
  const model = text(field(wrapped ? "business_model" : "business_model_guess"));
  const signal = text(field("pricing_signal"));
  return { profile, report, decision, metrics: object(decision.metrics), field, wrapped, model, signal };
}

export function metricFrom(model: string, signal: string): ValueMetric {
  const value = (model + " " + signal).toLowerCase()
    .replace(/\b(?:no|without)\s+per[- ](?:user|seat|employee)\s*(?:fees?|charges?|pricing)?/g, "");
  const found: ValueMetric[] = [];
  if (/\bper[- ](?:location|site|store|venue)\b/.test(value)) found.push("per_location_month");
  if (/\bper[- ](?:seat|user|employee)\b/.test(value)) found.push("per_seat_month");
  if (/\bper[- ]customer\b/.test(value)) found.push("per_customer_month");
  if (/\b(?:usage[- ]based|metered|per (?:request|token|minute|credit|api call))\b/.test(value)) found.push("per_usage");
  if (/\b(?:per transaction|per purchase|per visit|one[-_ ]time|one[- ]off)\b/.test(value)) found.push("per_transaction");
  if (!found.length && /\bflat\b/.test(value) && /\bmonth(?:ly)?\b/.test(value)) found.push("flat_monthly");
  if (found.length !== 1) return "unknown";
  const kind = found[0];
  if (kind.endsWith("_month") || kind === "flat_monthly") {
    if (!/\bmonth(?:ly)?\b/.test(value)) return "unknown";
  }
  return kind;
}
