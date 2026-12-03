import { NextResponse, type NextRequest } from "next/server";
import { creem } from "@/app/lib/creem";
import { appOrigin, founderSecrets } from "@/app/lib/founder";
import { getLanding, saveSecrets } from "@/app/lib/landing-store";

const CODE = "LAUNCH20";

/** Created only when the founder presses the button. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (req.headers.get("origin") !== appOrigin(req)) return new Response("Forbidden", { status: 403 });
  const secrets = await founderSecrets(id);
  const landing = secrets && (await getLanding(id));
  if (!secrets || !landing) return new Response("Not found", { status: 404 });
  if (secrets.discountCode) return NextResponse.json({ code: secrets.discountCode });
  try {
    await creem(secrets.apiKey, "POST", "/v1/discounts", {
      name: "Launch offer",
      code: CODE,
      external_id: `${id}-launch`,
      type: "percentage",
      percentage: 20,
      duration: "once",
      max_redemptions: 100,
      applies_to_products: landing.creem.tiers.map((t) => t.product_id),
    });
  } catch (err) {
    console.error("Discount failed:", err);
    return NextResponse.json({ error: "Creem could not create the code" }, { status: 502 });
  }
  await saveSecrets(id, {
    ...secrets,
    discountCode: CODE,
    features: [...secrets.features, { name: "Discount code", detail: `${CODE}: 20% off the first payment, 100 uses` }],
  });
  return NextResponse.json({ code: CODE });
}
