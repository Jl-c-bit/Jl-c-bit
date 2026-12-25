import test from "node:test";
import assert from "node:assert/strict";
import Stripe from "stripe";
import { loadConfig } from "../lib/config.js";
import { createStore } from "../lib/store.js";
import { createApp } from "../lib/app.js";
import { handleEvent } from "../lib/membership.js";

const HERE = { lat: 40, lng: -83, accuracy: 10 };
function setup(env = {}) {
  let t = Date.UTC(2026, 0, 5, 1);
  const cfg = { ...loadConfig(env), dbPath: ":memory:" };
  const store = createStore(cfg, () => t);
  return { cfg, store, u: (n) => store.createUser(`${n}@x.test`, "x"), tick: (ms) => (t += ms) };
}
const owed = (s) => s.finance().owedToDrivers;

test("an empty fund promises nothing and pays nothing", () => {
  const { store, u } = setup();
  const [r, a, b] = ["r", "a", "b"].map(u);
  assert.equal(store.offers(r).police.cents, 0);
  const { report } = store.report(r, "police", HERE, "r");
  assert.equal(report.tip, 0);
  store.addIncome({ gross: 10_000, kind: "sponsor", ref: "later" });
  store.vote(a, report.id, true, HERE, "a"); store.vote(b, report.id, true, HERE, "b");
  assert.equal(owed(store), 0, "a report sent with no tip never turns into a cost");
});

test("one $4.99 membership: split adds up and tips can't exceed the fund", () => {
  const { store, u } = setup();
  const [m, r, a, b] = ["m", "r", "a", "b"].map(u);
  store.memberPaid(m, "in_1", 499, Date.UTC(2026, 1, 5), "sub_1");
  assert.equal(store.memberPaid(m, "in_1", 499, Date.UTC(2026, 1, 5), "sub_1"), false, "repeat webhook ignored");
  const f = store.finance();
  assert.deepEqual([f.gross, f.fund, f.owner, f.members], [499, 222, 222, 1]);
  // Police reserves (50 + 2x5) x 1.25 = 75c, so 222c covers two; the third has no tip.
  const tips = [0, 1, 2].map((i) => {
    const p = { ...HERE, lat: 40 + i * 0.002 };
    const { report } = store.report(r, "police", p, "r");
    store.vote(a, report.id, true, p, "a"); store.vote(b, report.id, true, p, "b");
    return report.tip;
  });
  assert.deepEqual(tips, [50, 50, 0]);
  assert.equal(owed(store), 120);
  assert.equal(store.finance().fund, 222 - 150);
});

test("a promised tip survives the fund running out, and an unconfirmed one is released", () => {
  const { store, u, tick } = setup();
  const [r, x, a, b] = ["r", "x", "a", "b"].map(u);
  store.addIncome({ gross: 499, kind: "sponsor", ref: "s" }); // 222c
  const far = { ...HERE, lat: 40.01 };
  const { report } = store.report(r, "crash", HERE, "r"); // reserves 138c
  assert.equal(store.report(x, "crash", far, "x").report.tip, 0);
  store.vote(a, report.id, true, HERE, "a"); store.vote(b, report.id, true, HERE, "b");
  assert.equal(store.balance(r).onHold, 100);
  tick(600_000); // time to drive there
  store.report(r, "police", far, "r"); // reserves 75c of the 84c left
  assert.equal(store.fundFree(), 9);
  tick(3 * 3600_000);
  assert.equal(store.fundFree(), 84);
});

test("refunds and chargebacks take the drivers' share back once", () => {
  const { store, u } = setup();
  const m = u("m");
  store.memberPaid(m, "in_1", 499, Date.UTC(2027, 1, 5), "sub_1");
  store.memberRefunded("in_1", 200);
  store.memberRefunded("in_1", 499);
  assert.equal(store.memberRefunded("in_1", 499), false);
  const f = store.finance();
  assert.deepEqual([f.gross, f.fund, f.members], [0, 0, 0]);
  assert.equal(f.owner, -55, "card fees aren't refunded, and that shows in the owner's share");
});

test("webhook: only signed events for this app and this exact account count", async (t) => {
  const { store, cfg, u } = setup({ STRIPE_WEBHOOK_SECRET: "whsec_test" });
  const m = store.user(u("m"));
  const stripe = new Stripe("sk_test_x");
  stripe.invoicePayments.list = async () => ({ data: [{ invoice: "in_1" }] });
  const server = createApp({ cfg, store, stripe }).listen(0);
  t.after(() => server.close());
  const send = (type, object, secret = "whsec_test") => {
    const payload = JSON.stringify({ id: "evt", object: "event", type, data: { object } });
    return fetch(`http://localhost:${server.address().port}/webhooks/stripe`, { method: "POST", body: payload,
      headers: { "Content-Type": "application/json", "stripe-signature": stripe.webhooks.generateTestHeaderString({ payload, secret }) } });
  };
  const invoice = (meta) => ({ id: "in_1", amount_paid: 499, lines: { data: [{ period: { end: Date.UTC(2027, 1, 5) / 1000 } }] },
    parent: { subscription_details: { subscription: "sub_1", metadata: meta } } });
  const good = { app: "tarmactip", user_id: String(m.id), user_created: String(m.created_at) };
  assert.equal((await send("invoice.paid", invoice(good), "whsec_wrong")).status, 400);
  await send("invoice.paid", invoice({ ...good, app: "streakly" }));
  await send("invoice.paid", invoice({ ...good, user_created: "1" }));
  assert.equal(store.finance().gross, 0);
  assert.equal((await send("invoice.paid", invoice(good))).status, 200);
  assert.equal(store.finance().members, 1);
  await send("charge.refunded", { payment_intent: "pi_1", amount_refunded: 499 });
  assert.equal(store.finance().gross, 0);
  await handleEvent(stripe, store, { type: "customer.created", data: { object: {} } });
});

test("sponsors fund tips, and a payment reference works once", () => {
  const { store } = setup();
  const s = { name: "S", blurb: "", url: "https://s.test", ...HERE, days: 30, paidCents: 9900, ref: "p1" };
  store.addSponsor(s);
  assert.throws(() => store.addSponsor(s), /already used/);
  assert.equal(store.sponsorsNear(HERE, 1000).length, 1);
  assert.equal(store.finance().fund, 4687);
});
