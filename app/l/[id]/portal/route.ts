import { NextResponse, type NextRequest } from "next/server";
import { creem } from "@/app/lib/creem";
import { verifiedPurchase } from "@/app/lib/purchase";

/** Opens the buyer's Creem customer portal, only from a redirect Creem signed. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const purchase = await verifiedPurchase(id, req.nextUrl.searchParams);
  if (!purchase?.customerId) return new Response("Forbidden", { status: 403 });
  try {
    const { customer_portal_link } = await creem<{ customer_portal_link: string }>(
      purchase.apiKey, "POST", "/v1/customers/billing", { customer_id: purchase.customerId },
    );
    return NextResponse.redirect(customer_portal_link, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("Customer portal failed:", err);
    return new Response("The billing portal is unavailable right now.", { status: 502 });
  }
}
