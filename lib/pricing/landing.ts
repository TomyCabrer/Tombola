import type { PricingProposal } from "./contracts.ts";
import { assertPricingProposal } from "./validate.ts";

/** Supplies only the pricing portion of LandingContent. Caller supplies product copy and founder approval. */
export function landingPricing(proposal: PricingProposal) {
  assertPricingProposal(proposal);
  if (!proposal.recommendation.buyer_facing || proposal.economics.currency === null || !proposal.tiers.length) {
    throw new Error("Pricing proposal needs evidence or founder validation before publication.");
  }
  return {
    currency: proposal.economics.currency,
    tiers: proposal.tiers.map(tier => ({
      name: tier.name,
      price: tier.price,
      billing_period: tier.billing_period,
      description: tier.description,
      features: [...tier.features],
      is_featured: tier.is_featured,
      cta_text: "Choose " + tier.billing_period,
    })),
  };
}
