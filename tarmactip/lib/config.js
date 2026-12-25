// All tunable numbers live here. Money is always integer cents.
const int = (v, d) => (v !== undefined && v !== "" && Number.isInteger(+v) && +v >= 0 ? +v : d);

export const TYPES = {
  police: { label: "Police", cents: 50, ttlMin: 45 },
  crash: { label: "Crash", cents: 100, ttlMin: 90 },
  hazard: { label: "Hazard", cents: 50, ttlMin: 120 },
  closure: { label: "Road closed", cents: 100, ttlMin: 720 },
  roadworks: { label: "Roadworks", cents: 25, ttlMin: 1440 },
  pothole: { label: "Pothole", cents: 25, ttlMin: 10080 },
};

export function loadConfig(env = process.env) {
  const demo = env.DEMO === "1";
  const types = { ...TYPES };
  // Some countries ban sharing police/camera locations; switch the category off there.
  if (env.POLICE_REPORTS === "off") delete types.police;
  return {
    demo,
    types,
    dbPath: demo ? ":memory:" : env.DB_PATH || "tarmactip.db",
    port: int(env.PORT, 4300),
    publicUrl: (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || "").replace(/\/$/, ""),
    trustProxy: int(env.TRUST_PROXY, 0),
    mapboxToken: env.MAPBOX_TOKEN || "",
    stripeKey: demo ? "" : env.STRIPE_SECRET_KEY || "",
    payoutCountry: (env.PAYOUT_COUNTRY || "us").toLowerCase(),
    currency: (env.CURRENCY || "usd").toLowerCase(),
    adminToken: env.ADMIN_TOKEN || "",
    confirmationsNeeded: Math.max(1, int(env.CONFIRMATIONS_NEEDED, 2)),
    confirmCents: int(env.CONFIRM_CENTS, 5),
    userDailyCapCents: int(env.USER_DAILY_CAP_CENTS, 1000),
    globalDailyBudgetCents: int(env.GLOBAL_DAILY_BUDGET_CENTS, 5000),
    holdHours: int(env.HOLD_HOURS, 24),
    minCashoutCents: Math.max(1, int(env.MIN_CASHOUT_CENTS, 1000)),
    // ---- Where tips come from ----
    // Income is split after card fees (and GST if registered). Drivers' share goes
    // into the tip fund; tips are only ever promised from money already in it.
    fundSharePct: Math.min(100, int(env.FUND_SHARE_PCT, 50)),
    // Set aside on top of each tip for Stripe's payout fees (about $2.28 on a $10 cash-out).
    payoutFeePct: int(env.PAYOUT_FEE_PCT, 25),
    cardFeePct: 5, // deliberately above Stripe's usual rates so the split never overstates income
    cardFeeCents: 30,
    gstRegistered: env.GST_REGISTERED === "1",
    plusCents: int(env.PLUS_PRICE_CENTS, 499),
    webhookSecret: env.STRIPE_WEBHOOK_SECRET || "",
    persistent: env.PERSISTENT_DISK === "1",
    reportsPerHour: int(env.REPORTS_PER_HOUR, 20),
    duplicateRadiusM: 150,
    voteRadiusM: 500,
    maxAccuracyM: 150,
    maxSpeedKmh: 250,
    pairLimitPerWeek: 3, // one driver can only help pay the same reporter this often
  };
}
