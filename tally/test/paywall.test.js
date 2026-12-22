import { test } from "node:test";
import assert from "node:assert/strict";
import { FREE_TRADE_LIMIT, paywall, isSessionId, disposalsCSV } from "../core.js";

test("free covers up to the limit, then locks", () => {
  assert.deepEqual(paywall(0, false), { locked: false, overBy: 0 });
  assert.deepEqual(paywall(FREE_TRADE_LIMIT, false), { locked: false, overBy: 0 });
  assert.deepEqual(paywall(FREE_TRADE_LIMIT + 2, false), { locked: true, overBy: 2 });
  assert.deepEqual(paywall(50, true), { locked: false, overBy: 0 });
});

test("only real Stripe Checkout session ids are accepted", () => {
  assert.ok(isSessionId("cs_test_a1B2c3D4e5F6g7"));
  assert.ok(isSessionId("cs_live_a1B2c3D4e5F6g7"));
  assert.ok(!isSessionId("cs_test_short"));
  assert.ok(!isSessionId("pi_123456789012345"));
  assert.ok(!isSessionId("cs_live_abc/../x123456"));
  assert.ok(!isSessionId(undefined));
});

test("disposals CSV has a header, escapes commas and flags the discount", () => {
  const csv = disposalsCSV([
    { coin: "BTC", bought: "2025-01-01", sold: "2026-08-01", cost: 1000, proceeds: 3000.456 },
    { coin: "A,B", bought: "2026-07-05", sold: "2026-09-01", cost: 500, proceeds: 200 },
  ]);
  const lines = csv.trim().split("\n");
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^Coin,Acquired,Disposed/);
  assert.equal(lines[1], "BTC,2025-01-01,2026-08-01,1000.00,3000.46,2000.46,Yes");
  assert.equal(lines[2], '"A,B",2026-07-05,2026-09-01,500.00,200.00,-300.00,No');
});
