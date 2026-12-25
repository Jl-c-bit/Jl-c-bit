// All tunable numbers live here. Money is always integer cents.
const int = (v, d) => (v !== undefined && v !== "" && Number.isInteger(+v) && +v >= 0 ? +v : d);

export const TYPES = {
  police: { label: "Police", cents: 10, ttlMin: 45 },
  crash: { label: "Crash", cents: 15, ttlMin: 90 },
  hazard: { label: "Hazard", cents: 10, ttlMin: 120 },
  closure: { label: "Road closed", cents: 15, ttlMin: 720 },
  roadworks: { label: "Roadworks", cents: 5, ttlMin: 1440 },
  pothole: { label: "Pothole", cents: 5, ttlMin: 10080 },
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
    confirmCents: int(env.CONFIRM_CENTS, 1),
    userDailyCapCents: int(env.USER_DAILY_CAP_CENTS, 300),
    globalDailyBudgetCents: int(env.GLOBAL_DAILY_BUDGET_CENTS, 5000),
    holdHours: int(env.HOLD_HOURS, 24),
    minCashoutCents: Math.max(1, int(env.MIN_CASHOUT_CENTS, 500)),
    reportsPerHour: int(env.REPORTS_PER_HOUR, 20),
    duplicateRadiusM: 150,
    voteRadiusM: 500,
    maxAccuracyM: 150,
    maxSpeedKmh: 250,
    pairLimitPerWeek: 3, // one driver can only help pay the same reporter this often
  };
}
