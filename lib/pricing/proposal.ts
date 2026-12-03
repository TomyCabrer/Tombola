import type { Candidate, Currency, Evidence, Json, PricingInput, PricingOptions, PricingProposal, Strategy, ValueMetric } from "./contracts.ts";
import { ceilMoney, grossFor, margin } from "./economics.ts";
import { json, metricFrom, number, object, prices, readInput, rows, text } from "./input.ts";
import { assertPricingProposal } from "./validate.ts";

const labels: Record<ValueMetric, string> = {
  per_location_month: "per location per month", per_seat_month: "per seat per month",
  per_customer_month: "per customer per month", flat_monthly: "per account per month",
  per_usage: "per usage unit to be confirmed", per_transaction: "per transaction to be confirmed",
  unknown: "Billing unit to be confirmed",
};
const defaults = { target_margin: 0.7, tax_rate: 0.255, fee_rate: 0.039, fixed_fee: 0.4,
  price_basis: "checkout_total" as const, yearly_enabled: false, yearly_discount: 0.15 };

export function buildPricingProposal(input: PricingInput, options: PricingOptions = {}): PricingProposal {
  if (Object.keys(options).some(k => !Object.hasOwn(defaults, k))) throw new Error("Unknown pricing policy option.");
  const config = { ...defaults, ...options };
  for (const k of ["target_margin", "tax_rate", "fee_rate", "fixed_fee", "yearly_discount"] as const) {
    if (number(config[k]) === null) throw new Error("Invalid pricing option " + k);
  }
  if (config.target_margin >= 1 || config.yearly_discount >= 1 ||
      1 / (1 + config.tax_rate) <= config.fee_rate ||
      !["checkout_total", "net_revenue"].includes(config.price_basis) ||
      typeof config.yearly_enabled !== "boolean") throw new Error("Invalid pricing policy.");
  const { report, decision, metrics, field, model, signal, wrapped } = readInput(input);
  const assumptions = [
    "Tax and fee inputs are planning assumptions inherited from the landing pricing policy. Verify them before publishing.",
    "Gross margin is (receipts after tax and payment fees minus service costs) divided by those receipts.",
    "A proposal requires founder approval before creating products or publishing a price.",
    config.price_basis === "checkout_total" ? "Founder and competitor price anchors are treated as checkout totals until tax inclusion is verified."
      : "Founder and competitor anchors are treated as net receipts and grossed up using the selected tax and fee scenario.",
  ];
  const missing: string[] = [];
  const questions: string[] = [];
  const warnings: string[] = [];
  const rules: string[] = [];
  const evidence: Evidence[] = [];
  function ref(path: string, note: string, url: string | null = null): string {
    const id = "e" + (evidence.length + 1);
    evidence.push({ id, input_path: path, note, source_url: url });
    return id;
  }
  const metricsRef = ref("/decision/metrics", "Block B computed metrics, including its selected currency and monthly cost basis.");
  const decisionRef = ref("/decision", "Research verdict and confidence metadata.");
  const modelPath = wrapped ? "/profile/fields/business_model" : "/profile/business_model_guess";
  const modelRef = ref(modelPath, "Founder-confirmed business model and pricing signal.");
  const kind = metricFrom(model, signal);
  const monthly = ["per_location_month", "per_seat_month", "per_customer_month", "flat_monthly"].includes(kind);
  if (kind === "unknown") {
    missing.push("An explicit billing unit and period.");
    questions.push("What exactly does one payment cover, and how often should the customer pay?");
  }
  const rawCurrency = text(metrics.currency).toUpperCase();
  const currency: Currency | null = rawCurrency === "EUR" || rawCurrency === "USD" ? rawCurrency : null;
  if (!currency) {
    missing.push("A supported EUR or USD currency with consistent cost and price inputs.");
    questions.push("Should checkout use EUR or USD, and can research provide costs and prices in that currency?");
  }
  const cost = number(metrics.unit_cost);
  const suppliedFloor = number(metrics.price_floor);
  // A rounded upstream floor must never lower a floor calculated from costs.
  const floor = cost === null ? suppliedFloor : Math.max(cost / (1 - config.target_margin), suppliedFloor ?? 0);
  const gross = (net: number): number => grossFor(net, config.tax_rate, config.fee_rate, config.fixed_fee);
  const checkoutFloor = currency && floor !== null ? ceilMoney(gross(floor)) : null;
  if (cost === null) {
    missing.push("Complete monthly service costs per customer.");
    questions.push("What does one paying customer cost to serve each month, including usage-dependent costs?");
  }
  if (floor !== null) rules.push("floor.preserve_upstream_and_target_margin");

  const scenario = object(metrics.price_scenarios);
  const sized = object(scenario.team_sizes);
  const sources = rows(scenario.size_sources).map(text).filter(v => URL.canParse(v) &&
    ["http:", "https:"].includes(new URL(v).protocol));
  const plans = rows(scenario.plans);
  const scenarioPrices = prices(scenario.typical);
  const sameCurrency = text(scenario.currency).toUpperCase() === rawCurrency;
  const scenarioSourced = scenario.basis === "sourced" && sources.length > 0;
  let market = prices(metrics.market_prices);
  let marketBasis: PricingProposal["economics"]["market_price_basis"] = market ? "legacy_comparable" : "unavailable";
  const scenarioPresent = Object.keys(scenario).length > 0;
  if (scenarioPresent) {
    market = sameCurrency ? scenarioPrices : null;
    marketBasis = market ? (scenarioSourced ? "sourced_scenario" : "assumed_scenario") : "unavailable";
    if (!sameCurrency) warnings.push("Scenario currency differs from DecisionMetrics currency; scenario prices were excluded.");
    if (!scenarioSourced) assumptions.push("Scenario team sizes have no complete sourced basis; any price anchored on them is exploratory.");
  }
  const competitors = rows(report.competitors).map(object);
  const reportSources = new Set<string>();
  for (const c of competitors) for (const url of rows(c.sources)) {
    if (typeof url === "string" && URL.canParse(url) && ["https:", "http:"].includes(new URL(url).protocol)) {
      reportSources.add(url);
    }
  }
  const priceRefs = [...reportSources].map(url => ref("/report/competitors", "Research competitor source. Comparability remains Block B's assessment.", url));
  for (const url of sources) ref("/decision/metrics/price_scenarios/size_sources", "Source cited by Block B for customer team size.", url);
  // Older summaries have no mapping of amounts to billing units. Reject a mixed-unit anchor
  // instead of trying to normalize competitor tiers again.
  if (!scenarioPresent && market) {
    const tiers = competitors.flatMap(c => rows(object(c.pricing).tiers).map(object))
      .filter(t => number(t.price) !== null && (number(t.price) ?? 0) > 0);
    const unitKinds = new Set(tiers.map(t => metricFrom("monthly per " + text(t.unit).replace(/^per\s+/i, ""), "")));
    if (!tiers.length || unitKinds.size !== 1 || !unitKinds.has(kind) ||
        tiers.some(t => !["monthly", "yearly"].includes(text(t.billing_period)))) {
      market = null; marketBasis = "unavailable";
      warnings.push("Legacy market summary lacks a single matching billing unit. Request Block B price scenarios.");
    }
  }
  if (market && priceRefs.length === 0) {
    market = null; marketBasis = "unavailable";
    warnings.push("Market price summary has no competitor source references.");
  }
  if (!market) missing.push("Comparable, source-linked market prices on the selected billing basis.");

  let units: number | null = monthly ? 1 : null;
  if (kind === "per_seat_month") {
    units = scenarioSourced && sameCurrency && (number(sized.typical) ?? 0) > 0 ? number(sized.typical) : null;
    if (units === null) {
      missing.push("A sourced typical number of paid seats per customer.");
      questions.push("How many paid seats will one customer actually have, and how does service cost scale with that count?");
    } else assumptions.push("The sourced typical team size is used as the paid-seat count. Verify paid seats and cost scaling with the founder.");
  } else if (monthly) {
    assumptions.push("One normalized customer-month represents one account, location or customer in the chosen billing unit.");
  }
  const unitFloor = units !== null && floor !== null && currency ? ceilMoney(gross(floor / units)) : null;
  const costPerUnit = units !== null && cost !== null ? cost / units : null;
  const founder = number(metrics.founder_price);
  const suggested = number(metrics.suggested_price);
  let anchor: number | null = null;
  let strategy: Strategy = "insufficient_evidence";
  const reasons: string[] = [];
  if (currency && monthly) {
    if (founder !== null && founder > 0) {
      anchor = founder;
      rules.push("anchor.founder");
      reasons.push("Start with the founder's price from Block B and apply the checkout floor.");
      strategy = "test_pricing";
    } else if (market && units !== null) {
      anchor = market.median / (marketBasis === "legacy_comparable" ? 1 : units);
      rules.push("anchor.market_median");
      reasons.push("Use the existing normalized market median on the selected billing basis.");
      strategy = "market_match";
    } else if (suggested !== null && suggested > 0) {
      // The upstream suggestion has an opaque basis. Surface it, then ask for comparable evidence.
      reasons.push("Research supplied a price suggestion. Its billing basis needs confirmation before use.");
      rules.push("anchor.suggestion_requires_basis");
    } else if (unitFloor !== null) {
      anchor = unitFloor;
      strategy = "cost_plus";
      rules.push("anchor.cost_floor");
      reasons.push("Only the calculated checkout floor supports a numerical test price.");
    }
  }
  if (kind === "per_usage" || kind === "per_transaction") {
    strategy = kind === "per_usage" ? "usage_based" : "test_pricing";
    missing.push("A price and cost measured per chargeable usage unit or transaction.");
    questions.push("What usage unit or transaction should be billed, and what are its variable cost and minimum charge?");
    warnings.push("Customer-month economics cannot set a usage or one-time price without a conversion basis.");
  }
  let price = anchor === null ? null : Math.max(1, ceilMoney(config.price_basis === "net_revenue" && strategy !== "cost_plus" ? gross(anchor) : anchor));
  if (anchor !== null && anchor < 1) rules.push("checkout.minimum_one_major_unit");
  if (price !== null && unitFloor !== null && price < unitFloor) {
    price = unitFloor;
    rules.push("floor.raise_candidate");
    reasons.push("Raise the candidate to cover the selected target margin after the tax and fee assumptions.");
  }
  const marketPerUnit = market && units !== null ? market.median / (marketBasis === "legacy_comparable" ? 1 : units) : null;
  const marketCheckout = marketPerUnit === null ? null : config.price_basis === "net_revenue" ? gross(marketPerUnit) : marketPerUnit;
  if (price !== null && marketCheckout !== null) {
    strategy = price < marketCheckout ? "penetration" : price > ceilMoney(marketCheckout) ? "premium" : "market_match";
    if (unitFloor !== null && unitFloor > marketCheckout) {
      strategy = "cost_plus";
      warnings.push("The required checkout floor exceeds the market median. Test willingness to pay or reduce costs.");
    }
    rules.push("strategy.compare_to_market");
  }
  if (suppliedFloor !== null && cost !== null && suppliedFloor > cost / (1 - config.target_margin) + 0.02) {
    assumptions.push("The higher upstream floor is retained even though it implies a different or stricter margin policy.");
  }
  const gaps = rows(decision.gaps).map(object);
  const confidenceLimited = decision.confidence === "low" ||
    rows(decision.insufficient_evidence).some(d => ["unit_economics", "willingness_to_pay"].includes(text(d))) ||
    gaps.some(g => ["unit_economics", "willingness_to_pay"].includes(text(g.dimension)));
  const buildApproved = decision.decision === "build" && (!decision.level || decision.level === "yes");
  if (!buildApproved) {
    warnings.push("Block B has not approved building. Any calculated price is a validation candidate.");
    rules.push("gate.build_not_approved");
  }
  if (rows(report.conflicts).length) warnings.push("Research reports conflicting evidence. Resolve pricing-related conflicts before publication.");
  for (const note of rows(metrics.prices_not_compared)) {
    const n = object(note);
    warnings.push("Excluded by Block B: " + text(n.competitor) + " / " + text(n.plan) + " — " + text(n.reason));
  }
  for (const note of rows(scenario.not_normalized)) {
    const n = object(note);
    warnings.push("Scenario exclusion: " + text(n.competitor) + " / " + text(n.plan) + " — " + text(n.reason));
  }
  const confident = price !== null && currency !== null && costPerUnit !== null && unitFloor !== null &&
    market !== null && marketBasis !== "assumed_scenario" && kind !== "per_seat_month" &&
    buildApproved && !confidenceLimited && object(decision.checks).willingness_to_pay === "pass" &&
    rows(report.conflicts).length === 0 && strategy !== "cost_plus";
  const status = price === null ? "insufficient_evidence" : confident ? "confident" : "exploratory";
  const refs = [metricsRef, decisionRef, modelRef, ...priceRefs];
  const recommendation: Candidate = {
    strategy, price, currency, billing_period: monthly ? "monthly" : kind === "per_usage" ? "usage" : kind === "per_transaction" ? "one_time" : null,
    buyer_facing: confident,
    estimated_gross_margin_after_costs: price !== null && costPerUnit !== null ? margin(price, costPerUnit, config.tax_rate, config.fee_rate, config.fixed_fee) : null,
    rule_ids: rules, reasons, warnings: [...new Set(warnings)], evidence_refs: refs,
  };
  if (!reasons.length) recommendation.reasons.push("The available evidence does not establish a supported checkout price.");
  const tiers: PricingProposal["tiers"] = [];
  if (price !== null && currency && monthly) {
    tiers.push({ name: "Monthly", price, currency, billing_period: "monthly", value_metric: kind,
      description: "Core offering billed " + labels[kind] + ".", features: [], is_featured: true,
      estimated_gross_margin_after_costs: recommendation.estimated_gross_margin_after_costs, evidence_refs: refs });
    if (config.yearly_enabled && costPerUnit !== null && floor !== null && units !== null) {
      const yearly = ceilMoney(Math.max(price * 12 * (1 - config.yearly_discount), gross(floor / units * 12)));
      if (yearly < price * 12) {
        tiers.push({ name: "Yearly", price: yearly, currency, billing_period: "yearly", value_metric: kind,
          description: "The same offering and billing unit, paid once for twelve months.", features: [],
          is_featured: false, estimated_gross_margin_after_costs: margin(yearly, costPerUnit * 12, config.tax_rate, config.fee_rate, config.fixed_fee),
          evidence_refs: refs });
        assumptions.push("Yearly billing is explicitly enabled. The requested discount is capped by the annual checkout floor.");
      } else recommendation.warnings.push("The annual floor leaves no discount versus twelve monthly payments; yearly tier withheld.");
    } else if (config.yearly_enabled) recommendation.warnings.push("Annual costs or billing units are missing; yearly tier withheld.");
  }
  const alternatives: Candidate[] = [];
  if (price !== null && unitFloor !== null && price > unitFloor) alternatives.push({
    ...recommendation, strategy: "cost_plus", price: Math.max(1, unitFloor), buyer_facing: false,
    estimated_gross_margin_after_costs: costPerUnit === null ? null : margin(Math.max(1, unitFloor), costPerUnit, config.tax_rate, config.fee_rate, config.fixed_fee),
    rule_ids: ["alternative.cost_floor"], reasons: ["Lower test bound that preserves the selected economic floor."],
    warnings: ["This is a cost constraint, with no evidence of buyer willingness to pay."],
  });
  const context: Record<string, Json> = {};
  for (const k of ["bottom_up_market", "bottom_up_market_floor", "target_segment_customers",
    "estimated_target_segment_customers", "addressable_customers", "prices_not_compared"]) context[k] = json(metrics[k]);
  context.confidence = json(decision.confidence);
  context.gaps = json(decision.gaps);
  context.estimated_checks = json(decision.estimated_checks);
  context.evidence = json(decision.evidence);
  context.assumptions_to_test = json(decision.assumptions_to_test);
  const proposal: PricingProposal = {
    schema_version: "pricing-proposal/v1", status,
    subject: { name: text(field("name")) || null, stage: text(field("stage")) || null },
    value_metric: { kind, label: labels[kind], confidence: kind === "unknown" ? "low" : "high",
      rationale: kind === "unknown" ? "The confirmed model lacks a unique chargeable unit and period."
        : "The chargeable unit is explicitly named in the confirmed business model or pricing signal.", evidence_refs: [modelRef] },
    economics: { currency, unit_cost_per_customer_month: cost, target_margin: config.target_margin,
      net_price_floor: floor, checkout_price_floor: checkoutFloor, customers_to_billing_units: units,
      checkout_floor_per_billing_unit: unitFloor, market_prices: market, market_price_basis: marketBasis,
      price_scenarios_summary: scenarioPresent ? json(scenario) : null, founder_price: founder,
      suggested_price_from_research: suggested, market_context: context,
      tax_rate: config.tax_rate, fee_rate: config.fee_rate, fixed_fee: config.fixed_fee, price_basis: config.price_basis,
      evidence_refs: [metricsRef, ...priceRefs] },
    recommendation, alternatives, tiers, assumptions,
    missing_evidence: [...new Set(missing)],
    questions_for_founder: [...new Set([...questions, ...rows(decision.questions_for_founder).map(text).filter(Boolean),
      ...gaps.map(g => text(g.question)).filter(Boolean)])],
    validation_plan: [
      { action: "Show the candidate and billing unit to target buyers in a paid pilot.",
        success_measure: "Record accepted price, refused price, conversion and reasons. Choose sample size and a conversion threshold before the pilot.", evidence_refs: refs },
      { action: "Measure service costs and verify checkout tax and fee treatment.",
        success_measure: "Recompute floors with observed costs and verify every offered tier meets the chosen margin.", evidence_refs: [metricsRef] },
    ], evidence,
  };
  assertPricingProposal(proposal);
  return proposal;
}
