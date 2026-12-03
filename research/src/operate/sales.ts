import type { Company, SubscriptionData } from "./contracts";
import { type CreemLike, fromCents, idOf, isoOf } from "./creem";
import { DAY_MS } from "./money";
import type { OperateStore } from "./store";

/**
 * The analyst: brings the store's sales from Creem into the log.
 *
 * Polling is enough on its own: every transaction is recorded once, by its
 * id, however often it is seen (a webhook for the same payment is dropped the
 * same way). The sums over these records are in `views.ts`.
 */

const PAID = new Set(["paid", "refunded", "partialRefund", "partial_refund", "chargedBack", "chargeback"]);
const STATUSES = new Set<SubscriptionData["status"]>(["active", "canceled", "scheduled_cancel", "past_due", "paused", "expired", "trialing", "unpaid"]);

export interface SalesOutcome {
  /** Payments not seen before. */
  sales: number;
  /** Of those, first payments: new customers. */
  new_orders: number;
  refunds: number;
  /** Subscriptions that ended or were set to end since the last look. */
  cancellations: number;
  /** Products whose price in Creem is not the one Operate last set. */
  external_price_changes: number;
  detail: string;
}

export async function syncSales(ctx: { company: Company; store: OperateStore; creem: CreemLike; now: Date }): Promise<SalesOutcome> {
  const { company, store, creem, now } = ctx;
  const id = company.company_id;
  const outcome: SalesOutcome = { sales: 0, new_orders: 0, refunds: 0, cancellations: 0, external_price_changes: 0, detail: "" };
  const source = { type: company.mode === "demo" ? ("demo" as const) : ("creem_api" as const) };
  const knownSubscriptions = new Set(store.of(id, "sale").flatMap((record) => (record.data.subscription_id ? [record.data.subscription_id] : [])));

  for (const product of company.creem.products) {
    const lastSale = store.of(id, "sale").findLast((record) => record.data.product_id === product.product_id);
    // A day of overlap: a payment that settles late is still picked up, and one seen twice is dropped by its id.
    const createdAfter = lastSale ? new Date(Date.parse(lastSale.at) - DAY_MS) : undefined;
    const transactions = await creem.searchTransactions({ productId: product.product_id, ...(createdAfter ? { createdAfter } : {}) });
    transactions.sort((a, b) => isoOf(a.created_at, now).localeCompare(isoOf(b.created_at, now)));

    for (const transaction of transactions) {
      if (!PAID.has(transaction.status)) continue;
      const subscriptionId = idOf(transaction.subscription);
      const first = !subscriptionId || !knownSubscriptions.has(subscriptionId);
      const stored = store.append(id, {
        kind: "sale",
        at: isoOf(transaction.created_at, now),
        agent: "analyst",
        source: { ...source, ref: transaction.id },
        dedupe_key: `tx:${transaction.id}`,
        data: {
          transaction_id: transaction.id,
          product_id: product.product_id,
          amount: fromCents(transaction.amount),
          currency: transaction.currency,
          tax: fromCents(transaction.tax_amount),
          type: transaction.type === "payment" ? "payment" : "invoice",
          customer_id: idOf(transaction.customer),
          subscription_id: subscriptionId,
          first,
        },
      });
      if (subscriptionId) knownSubscriptions.add(subscriptionId);
      if (stored) {
        outcome.sales += 1;
        if (first) outcome.new_orders += 1;
      }
      const refunded = fromCents(transaction.refunded_amount);
      if (refunded > 0) {
        const refund = store.append(id, {
          kind: "refund",
          at: now.toISOString(),
          agent: "analyst",
          source: { ...source, ref: transaction.id },
          dedupe_key: `refund:${transaction.id}:${transaction.refunded_amount}`,
          data: { transaction_id: transaction.id, product_id: product.product_id, amount: refunded, currency: transaction.currency },
        });
        if (refund) outcome.refunds += 1;
      }
    }

    for (const subscription of await creem.searchSubscriptions({ productId: product.product_id })) {
      const status = subscription.status as SubscriptionData["status"];
      if (!STATUSES.has(status)) continue;
      const ended = status === "canceled" || status === "expired" || status === "scheduled_cancel";
      const stored = store.append(id, {
        kind: "subscription",
        at: ended ? isoOf(subscription.canceled_at, now) : isoOf(subscription.created_at, now),
        agent: "analyst",
        source: { ...source, ref: subscription.id },
        dedupe_key: `sub:${subscription.id}:${status}`,
        data: { subscription_id: subscription.id, product_id: product.product_id, status, customer_id: idOf(subscription.customer) },
      });
      if (stored && ended) outcome.cancellations += 1;
    }

    // Someone may have changed the price in Creem's dashboard: the log has to say what the price really is.
    const { product: live } = await creem.getProduct(product.product_id);
    const livePrice = fromCents(live.price);
    if (livePrice !== product.price) {
      store.append(id, {
        kind: "own_price",
        at: now.toISOString(),
        agent: "analyst",
        source: { ...source, ref: product.product_id },
        data: {
          product_id: product.product_id,
          price: livePrice,
          currency: product.currency,
          previous_price: product.price,
          price_id: null,
          previous_price_id: null,
          proposal_id: null,
          by: "external",
          subscriptions_on_older_prices: null,
        },
      });
      product.price = livePrice;
      outcome.external_price_changes += 1;
    }
  }
  if (outcome.external_price_changes > 0) store.saveCompany(company);
  outcome.detail =
    outcome.sales === 0 && outcome.cancellations === 0 && outcome.refunds === 0
      ? "No new payments."
      : `${outcome.sales} new payment${outcome.sales === 1 ? "" : "s"} (${outcome.new_orders} new customer${outcome.new_orders === 1 ? "" : "s"})` +
        (outcome.refunds ? `, ${outcome.refunds} refund${outcome.refunds === 1 ? "" : "s"}` : "") +
        (outcome.cancellations ? `, ${outcome.cancellations} cancellation${outcome.cancellations === 1 ? "" : "s"}` : "") +
        ".";
  return outcome;
}
