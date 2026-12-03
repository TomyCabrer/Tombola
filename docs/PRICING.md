# Deterministic pricing proposals

The pricing layer consumes a confirmed IdeaProfile, MarketReport and BuildDecision and returns `pricing-proposal/v1`. Its arithmetic uses Block B's metrics. Its price selection uses the founder’s stated price, comparable market evidence and a cost constraint. Every numerical recommendation has a rule trail and input references. The proposal keeps separate the customer-month research basis, the offered billing unit, and the checkout total.

## Generate a proposal

Use Node 22.18+ from the repository root.

```sh
node scripts/pricing-proposal.ts fixtures/pricing/location-saas.json /tmp/proposal.json
node scripts/pricing-proposal.ts fixtures/pricing/location-saas.json /tmp/yearly.json fixtures/pricing/yearly-options.json
node --test tests/pricing-proposal.test.ts
```

The input envelope contains `profile`, `report` and `decision`. The output path must differ from the input paths. Writes use a temporary file followed by rename. The module API is available from `lib/pricing/proposal.ts`.

```ts
import { buildPricingProposal } from "./lib/pricing/proposal.ts";

const proposal = buildPricingProposal({ profile, report, decision }, {
  target_margin: 0.7,
  yearly_enabled: false,
});
```

Both intake wrappers and the flat Block B profile are supported. Intake wrappers require known field values, confirmed status and an explicit confirmation flag. The flat profile requires `confirmed_by_user: true`. The module reads only its pricing inputs, so future additive research metadata can pass through without importing Block B's runtime or its dependencies.

## Contract and units

`lib/pricing/contracts.ts` defines the TypeScript output. `lib/pricing/pricing-proposal.schema.json` is the equivalent draft 2020-12 JSON Schema. `assertPricingProposal` checks the schema, source references, publication gates, tier floors and calculated margins.

| Section | Contents |
|---|---|
| subject and value_metric | Founder name, stage, chargeable unit and the model text that supports it |
| economics | Customer-month cost and floors, billing units per customer, checkout floor per billing unit, market basis, supplied scenarios, price anchors and calculation policy |
| recommendation | Strategy, checkout price, currency, period, publication gate, estimated margin, fired rules, warnings and evidence references |
| alternatives | A cost-floor lower bound when it differs from the main price. This requires customer testing. |
| tiers | The same core offering on monthly and optionally yearly billing. No extra capabilities, free trials or entitlements are generated. |
| assumptions, missing_evidence, questions_for_founder | Inputs to verify before accepting or publishing the recommendation |
| validation_plan and evidence | Buyer and cost tests, local JSON Pointer references and source URLs carried by research |

The monetary floors `net_price_floor` and `checkout_price_floor` are per customer per month. `checkout_floor_per_billing_unit` is the amount checked against the recommended monthly billable unit. Seat prices require a sourced team size to divide customer-level costs. A founder price for an explicitly per-seat model is already a per-seat price. A sourced customer-bill scenario is divided by the same seat count. The proposal declares the assumption that typical staff are paid seats, and keeps such recommendations exploratory.

Unknown cost, currency, price and margin values stay null. Missing market counts and evidence remain explicit. Market size, estimated target customers and bottom-up market figures are retained as context, with confidence, evidence and gap metadata. They never multiply a market median into a proposed individual price.

## Price selection and confidence

1. Read the chargeable unit from the confirmed business model or pricing signal. Monthly locations, seats, customers and flat account subscriptions are recognized. Conflicting units or a missing period require a founder answer. Competitor wording supplies no founder billing unit.
2. Prefer Block B's existing customer-bill `price_scenarios.typical` over the older reduced summary when scenarios are supplied. Keep the assumed/sourced basis and all scenario details. Require a matching currency and linked competitor sources. For older data, accept `market_prices` only when the report has a consistent matching monthly/yearly billing unit. Mixed legacy units require an updated Block B scenario.
3. Start with a positive founder price when supplied. Otherwise use the existing market median on the chosen billing basis. Otherwise, when costs support a floor, offer that floor as an exploratory cost-plus test. Preserve `suggested_price` as an upstream hypothesis whose billing basis still needs confirmation. No universal EUR 19 fallback is applied.
4. Calculate the floor and raise a candidate when it falls below that floor. A positive paid price also respects the existing app validator's one-major-unit minimum. Compare the resulting price with the market median to describe penetration, market match or premium. A cost floor above the median produces cost-plus pricing and a buyer-test warning.
5. A confident proposal requires a supported currency, known costs and billing unit, comparable source-linked market prices, an approved build decision, a passed willingness-to-pay check and no unresolved economic gaps, low confidence or report conflicts. Only a confident recommendation sets `buyer_facing: true`. A negative verdict preserves an economic candidate for testing and disables publication.
6. Usage and one-time transaction models keep a null price until costs and amounts are stated on their billable basis. Their customer-month figures stay available as research context. The monthly floor never sets a per-call or per-visit charge.

The code reuses Block B's price comparison outputs. It does not recompute competitor scenarios, exchange rates, minimum seats or base fees. It inspects legacy tier units only to detect an incompatible comparison. `prices_not_compared` and scenario exclusions appear in warnings.

## Floor and tax scenario

The default policy mirrors the existing `app/lib/pricing.ts` scenario as inspected at the integration base. Its tax rate is 0.255, percentage fee is 0.039 and fixed transaction fee is 0.4 major currency units. These are configurable planning inputs. Actual checkout tax and fee treatment must be verified by the payment integration.

For checkout price P, tax rate T, percentage fee F and fixed fee K:

```text
net_receipts(P) = P / (1 + T) - P × F - K
target_net_floor = monthly_customer_cost / (1 - target_margin)
net_price_floor = max(target_net_floor, supplied_Block_B_floor)
checkout_floor = (net_price_floor + K) / (1 / (1 + T) - F)
estimated_margin = (net_receipts - service_cost) / net_receipts
```

Cost-derived floors are calculated before rounding, so a rounded-down upstream floor cannot cause a margin violation. Checkout amounts round upward to cents. A higher upstream floor is preserved, including when a configured target margin is lower. The default `price_basis: "checkout_total"` treats founder and competitor anchors as prices including tax, pending verification. Set `"net_revenue"` only when the supplied anchors describe retained net receipts. That setting grosses them up once.

For example, the synthetic location SaaS cost is EUR 3.50 a month. The 70% target implies net receipts of EUR 11.666… and a checkout floor of EUR 15.93 under the default policy. The founder’s EUR 19 checkout price leaves an estimated margin of about 75%.

Yearly billing is opt-in. The default requested discount is 15% of twelve monthly payments, capped by the checkout floor for twelve months of service cost. The fixed fee is charged once for the annual transaction. The annual plan repeats the core offering. The code withholds yearly billing if costs are missing or the floor leaves no annual discount. A per-seat floor assumes one billed seat per transaction, which is conservative relative to aggregating all seats in one payment.

## Landing and Creem integration

The current landing route continues to use its existing pricing flow. The integration teammate can call `buildPricingProposal` before copy generation and then use `landingPricing(proposal)` from `lib/pricing/landing.ts` to obtain the exact pricing portion of LandingContent. This adapter refuses exploratory or insufficient-evidence proposals. Copy generation should preserve its prices, units and billing periods. It can write product descriptions from confirmed inputs. Founder approval is still required by the product flow.

The adapter produces currency, tier name, major-unit price, monthly/yearly period, description, features, featured flag and CTA text. The existing catalog builder already converts major units to cents and maps monthly/yearly to its recurring product periods. Use it after the proposal is accepted. Proposal generation makes no payment calls.

The status measures evidence sufficiency within the declared policy. A confident status does not establish true willingness to pay or certify that the supplied source URLs support the figures. Evidence pointers trace decisions back to the input envelope, and external verification remains with Block B and the founder.

## Fixtures and verification

Synthetic fixtures cover location SaaS, per-seat SaaS, usage-based AI, one-time services, the older reduced metrics and wrapped intake. The location, seat, usage and annual examples include generated proposal JSON. A captured ShiftSwap envelope is taken from `research/examples/shiftswap-round2.json` on remote `block-b-research` at commit `be979ef`. Its decision is negative, so its EUR 19 proposal remains exploratory and unpublished. Its source text and figures are fixture input, with no additional live searches performed.

Tests cover exact fixture reproduction, per-seat conversion, unsupported currency, unknown costs, assumed teams, legacy mixed units, rule strategies, floors after fees, yearly discounts, corrupt output, unconfirmed profiles and stable generation. The original research and landing implementation can evolve independently. Re-run the fixtures when their contracts or checkout policy changes.
