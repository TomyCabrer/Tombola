export type Currency = "EUR" | "USD";
export type ValueMetric = "per_location_month" | "per_seat_month" | "per_customer_month" |
  "per_usage" | "per_transaction" | "flat_monthly" | "unknown";
export type Strategy = "penetration" | "market_match" | "premium" | "cost_plus" |
  "usage_based" | "test_pricing" | "insufficient_evidence";
export type Period = "monthly" | "yearly" | "one_time" | "usage";
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export interface PricingInput { profile: unknown; report: unknown; decision: unknown }
export interface PricingOptions {
  target_margin?: number;
  /** Mirrors app/lib/pricing.ts as a planning scenario. Confirm actual checkout tax and fees separately. */
  tax_rate?: number;
  fee_rate?: number;
  fixed_fee?: number;
  price_basis?: "checkout_total" | "net_revenue";
  yearly_enabled?: boolean;
  yearly_discount?: number;
}
export interface Evidence {
  id: string;
  input_path: string;
  source_url: string | null;
  note: string;
}
export interface MarketPrices { count: number; min: number; median: number; max: number }
export interface Candidate {
  strategy: Strategy;
  price: number | null;
  currency: Currency | null;
  billing_period: Period | null;
  buyer_facing: boolean;
  estimated_gross_margin_after_costs: number | null;
  rule_ids: string[];
  reasons: string[];
  warnings: string[];
  evidence_refs: string[];
}
export interface PricingProposal {
  schema_version: "pricing-proposal/v1";
  status: "confident" | "exploratory" | "insufficient_evidence";
  subject: { name: string | null; stage: string | null };
  value_metric: {
    kind: ValueMetric; label: string; confidence: "high" | "medium" | "low";
    rationale: string; evidence_refs: string[];
  };
  economics: {
    currency: Currency | null;
    unit_cost_per_customer_month: number | null;
    target_margin: number;
    net_price_floor: number | null;
    checkout_price_floor: number | null;
    /** Floors above are per customer/month; recommendations below use the selected billing unit. */
    customers_to_billing_units: number | null;
    checkout_floor_per_billing_unit: number | null;
    market_prices: MarketPrices | null;
    market_price_basis: "sourced_scenario" | "assumed_scenario" | "legacy_comparable" | "unavailable";
    price_scenarios_summary: Json;
    founder_price: number | null;
    suggested_price_from_research: number | null;
    market_context: { [key: string]: Json };
    tax_rate: number;
    fee_rate: number;
    fixed_fee: number;
    price_basis: "checkout_total" | "net_revenue";
    evidence_refs: string[];
  };
  recommendation: Candidate;
  alternatives: Candidate[];
  tiers: {
    name: string; price: number; currency: Currency; billing_period: "monthly" | "yearly";
    value_metric: ValueMetric; description: string; features: string[]; is_featured: boolean;
    estimated_gross_margin_after_costs: number | null; evidence_refs: string[];
  }[];
  assumptions: string[];
  missing_evidence: string[];
  questions_for_founder: string[];
  validation_plan: { action: string; success_measure: string; evidence_refs: string[] }[];
  evidence: Evidence[];
}
