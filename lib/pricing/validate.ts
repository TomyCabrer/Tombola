import { readFileSync } from "node:fs";
import type { PricingProposal } from "./contracts.ts";
import { margin, netOf } from "./economics.ts";
import { object, rows } from "./input.ts";

const schema = JSON.parse(readFileSync(new URL("./pricing-proposal.schema.json", import.meta.url), "utf8"));

/** Implements the keywords in the shipped schema; consumers can use any draft 2020-12 validator. */
function visit(rule: Record<string, unknown>, value: unknown, path: string): void {
  const fail = (): never => { throw new Error("Invalid PricingProposal at " + path); };
  if (typeof rule.$ref === "string") {
    return visit(schema.$defs[rule.$ref.split("/").at(-1)!], value, path);
  }
  if (Array.isArray(rule.anyOf)) {
    for (const candidate of rule.anyOf) {
      try { visit(object(candidate), value, path); return; } catch { /* try next schema */ }
    }
    fail();
  }
  if (Array.isArray(rule.enum) && !rule.enum.includes(value)) fail();
  if (rule.type === "null" && value !== null) fail();
  if (rule.type === "boolean" && typeof value !== "boolean") fail();
  if (rule.type === "string" && typeof value !== "string") fail();
  if (rule.type === "number" || rule.type === "integer") {
    if (typeof value !== "number" || !Number.isFinite(value) ||
        rule.type === "integer" && !Number.isInteger(value)) fail();
    const n = value as number;
    if (typeof rule.minimum === "number" && n < rule.minimum ||
        typeof rule.maximum === "number" && n > rule.maximum ||
        typeof rule.exclusiveMaximum === "number" && n >= rule.exclusiveMaximum) fail();
  }
  if (rule.type === "array") {
    if (!Array.isArray(value)) fail();
    rows(value).forEach((item, i) => visit(object(rule.items), item, path + "/" + i));
  }
  if (rule.type === "object") {
    if (value === null || typeof value !== "object" || Array.isArray(value)) fail();
    const data = object(value);
    const properties = object(rule.properties);
    for (const k of rows(rule.required)) if (!Object.hasOwn(data, String(k))) fail();
    for (const [k, item] of Object.entries(data)) {
      if (Object.hasOwn(properties, k)) visit(object(properties[k]), item, path + "/" + k);
      else if (rule.additionalProperties === false) fail();
      else if (rule.additionalProperties && typeof rule.additionalProperties === "object") {
        visit(object(rule.additionalProperties), item, path + "/" + k);
      }
    }
  }
}

export function assertPricingProposal(input: unknown): asserts input is PricingProposal {
  visit(schema, input, "");
  const p = input as PricingProposal;
  const ids = new Set(p.evidence.map(e => e.id));
  if (ids.size !== p.evidence.length) throw new Error("Duplicate evidence ID.");
  function references(value: unknown): void {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) { value.forEach(references); return; }
    for (const [key, child] of Object.entries(value)) {
      if (key === "evidence_refs" && (!Array.isArray(child) || child.some(id => !ids.has(id)))) {
        throw new Error("Unresolved evidence reference.");
      }
      references(child);
    }
  }
  references(p);
  const { economics: e, recommendation: r } = p;
  if (r.buyer_facing && (p.status !== "confident" || r.price === null || r.currency === null ||
      e.checkout_floor_per_billing_unit === null)) throw new Error("Buyer-facing price lacks complete constraints.");
  if (r.buyer_facing && (e.unit_cost_per_customer_month === null || e.market_prices === null ||
      e.market_price_basis === "assumed_scenario" || r.rule_ids.includes("gate.build_not_approved"))) {
    throw new Error("Buyer-facing price has unresolved evidence.");
  }
  for (const candidate of [r, ...p.alternatives]) {
    const units = e.customers_to_billing_units;
    if (candidate.price !== null && units !== null && e.unit_cost_per_customer_month !== null) {
      const expected = margin(candidate.price, e.unit_cost_per_customer_month / units, e.tax_rate, e.fee_rate, e.fixed_fee);
      if (expected !== candidate.estimated_gross_margin_after_costs) throw new Error("Candidate margin mismatch.");
    }
  }
  if (p.status === "confident" && !r.buyer_facing) throw new Error("Confident proposal must carry a buyer-facing price.");
  if (r.price === null && p.tiers.length) throw new Error("Tiers require a recommendation price.");
  if (p.tiers.filter(t => t.is_featured).length !== (p.tiers.length ? 1 : 0)) throw new Error("Choose one featured tier.");
  for (const c of [r, ...p.alternatives]) {
    if (c.price !== null && c.currency !== e.currency) throw new Error("Candidate currency mismatch.");
    if (c.price !== null && e.checkout_floor_per_billing_unit !== null && c.price + 1e-8 < e.checkout_floor_per_billing_unit) {
      throw new Error("Candidate below checkout floor.");
    }
  }
  for (const tier of p.tiers) {
    if (tier.currency !== e.currency) throw new Error("Tier currency mismatch.");
    const months = tier.billing_period === "yearly" ? 12 : 1;
    const units = e.customers_to_billing_units;
    if (e.net_price_floor !== null && units !== null &&
        netOf(tier.price, e.tax_rate, e.fee_rate, e.fixed_fee) + 1e-8 < e.net_price_floor / units * months) {
      throw new Error("Tier below net floor.");
    }
    if (e.unit_cost_per_customer_month !== null && units !== null) {
      const expected = margin(tier.price, e.unit_cost_per_customer_month / units * months, e.tax_rate, e.fee_rate, e.fixed_fee);
      if (expected !== tier.estimated_gross_margin_after_costs) throw new Error("Tier margin mismatch.");
    }
  }
}
