import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { PricingInput } from "../lib/pricing/contracts.ts";
import { buildPricingProposal } from "../lib/pricing/proposal.ts";
import { assertPricingProposal } from "../lib/pricing/validate.ts";
import { grossFor, margin, netOf } from "../lib/pricing/economics.ts";

const load = async (name: string) => JSON.parse(await readFile(new URL("../fixtures/pricing/" + name + ".json", import.meta.url), "utf8"));
const mutable = (value: PricingInput) => value as {
  profile: Record<string, any>; report: Record<string, any>; decision: Record<string, any>;
};

test("monthly location price, margin, audit refs and additive metrics match the fixture", async () => {
  const input = await load("location-saas");
  const p = buildPricingProposal(input);
  assert.deepEqual(p, await load("location-proposal"));
  assert.equal(p.status, "confident");
  assert.equal(p.recommendation.price, 19);
  assert.equal(p.recommendation.strategy, "penetration");
  assert.ok(p.recommendation.estimated_gross_margin_after_costs! > 0.7);
  assert.equal(p.economics.checkout_price_floor, 15.93);
  assert.equal(p.economics.market_context.estimated_target_segment_customers, 750);
  assert.equal(p.economics.market_context.bottom_up_market_floor, 216000);
  assert.equal(p.tiers.length, 1);
  assertPricingProposal(JSON.parse(JSON.stringify(p)));
  for (const id of p.recommendation.evidence_refs) assert.ok(p.evidence.some(e => e.id === id));
});

test("yearly opt-in keeps the same offering and covers twelve months with a single fee", async () => {
  const p = buildPricingProposal(await load("location-saas"), { yearly_enabled: true });
  assert.equal(p.tiers.length, 2);
  assert.equal(p.tiers[1].price, 193.8);
  assert.ok(p.tiers[1].price < 19 * 12);
  assert.ok(netOf(p.tiers[1].price, 0.255, 0.039, 0.4) >= 3.5 / 0.3 * 12);
  assert.deepEqual(p.tiers[1].features, p.tiers[0].features);
  assert.equal(p.tiers[1].estimated_gross_margin_after_costs, margin(193.8, 42, 0.255, 0.039, 0.4));
});

test("extreme annual discounts and low founder prices are constrained by the real checkout floor", async () => {
  const input = mutable(await load("location-saas"));
  input.decision.metrics.founder_price = 1;
  input.decision.metrics.price_floor = 11.66;
  const p = buildPricingProposal(input, { yearly_enabled: true, yearly_discount: 0.99 });
  assert.equal(p.recommendation.price, 15.93);
  assert.ok(p.recommendation.rule_ids.includes("floor.raise_candidate"));
  for (const t of p.tiers) {
    assert.ok(t.estimated_gross_margin_after_costs! >= 0.7);
  }
  assert.ok(Math.abs(grossFor(netOf(20, 0.255, 0.039, 0.4), 0.255, 0.039, 0.4) - 20) < 1e-10);
});

test("sourced scenarios supply customer bills; per-seat economics divide by an explicit team size", async () => {
  const input = mutable(await load("seat-saas"));
  input.decision.metrics.market_prices = { count: 2, min: 2, median: 3, max: 4 };
  const p = buildPricingProposal(input);
  assert.equal(p.economics.market_prices!.median, 36);
  assert.equal(p.economics.customers_to_billing_units, 10);
  assert.equal(p.recommendation.price, 5);
  assert.equal(p.status, "exploratory");
  assert.equal(p.recommendation.buyer_facing, false);
  assert.equal(p.economics.checkout_floor_per_billing_unit, 2.07);
  assert.ok(p.assumptions.some(a => a.includes("paid-seat")));
});

test("assumed teams and missing currencies cannot become confident sales prices", async () => {
  const input = mutable(await load("location-saas"));
  input.decision.metrics.price_scenarios.basis = "assumed";
  input.decision.metrics.price_scenarios.size_sources = [];
  let p = buildPricingProposal(input);
  assert.equal(p.economics.market_price_basis, "assumed_scenario");
  assert.equal(p.status, "exploratory");
  input.decision.metrics.currency = "GBP";
  p = buildPricingProposal(input);
  assert.equal(p.economics.currency, null);
  assert.equal(p.recommendation.price, null);
  assert.equal(p.tiers.length, 0);
});

test("usage and transactions cannot inherit a monthly price or annual tiers", async () => {
  for (const id of ["ai-usage", "service"]) {
    const p = buildPricingProposal(await load(id), { yearly_enabled: true });
    assert.equal(p.recommendation.price, null);
    assert.equal(p.tiers.length, 0);
    assert.ok(p.questions_for_founder.length);
    assert.equal(p.recommendation.buyer_facing, false);
  }
  assert.deepEqual(buildPricingProposal(await load("ai-usage")), await load("usage-proposal"));
});

test("legacy and wrapped intake remain usable, mixed units require Block B scenarios", async () => {
  const p = buildPricingProposal(await load("legacy"));
  assert.equal(p.economics.market_price_basis, "legacy_comparable");
  assert.equal(buildPricingProposal(await load("wrapped-intake")).recommendation.price, 19);
  const input = mutable(await load("legacy"));
  input.report.competitors[0].pricing.tiers[0].unit = "per user";
  const mixed = buildPricingProposal(input);
  assert.equal(mixed.economics.market_prices, null);
  assert.equal(mixed.status, "exploratory");
  assert.ok(mixed.recommendation.warnings.some(w => w.includes("billing unit")));
});

test("a negative research verdict keeps the latest research price as an unpublished validation candidate", async () => {
  const p = buildPricingProposal(await load("shiftswap-research"));
  assert.deepEqual(p, await load("shiftswap-proposal"));
  assert.equal(p.recommendation.price, 19);
  assert.equal(p.recommendation.buyer_facing, false);
  assert.ok(p.recommendation.rule_ids.includes("gate.build_not_approved"));
});

test("unknown costs preserve null margins even when a market anchor exists", async () => {
  const input = mutable(await load("location-saas"));
  input.decision.metrics.unit_cost = null;
  input.decision.metrics.price_floor = null;
  const p = buildPricingProposal(input, { yearly_enabled: true });
  assert.equal(p.economics.net_price_floor, null);
  assert.equal(p.recommendation.estimated_gross_margin_after_costs, null);
  assert.equal(p.recommendation.buyer_facing, false);
  assert.equal(p.tiers.length, 1);
});

test("no fabricated default price appears when founder, comparable market and cost are absent", async () => {
  const input = mutable(await load("location-saas"));
  Object.assign(input.decision.metrics, { unit_cost: null, price_floor: null, founder_price: null, suggested_price: null,
    market_prices: null, price_scenarios: null });
  const p = buildPricingProposal(input);
  assert.equal(p.recommendation.price, null);
  assert.equal(p.status, "insufficient_evidence");
  assert.equal(p.tiers.length, 0);
});

test("cost-only floor and research suggestions keep their limited evidential role", async () => {
  const input = mutable(await load("location-saas"));
  Object.assign(input.decision.metrics, { founder_price: null, suggested_price: null, market_prices: null, price_scenarios: null });
  let p = buildPricingProposal(input);
  assert.equal(p.recommendation.strategy, "cost_plus");
  assert.equal(p.status, "exploratory");
  input.decision.metrics.suggested_price = 15;
  p = buildPricingProposal(input);
  assert.equal(p.economics.suggested_price_from_research, 15);
  assert.equal(p.recommendation.price, null);
});

test("pricing conflicts, low confidence and unresolved economic gaps prohibit publication", async () => {
  for (const change of [
    (i: ReturnType<typeof mutable>) => i.report.conflicts.push({ claim: "price contradiction", sources: [] }),
    (i: ReturnType<typeof mutable>) => i.decision.confidence = "low",
    (i: ReturnType<typeof mutable>) => i.decision.gaps.push({ dimension: "unit_economics", fact: "unknown cost", question: "What are usage costs?" }),
  ]) {
    const i = mutable(await load("location-saas"));
    change(i);
    const p = buildPricingProposal(i);
    assert.equal(p.recommendation.buyer_facing, false);
    assert.equal(p.status, "exploratory");
  }
});

test("policy validation, unconfirmed profiles and malformed output fail explicitly", async () => {
  const i = mutable(await load("location-saas"));
  for (const options of [{ target_margin: 1 }, { fee_rate: 1 }, { tax_rate: -1 }, { fixed_fee: NaN }, { yearly_discount: 1 }]) {
    assert.throws(() => buildPricingProposal(i, options));
  }
  i.profile.confirmed_by_user = false;
  assert.throws(() => buildPricingProposal(i), /confirmed/);
  const p = await load("location-proposal");
  p.recommendation.price = NaN;
  assert.throws(() => assertPricingProposal(p));
  const q = await load("location-proposal");
  q.recommendation.evidence_refs.push("absent");
  assert.throws(() => assertPricingProposal(q), /reference/);
});

test("the generator is pure and outputs remain stable", async () => {
  const i = await load("location-saas");
  const original = JSON.stringify(i);
  const p = buildPricingProposal(i);
  assert.equal(JSON.stringify(i), original);
  assert.deepEqual(p, buildPricingProposal(i));
});

test("the market median, premium founder price and more costly service follow explicit strategies", async () => {
  const i = mutable(await load("location-saas"));
  i.decision.metrics.founder_price = null;
  let p = buildPricingProposal(i);
  assert.equal(p.recommendation.strategy, "market_match");
  assert.equal(p.recommendation.price, 36);
  i.decision.metrics.founder_price = 50;
  assert.equal(buildPricingProposal(i).recommendation.strategy, "premium");
  i.decision.metrics.unit_cost = 20;
  p = buildPricingProposal(i);
  assert.equal(p.recommendation.strategy, "cost_plus");
  assert.equal(p.recommendation.buyer_facing, false);
  assert.ok(p.recommendation.price! > 80);
});

test("incompatible scenario currency is withheld; annual opt-in never becomes an extra feature plan", async () => {
  const i = mutable(await load("location-saas"));
  i.decision.metrics.price_scenarios.currency = "USD";
  const p = buildPricingProposal(i, { yearly_enabled: true });
  assert.equal(p.economics.market_prices, null);
  assert.equal(p.status, "exploratory");
  assert.ok(p.tiers.every(t => !t.features.length));
});

test("net price anchors are grossed up once and match the existing app floor policy", async () => {
  const input = await load("location-saas");
  const p = buildPricingProposal(input, { price_basis: "net_revenue" });
  assert.ok(p.recommendation.price! > 19);
  assert.ok(netOf(p.recommendation.price!, 0.255, 0.039, 0.4) >= 19);
  const old = buildPricingProposal(input);
  assert.equal(old.recommendation.price, 19);
});

test("missing and conflicting billing metrics stay explicit and never inherit competitor terminology", async () => {
  const i = mutable(await load("location-saas"));
  i.profile.business_model_guess = "A subscription for everyone";
  assert.equal(buildPricingProposal(i).value_metric.kind, "unknown");
  i.profile.business_model_guess = "Monthly per location plus per seat";
  const p = buildPricingProposal(i);
  assert.equal(p.recommendation.price, null);
  assert.ok(p.questions_for_founder.length);
});

test("landing adapter maps billing periods and holds back exploratory proposals", async () => {
  const { landingPricing } = await import("../lib/pricing/landing.ts");
  const input = mutable(await load("location-saas"));
  const p = buildPricingProposal(input, { yearly_enabled: true });
  const result = landingPricing(p);
  assert.equal(result.currency, "EUR");
  assert.equal(result.tiers.length, 2);
  assert.equal(result.tiers[1].billing_period, "yearly");
  input.decision.metrics.unit_cost = null;
  assert.throws(() => landingPricing(buildPricingProposal(input)), /validation/);
  const tampered = buildPricingProposal(await load("location-saas"));
  tampered.recommendation.estimated_gross_margin_after_costs = 0.99;
  assert.throws(() => assertPricingProposal(tampered), /margin/);
});

test("a monthly price exactly at a fee-free floor leaves no annual discount", async () => {
  const input = mutable(await load("location-saas"));
  input.decision.metrics.unit_cost = 3;
  input.decision.metrics.founder_price = 10;
  const p = buildPricingProposal(input, { yearly_enabled: true, fixed_fee: 0, tax_rate: 0, fee_rate: 0 });
  assert.equal(p.recommendation.price, 10);
  assert.equal(p.tiers.length, 1);
  assert.ok(p.recommendation.warnings.some(w => w.includes("no discount")));
});
