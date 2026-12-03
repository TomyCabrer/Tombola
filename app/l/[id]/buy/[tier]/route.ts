import { randomUUID } from "crypto";
import { NextResponse, type NextRequest } from "next/server";
import { createCheckout } from "@/app/lib/creem";
import { appOrigin } from "@/app/lib/founder";
import { getLanding, getSecrets } from "@/app/lib/landing-store";

/** A fresh Creem checkout per click. The product comes from storage, never the URL. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string; tier: string }> }) {
  const { id, tier: index } = await params;
  const tier = /^\d$/.test(index) ? (await getLanding(id))?.creem.tiers[Number(index)] : undefined;
  if (!tier) return new Response("Not found", { status: 404 });
  const units = req.nextUrl.searchParams.get("units") ?? "1";
  if (!/^\d{1,3}$/.test(units) || Number(units) < 1 || Number(units) > 100) {
    return new Response("units must be between 1 and 100", { status: 400 });
  }
  const secrets = await getSecrets(id);
  // Landings saved before keys were kept only have their original link.
  if (!secrets) return NextResponse.redirect(tier.checkout_url);

  const code = req.nextUrl.searchParams.get("code");
  try {
    const checkout = await createCheckout(secrets.apiKey, {
      product_id: tier.product_id,
      request_id: randomUUID(),
      units: Number(units),
      success_url: `${appOrigin(req)}/l/${id}/thanks`,
      metadata: { landing_id: id, tier: index },
      ...(code && code === secrets.discountCode && { discount_code: code }),
    });
    return NextResponse.redirect(checkout.checkout_url, { status: 303, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("Checkout failed:", err);
    return new Response("Checkout is unavailable right now. Please try again.", { status: 502 });
  }
}
