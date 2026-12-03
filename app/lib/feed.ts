import { creem, verifyWebhook } from "@/app/lib/creem";
import { getEvents, saveEvents, type LandingSecrets } from "@/app/lib/landing-store";
import type { FeedEvent } from "@/app/types";

interface Pending {
  id: string;
  event_type: string;
  created_at: string;
  body: string;
  headers: Record<string, string>;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" ? (v as Json) : {});
const num = (v: unknown) => (typeof v === "number" ? v : null);
const text = (v: unknown) => (typeof v === "string" ? v : null);

/** Keeps no customer details, only what the dashboard shows. */
function summarize(event: Pending): FeedEvent {
  const o = obj(obj(JSON.parse(event.body)).object);
  const order = obj(o.order);
  const transaction = obj(o.last_transaction);
  return {
    id: event.id,
    type: event.event_type,
    at: event.created_at,
    product: text(obj(o.product).name),
    amount: num(order.amount) ?? num(transaction.amount) ?? num(o.refund_amount) ?? num(o.amount),
    currency: text(order.currency) ?? text(transaction.currency) ?? text(o.refund_currency) ?? text(o.currency),
  };
}

const running = new Map<string, Promise<FeedEvent[]>>();

/** Pulls new events, checks their signature, stores each once, then acknowledges it. */
export function syncFeed(id: string, secrets: LandingSecrets): Promise<FeedEvent[]> {
  const current = running.get(id);
  if (current) return current;
  const next = pull(id, secrets).finally(() => running.delete(id));
  running.set(id, next);
  return next;
}

async function pull(id: string, { apiKey, webhook }: LandingSecrets): Promise<FeedEvent[]> {
  const events = await getEvents(id);
  if (!webhook) return events;
  const path = `/v1/webhooks/${webhook.id}/events`;
  const { items } = await creem<{ items: Pending[] }>(apiKey, "GET", `${path}/pending?limit=100`);
  const seen = new Set(events.map((e) => e.id));
  const verified = items.filter((item) => {
    const header = Object.entries(item.headers).find(([k]) => k.toLowerCase() === "creem-signature")?.[1] ?? "";
    const ok = verifyWebhook(item.body, header, webhook.secret);
    if (!ok) console.error("Creem event refused, bad signature:", item.id);
    return ok;
  });
  const fresh = verified.filter((item) => !seen.has(item.id)).map(summarize);
  if (fresh.length) {
    events.push(...fresh);
    await saveEvents(id, events);
  }
  await Promise.allSettled(
    verified.map((item) => creem(apiKey, "POST", `${path}/${item.id}/ack`, { status_code: 200, response_body: "OK" })),
  );
  return events;
}
