import { creem, verifyRedirect } from "@/app/lib/creem";
import { getLanding, getSecrets } from "@/app/lib/landing-store";

/** The purchase behind a Creem redirect, or null unless Creem signed it for this store. */
export async function verifiedPurchase(id: string, query: URLSearchParams) {
  const [landing, secrets] = await Promise.all([getLanding(id), getSecrets(id)]);
  if (!landing || !secrets || !verifyRedirect(query, secrets.apiKey)) return null;
  const tier = landing.creem.tiers.find((t) => t.product_id === query.get("product_id"));
  const checkoutId = query.get("checkout_id");
  if (!tier || !checkoutId) return null;
  return { landing, tier, checkoutId, customerId: query.get("customer_id"), apiKey: secrets.apiKey };
}

export async function licenseKeys(apiKey: string, checkoutId: string): Promise<string[]> {
  try {
    const checkout = await creem<{ license_keys?: Array<{ key: string }> }>(
      apiKey, "GET", `/v1/checkouts?checkout_id=${encodeURIComponent(checkoutId)}`,
    );
    return checkout.license_keys?.map((k) => k.key) ?? [];
  } catch (err) {
    console.error("License lookup failed:", err);
    return [];
  }
}
