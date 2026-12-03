import { creem } from "@/app/lib/creem";
import { syncFeed } from "@/app/lib/feed";
import { founderSecrets } from "@/app/lib/founder";
import { getLanding } from "@/app/lib/landing-store";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const secrets = await founderSecrets(id);
  const landing = secrets && (await getLanding(id));
  if (!secrets || !landing) return new Response("Not found", { status: 404 });
  const currency = landing.content.currency;
  const [events, stats] = await Promise.allSettled([
    syncFeed(id, secrets),
    creem<{ totals: Record<string, number> }>(secrets.apiKey, "GET", `/v1/stats/summary?currency=${currency}`),
  ]);
  for (const result of [events, stats]) if (result.status === "rejected") console.error("Founder feed:", result.reason);
  return Response.json(
    {
      events: events.status === "fulfilled" ? [...events.value].reverse() : null,
      totals: stats.status === "fulfilled" ? stats.value.totals : null,
      currency,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
