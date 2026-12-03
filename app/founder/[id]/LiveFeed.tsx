"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { FeedEvent } from "@/app/types";

interface Feed {
  events: FeedEvent[] | null;
  totals: Record<string, number> | null;
  currency: string;
}

const LABELS: Record<string, string> = {
  "checkout.completed": "Sale",
  "subscription.active": "Subscription active",
  "subscription.trialing": "Trial started",
  "subscription.paid": "Subscription paid",
  "subscription.update": "Plan changed",
  "subscription.past_due": "Payment late",
  "subscription.scheduled_cancel": "Cancellation scheduled",
  "subscription.canceled": "Canceled",
  "subscription.expired": "Expired",
  "refund.created": "Refund",
  "dispute.created": "Dispute",
};

function money(minor: number, currency: string) {
  return new Intl.NumberFormat("en", { style: "currency", currency }).format(minor / 100);
}

export function LiveFeed({ id }: { id: string }) {
  const [feed, setFeed] = useState<Feed | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function tick() {
      try {
        const res = await fetch(`/founder/${id}/feed`);
        if (!res.ok) throw new Error(String(res.status));
        const data: Feed = await res.json();
        if (stopped) return;
        setFeed((prev) => ({
          ...data,
          events: data.events ?? prev?.events ?? null,
          totals: data.totals ?? prev?.totals ?? null,
        }));
        setFailed(data.events === null || data.totals === null);
      } catch {
        if (!stopped) setFailed(true);
      }
      if (!stopped) timer = setTimeout(tick, 4000);
    }
    tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [id]);

  const totals = feed?.totals;
  const tiles: Array<[string, string]> =
    totals && feed
      ? [
          ["Revenue", money(totals.totalRevenue ?? 0, feed.currency)],
          ["After tax and fees", money(totals.totalNetRevenue ?? 0, feed.currency)],
          ["Monthly recurring", money(totals.monthlyRecurringRevenue ?? 0, feed.currency)],
          ["Active subscriptions", String(totals.activeSubscriptions ?? 0)],
        ]
      : [];

  return (
    <section className="fd-feed">
      {tiles.length > 0 && (
        <dl className="fd-stats">
          {tiles.map(([label, value]) => (
            <div key={label} className="fd-stat">
              <dt className="fd-stat-label">{label}</dt>
              <dd className="fd-stat-value">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="fd-card" aria-live="polite">
        <h2 className="fd-card-head">
          Live sales
          <span className="fd-live" data-state={failed ? "retrying" : feed ? "live" : "loading"}>
            {failed ? "Retrying" : feed ? "Live" : "Connecting"}
          </span>
        </h2>
        <div className="fd-card-body">
          {failed && <p className="fd-note fd-bad">Some Creem data couldn&apos;t be refreshed. Retrying.</p>}
          {!feed && !failed && <p className="fd-note">Loading…</p>}
          {feed?.events?.length === 0 && <p className="fd-note">Waiting for your first sale.</p>}
        </div>
        {feed?.events && feed.events.length > 0 && (
          <ul className="fd-events">
            {feed.events.map((e) => (
              <li key={e.id} className="fd-event">
                <strong>{LABELS[e.type] ?? e.type}</strong>
                <span className="fd-event-product">{e.product}</span>
                <span className="fd-event-amount">{e.amount !== null && e.currency ? money(e.amount, e.currency) : ""}</span>
                <time className="fd-event-time">{new Date(e.at).toLocaleTimeString()}</time>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

export function LaunchOffer({ id, code }: { id: string; code?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (code) {
    return (
      <p className="fd-note">
        <strong className="fd-strong">{code}</strong> is active. Customers can enter it at checkout.
      </p>
    );
  }

  async function create() {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/founder/${id}/discount`, { method: "POST" });
      if (!res.ok) throw new Error();
      router.refresh();
    } catch {
      setError("Creem couldn't create the code. Try again.");
    }
    setBusy(false);
  }

  return (
    <>
      <button type="button" onClick={create} disabled={busy} className="fd-btn fd-btn-primary">
        {busy ? "Creating…" : "Create 20% launch code"}
      </button>
      <p className="fd-note fd-small">First payment only, up to 100 buyers.</p>
      {error && <p className="fd-note fd-bad">{error}</p>}
    </>
  );
}
