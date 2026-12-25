import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../lib/config.js";
import { createStore } from "../lib/store.js";
import { createApp } from "../lib/app.js";
import { sendPayout } from "../lib/payouts.js";

const HERE = { lat: 40, lng: -83, accuracy: 10 };
const north = (m) => ({ ...HERE, lat: 40 + m / 111_195 });

function setup(env = {}, funded = 1_000_000) {
  let t = Date.UTC(2026, 0, 5, 1);
  const cfg = { ...loadConfig(env), dbPath: ":memory:" };
  const store = createStore(cfg, () => t);
  if (funded) store.addIncome({ gross: funded, kind: "sponsor", ref: "seed" });
  const u = (n) => store.createUser(`${n}@x.test`, "x");
  return { cfg, store, u, tick: (ms) => (t += ms) };
}
const total = (store, id) => { const b = store.balance(id); return b.available + b.onHold; };
const H = 3600_000;

test("a report pays only after two independent confirmations, then clears the hold", () => {
  const { store, u, tick } = setup();
  const [r, a, b, c] = ["r", "a", "b", "c"].map(u);
  const { report } = store.report(r, "police", HERE, "ip-r");
  store.vote(a, report.id, true, HERE, "ip-a");
  assert.equal(total(store, r), 0);
  store.vote(b, report.id, true, HERE, "ip-b");
  assert.deepEqual(store.balance(r), { available: 0, onHold: 50 });
  assert.equal(total(store, a), 5);
  store.vote(c, report.id, true, HERE, "ip-c");
  assert.equal(total(store, r), 50, "never paid twice");
  tick(25 * H);
  assert.deepEqual(store.balance(r), { available: 50, onHold: 0 });
});

test("own votes, repeat votes, distant votes and weak GPS are refused", () => {
  const { store, u } = setup();
  const [r, a] = ["r", "a"].map(u);
  const { report } = store.report(r, "crash", HERE, "1");
  assert.throws(() => store.vote(r, report.id, true, HERE, "2"), /own report/);
  assert.throws(() => store.vote(a, report.id, true, north(900), "2"), /near it/);
  assert.throws(() => store.vote(a, report.id, true, { ...HERE, accuracy: 900 }, "2"), /GPS/);
  store.vote(a, report.id, true, HERE, "2");
  assert.throws(() => store.vote(a, report.id, true, HERE, "2"), /already voted/);
});

test("confirmations from the reporter's own connection never trigger pay", () => {
  const { store, u } = setup();
  const [r, a, b] = ["r", "a", "b"].map(u);
  const { report } = store.report(r, "police", HERE, "same");
  store.vote(a, report.id, true, HERE, "same");
  store.vote(b, report.id, true, HERE, "same");
  assert.equal(total(store, r), 0);
});

test("the same friends can only help each other three times a week", () => {
  const { store, u, tick } = setup();
  const [r, a, b] = ["r", "a", "b"].map(u);
  for (let i = 0; i < 5; i++) {
    tick(H);
    const p = north(i * 400);
    const { report } = store.report(r, "pothole", p, "r");
    store.vote(a, report.id, true, p, "a");
    store.vote(b, report.id, true, p, "b");
  }
  assert.equal(total(store, r), 75);
});

test("duplicates become confirmations; re-tapping your own does nothing", () => {
  const { store, u } = setup();
  const [r, a, b] = ["r", "a", "b"].map(u);
  store.report(r, "hazard", HERE, "r");
  assert.equal(store.report(r, "hazard", HERE, "r").duplicate, true);
  assert.equal(store.report(a, "hazard", north(50), "a").duplicate, true);
  store.report(b, "hazard", north(50), "b");
  assert.equal(total(store, r), 50);
  assert.equal(total(store, a), 5);
});

test("two 'gone' votes clear an unconfirmed report without pay", () => {
  const { store, u } = setup();
  const [r, a, b, c] = ["r", "a", "b", "c"].map(u);
  const { report } = store.report(r, "police", HERE, "r");
  store.vote(a, report.id, false, HERE, "a");
  assert.equal(store.vote(b, report.id, false, HERE, "b"), null);
  assert.throws(() => store.vote(c, report.id, true, HERE, "c"), /cleared/);
  assert.equal(total(store, r), 0);
});

test("teleporting and report floods are refused", () => {
  const { store, u, tick } = setup({ REPORTS_PER_HOUR: "2" });
  const r = u("r");
  store.report(r, "hazard", HERE, "r");
  tick(60_000);
  assert.throws(() => store.report(r, "hazard", north(50_000), "r"), /jumped/);
  store.report(r, "crash", HERE, "r");
  assert.throws(() => store.report(r, "police", HERE, "r"), /lot of reports/);
});

test("daily caps stop spending", () => {
  const { store, u } = setup({ GLOBAL_DAILY_BUDGET_CENTS: "60" });
  const [r, a, b] = ["r", "a", "b"].map(u);
  for (const type of ["police", "hazard"]) {
    const { report } = store.report(r, type, HERE, "r");
    store.vote(a, report.id, true, HERE, "a");
    store.vote(b, report.id, true, HERE, "b");
  }
  assert.equal(total(store, r), 50, "only the first fits in the 60c budget");
});

test("police reports can be switched off", () => {
  const { store, u } = setup({ POLICE_REPORTS: "off" });
  assert.throws(() => store.report(u("r"), "police", HERE, "r"), /Unknown/);
});

function fakeStripe({ failFirst = false } = {}) {
  const made = []; const calls = {};
  return { made, calls,
    v2: { core: {
      accounts: { create: async (p) => ((calls.account = p), { id: "acct_1" }),
        retrieve: async () => ({ configuration: { recipient: { capabilities: { stripe_balance: { stripe_transfers: { status: "active" } } } } } }) },
      accountLinks: { create: async (p) => ((calls.link = p), { url: "https://connect.stripe.com/x" }) } } },
    transfers: { list: async ({ transfer_group }) => ({ data: made.filter((m) => m.transfer_group === transfer_group) }),
      create: async (p) => { made.push({ id: `tr_${made.length}`, ...p }); if (failFirst && made.length === 1) throw new Error("timeout."); return made.at(-1); } } };
}
function withPayout(o) {
  const s = setup({ MIN_CASHOUT_CENTS: "10" });
  const [r, a, b] = ["r", "a", "b"].map(s.u);
  const { report } = s.store.report(r, "police", HERE, "r");
  s.store.vote(a, report.id, true, HERE, "a"); s.store.vote(b, report.id, true, HERE, "b");
  assert.throws(() => s.store.requestPayout(r), /minimum/, "held money can't be cashed out");
  s.tick(25 * H);
  s.store.setStripeAccount(r, "acct_1");
  return { ...s, r, p: s.store.requestPayout(r), stripe: fakeStripe(o) };
}

test("payout: balance is debited once and money is sent once", async () => {
  const { store, cfg, r, p, stripe } = withPayout();
  assert.equal(total(store, r), 0);
  assert.throws(() => store.requestPayout(r), /minimum/);
  await sendPayout(stripe, store, cfg, p.id);
  await assert.rejects(sendPayout(stripe, store, cfg, p.id), /already paid/);
  assert.equal(stripe.made.length, 1);
  assert.equal(stripe.made[0].amount, 50);
});

test("payout: retry after a timeout finds the first transfer instead of paying again", async () => {
  const { store, cfg, p, stripe } = withPayout({ failFirst: true });
  await assert.rejects(sendPayout(stripe, store, cfg, p.id), /timeout/);
  assert.equal(store.payout(p.id).status, "sending");
  assert.equal(store.refundPayout(p.id, "review", "rejected", ""), false, "can't refund money that may have left");
  assert.equal((await sendPayout(stripe, store, cfg, p.id)).status, "paid");
  assert.equal(stripe.made.length, 1);
});

test("payout: rejecting returns the money exactly once", () => {
  const { store, r, p } = withPayout();
  assert.equal(store.refundPayout(p.id, "review", "rejected", ""), true);
  assert.equal(store.refundPayout(p.id, "review", "rejected", ""), false);
  assert.equal(total(store, r), 50);
});

test("HTTP: sign up, report, onboarding, admin lock", async (t) => {
  const { store, cfg } = setup({ ADMIN_TOKEN: "s3cret" });
  const stripe = fakeStripe();
  const server = createApp({ cfg, store, stripe }).listen(0);
  t.after(() => server.close());
  const base = `http://localhost:${server.address().port}`;
  const post = (p, body, cookie = "") => fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json", cookie }, body: JSON.stringify(body) });

  assert.equal((await post("/api/reports", { type: "police", ...HERE })).status, 401);
  const creds = { email: "Dee@x.test", password: "long enough pw" };
  assert.equal((await post("/api/signup", creds)).status, 400, "must confirm age");
  const res = await post("/api/signup", { ...creds, adult: true });
  assert.equal(res.status, 201);
  const cookie = res.headers.get("set-cookie");
  assert.match(cookie, /HttpOnly/);
  const c = cookie.split(";")[0];
  assert.equal((await post("/api/login", { ...creds, password: "wrong" })).status, 401);
  assert.equal((await post("/api/login", creds)).status, 200);

  assert.equal((await post("/api/reports", { type: "police", ...HERE }, c)).status, 201);
  const { reports } = await (await fetch(`${base}/api/reports?lat=40&lng=-83`)).json();
  assert.equal(reports.length, 1);
  assert.ok(!JSON.stringify(reports).includes("user"), "reporter is never exposed");

  const on = await fetch(`${base}/api/payouts/onboard`, { headers: { cookie: c }, redirect: "manual" });
  assert.equal(on.status, 303);
  assert.equal(stripe.calls.account.configuration.recipient.capabilities.stripe_balance.stripe_transfers.requested, true);
  assert.deepEqual(stripe.calls.link.use_case.account_onboarding.configurations, ["recipient"]);

  assert.equal((await fetch(`${base}/api/admin/payouts`)).status, 401);
  assert.equal((await fetch(`${base}/api/admin/payouts`, { headers: { authorization: "Bearer s3cret" } })).status, 200);
});
