import Stripe from "stripe";
import { loadConfig } from "./lib/config.js";
import { createStore } from "./lib/store.js";
import { createApp } from "./lib/app.js";

const cfg = loadConfig();
if (/^(sk|rk)_live_/.test(cfg.stripeKey) && !cfg.persistent) {
  // A wiped database would forget what drivers are owed and who has paid.
  console.error("Refusing to start with a live Stripe key: put DB_PATH on a persistent disk, then set PERSISTENT_DISK=1.");
  process.exit(1);
}
const store = createStore(cfg);
if (cfg.demo) await (await import("./lib/demo.js")).seedDemo(store);
const stripe = cfg.stripeKey ? new Stripe(cfg.stripeKey) : null;
createApp({ cfg, store, stripe }).listen(cfg.port, () => {
  console.log(`TarmacTip on http://localhost:${cfg.port}${cfg.demo ? "  (demo: you@demo.example / demo-driver-1)" : ""}`);
  if (!cfg.mapboxToken) console.log("MAPBOX_TOKEN not set: using OpenStreetMap tiles; search and directions are off.");
  if (!stripe) console.log("STRIPE_SECRET_KEY not set: drivers earn a balance but can't cash out.");
});
