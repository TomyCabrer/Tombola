import type { Metadata } from "next";
import { licenseKeys, verifiedPurchase } from "@/app/lib/purchase";

export const metadata: Metadata = { title: "Thank you", referrer: "no-referrer", robots: "noindex" };

interface Props {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function ThanksPage({ params, searchParams }: Props) {
  const { id } = await params;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    if (typeof value === "string") query.append(key, value);
  }
  const purchase = await verifiedPurchase(id, query);
  const keys = purchase ? await licenseKeys(purchase.apiKey, purchase.checkoutId) : [];

  return (
    <main className="min-h-screen bg-gray-50 text-gray-900 grid place-items-center px-6 py-16">
      <div className="w-full max-w-md bg-white border border-gray-200 rounded-2xl p-8">
        {purchase ? (
          <>
            <p className="text-sm font-semibold text-green-700">Payment confirmed</p>
            <h1 className="text-2xl font-bold mt-1">Welcome to {purchase.landing.content.product_name}</h1>
            <p className="text-gray-600 mt-2">You bought {purchase.tier.tier_name}.</p>
            {keys.length > 0 && (
              <div className="mt-6">
                <p className="text-sm font-semibold">Your access {keys.length > 1 ? "keys" : "key"}</p>
                {keys.map((key) => (
                  <code key={key} className="block mt-2 p-3 bg-gray-100 rounded-lg text-sm break-all">{key}</code>
                ))}
              </div>
            )}
            {purchase.customerId && (
              <a
                href={`/l/${id}/portal?${query}`}
                className="block text-center mt-6 bg-black text-white font-semibold py-3 rounded-xl"
              >
                Manage billing
              </a>
            )}
          </>
        ) : (
          <>
            <h1 className="text-2xl font-bold">We couldn&apos;t confirm this payment</h1>
            <p className="text-gray-600 mt-2">Open this page from the link Creem sends you to after paying.</p>
          </>
        )}
      </div>
    </main>
  );
}
