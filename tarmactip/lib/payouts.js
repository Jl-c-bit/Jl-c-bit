// Stripe Connect: drivers are *recipients*. They never charge anyone; the
// platform transfers them their earnings and Stripe pays out to their bank.
import { UserError } from "./store.js";

export async function onboardingUrl(stripe, store, cfg, user, baseUrl) {
  let account = user.stripe_account;
  if (!account) {
    const created = await stripe.v2.core.accounts.create(
      {
        contact_email: user.email,
        display_name: user.email,
        identity: { country: cfg.payoutCountry, entity_type: "individual" },
        dashboard: "express",
        defaults: { responsibilities: { fees_collector: "application", losses_collector: "application" } },
        configuration: { recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } } },
      },
      { idempotencyKey: `tarmactip-account-${user.id}-${user.created_at}` },
    );
    account = created.id;
    store.setStripeAccount(user.id, account);
  }
  const link = await stripe.v2.core.accountLinks.create({
    account,
    use_case: {
      type: "account_onboarding",
      account_onboarding: {
        configurations: ["recipient"],
        refresh_url: `${baseUrl}/api/payouts/onboard`,
        return_url: `${baseUrl}/?wallet=1`,
      },
    },
  });
  return link.url;
}

/** Always read live from Stripe; returning from onboarding doesn't mean it was finished. */
export async function canReceive(stripe, accountId) {
  if (!accountId) return false;
  const a = await stripe.v2.core.accounts.retrieve(accountId, { include: ["configuration.recipient"] });
  return a.configuration?.recipient?.capabilities?.stripe_balance?.stripe_transfers?.status === "active";
}

/**
 * Send an approved payout. Safe to call again if a previous attempt timed out:
 * we first look for a transfer already made for this payout, and the
 * idempotency key covers simultaneous retries.
 */
export async function sendPayout(stripe, store, cfg, id) {
  const p = store.payout(id);
  if (!p) throw new UserError(404, "No such payout.");
  if (p.status !== "review" && p.status !== "sending") throw new UserError(409, `Payout is already ${p.status}.`);
  if (p.banned) throw new UserError(409, "That driver is banned. Reject the payout instead.");
  if (!(await canReceive(stripe, p.stripe_account))) throw new UserError(409, "The driver hasn't finished Stripe setup.");
  if (p.status === "review" && !store.movePayout(id, "review", "sending")) throw new UserError(409, "Payout is already being handled.");

  const group = `tarmactip_payout_${id}_${p.created_at}`;
  try {
    const existing = await stripe.transfers.list({ transfer_group: group, limit: 1 });
    const transfer = existing.data[0] ?? (await stripe.transfers.create(
      { amount: p.cents, currency: cfg.currency, destination: p.stripe_account, transfer_group: group },
      { idempotencyKey: group },
    ));
    store.movePayout(id, "sending", "paid", { transferId: transfer.id });
    return { status: "paid", transferId: transfer.id };
  } catch (e) {
    // Leave it in "sending" whatever went wrong: an error can hide a transfer
    // that succeeded, so an admin retries (safe) rather than us refunding blindly.
    store.movePayout(id, "sending", "sending", { note: String(e.message).slice(0, 300) });
    throw new UserError(502, `Stripe didn't complete the transfer: ${e.message} Approve again to retry.`);
  }
}
