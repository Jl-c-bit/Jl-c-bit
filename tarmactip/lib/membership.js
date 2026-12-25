// TarmacTip Plus: the subscription whose income funds driver tips.
import { UserError } from "./store.js";

const APP = "tarmactip"; // this Stripe account also serves other apps, so everything is tagged
const GRACE_MS = 3 * 24 * 3600_000; // keeps Plus on while Stripe retries a renewal

// The sign-up time guards against a reset database reusing a user id.
const tag = (u) => ({ app: APP, user_id: String(u.id), user_created: String(u.created_at) });

export async function membershipUrl(stripe, cfg, user, baseUrl) {
  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    customer_email: user.email,
    line_items: [{ quantity: 1, price_data: { currency: cfg.currency, unit_amount: cfg.plusCents, recurring: { interval: "month" }, product_data: { name: "TarmacTip Plus" } } }],
    metadata: tag(user),
    subscription_data: { metadata: tag(user) },
    success_url: `${baseUrl}/?plus=1`,
    cancel_url: `${baseUrl}/`,
  });
  return session.url;
}

/** Stops renewal; Plus stays on until the end of the month already paid for. */
export async function cancelMembership(stripe, user) {
  if (!user.stripe_sub) throw new UserError(409, "You don't have a membership to cancel.");
  await stripe.subscriptions.update(user.stripe_sub, { cancel_at_period_end: true });
}

const idOf = (x) => (typeof x === "string" ? x : x?.id);

export async function handleEvent(stripe, store, event) {
  const o = event.data.object;
  if (event.type === "invoice.paid") {
    const sub = o.parent?.subscription_details;
    if (sub?.metadata?.app !== APP || !(o.amount_paid > 0)) return;
    const user = store.user(Number(sub.metadata.user_id));
    if (!user || String(user.created_at) !== sub.metadata.user_created)
      return console.error(`Payment ${o.id} is for an account that no longer exists. Refund it in Stripe.`);
    const end = Math.max(...o.lines.data.map((l) => l.period.end)) * 1000;
    store.memberPaid(user.id, o.id, o.amount_paid, end + GRACE_MS, idOf(sub.subscription));
  } else if (event.type === "charge.refunded" || event.type === "charge.dispute.created") {
    const pi = idOf(o.payment_intent);
    if (!pi) return;
    const { data } = await stripe.invoicePayments.list({ payment: { type: "payment_intent", payment_intent: pi } });
    const amount = event.type === "charge.refunded" ? o.amount_refunded : o.amount;
    for (const p of data) store.memberRefunded(idOf(p.invoice), amount);
  }
}
