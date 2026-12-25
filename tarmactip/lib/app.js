import express from "express";
import { fileURLToPath } from "node:url";
import { UserError } from "./store.js";
import { checkPassword, hashPassword, limiter, newToken, safeEqual, sha } from "./auth.js";
import { canReceive, onboardingUrl, sendPayout } from "./payouts.js";
import { validPoint } from "./geo.js";
import { cancelMembership, handleEvent, membershipUrl } from "./membership.js";

const SESSION_MS = 30 * 24 * 3600_000;
const dir = (p) => fileURLToPath(new URL(p, import.meta.url));

export function createApp({ cfg, store, stripe }) {
  const app = express();
  app.disable("x-powered-by");
  if (cfg.trustProxy) app.set("trust proxy", cfg.trustProxy);
  app.use((req, res, next) => {
    res.set({
      "Content-Security-Policy":
        "default-src 'self'; img-src 'self' data: https://api.mapbox.com https://tile.openstreetmap.org; " +
        "connect-src 'self' https://api.mapbox.com; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      "X-Content-Type-Options": "nosniff",
      // Tile servers need to see the site origin (token URL restrictions, OSM policy).
      "Referrer-Policy": "strict-origin-when-cross-origin",
    });
    next();
  });
  // Stripe signs the exact bytes it sent, so this route must come before JSON parsing.
  app.post("/webhooks/stripe", express.raw({ type: "application/json", limit: "1mb" }), async (req, res) => {
    if (!stripe || !cfg.webhookSecret) return res.status(503).json({ error: "Webhook isn't configured." });
    let event;
    try {
      event = stripe.webhooks.constructEvent(req.body, req.get("stripe-signature") ?? "", cfg.webhookSecret);
    } catch {
      return res.status(400).json({ error: "Bad signature." });
    }
    await handleEvent(stripe, store, event);
    res.json({ received: true });
  });
  app.use(express.json({ limit: "10kb" }));
  app.use("/vendor/leaflet", express.static(dir("../node_modules/leaflet/dist")));
  app.use("/vendor/font", express.static(dir("../node_modules/@fontsource/barlow-semi-condensed")));
  app.use(express.static(dir("../public")));

  const authLimit = limiter(20, 15 * 60_000);
  const cookie = (req) => /(?:^|;\s*)tt=([^;]+)/.exec(req.headers.cookie || "")?.[1];
  const setCookie = (req, res, token, maxAge) =>
    res.cookie("tt", token, { httpOnly: true, sameSite: "lax", secure: req.secure, maxAge, path: "/" });
  app.use("/api", (req, res, next) => {
    res.set("Cache-Control", "no-store");
    const t = cookie(req);
    req.user = t ? store.sessionUser(sha(t)) : undefined;
    next();
  });
  const signedIn = (req, res, next) => (req.user ? next() : next(new UserError(401, "Sign in first.")));
  const needStripe = (req, res, next) => (stripe ? next() : next(new UserError(503, "Cash-outs aren't switched on yet. Your balance is safe.")));
  const canSell = !!(stripe && cfg.webhookSecret); // never take money we couldn't record
  const baseUrl = (req) => cfg.publicUrl || `${req.protocol}://${req.get("host")}`;
  const pos = (b) => ({ lat: b?.lat, lng: b?.lng, accuracy: b?.accuracy });

  app.get("/healthz", (req, res) => res.send("ok"));
  app.get("/api/config", (req, res) =>
    res.json({ demo: cfg.demo, mapboxToken: cfg.mapboxToken, types: cfg.types, currency: cfg.currency,
      confirmationsNeeded: cfg.confirmationsNeeded, minCashoutCents: cfg.minCashoutCents, voteRadiusM: cfg.voteRadiusM,
      user: req.user ? { email: req.user.email } : null,
      fundSharePct: cfg.fundSharePct, plusCents: cfg.plusCents, plusOnSale: canSell }));

  // What each report pays right now, plus this user's membership. Polled by the client.
  app.get("/api/offers", (req, res) =>
    res.json({ offers: store.offers(req.user?.id), fund: store.fundStats(),
      plus: !!req.user && req.user.plus_until > Date.now() ? { until: req.user.plus_until } : null }));

  app.post("/api/plus", signedIn, async (req, res) => {
    if (!canSell) throw new UserError(503, "Plus isn't on sale yet.");
    if (req.user.plus_until > Date.now()) throw new UserError(409, "You already have Plus.");
    res.json({ url: await membershipUrl(stripe, cfg, req.user, baseUrl(req)) });
  });
  app.post("/api/plus/cancel", signedIn, needStripe, async (req, res) => {
    await cancelMembership(stripe, req.user);
    res.json({ ok: true });
  });

  app.post("/api/signup", async (req, res) => {
    if (!authLimit(req.ip)) throw new UserError(429, "Too many attempts. Try again in 15 minutes.");
    const email = String(req.body?.email ?? "").trim().toLowerCase();
    const pw = String(req.body?.password ?? "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new UserError(400, "Enter a valid email address.");
    if (pw.length < 10 || pw.length > 200) throw new UserError(400, "Use a password with at least 10 characters.");
    if (req.body?.adult !== true) throw new UserError(400, "You must be 18 or over to earn with TarmacTip.");
    const id = store.createUser(email, await hashPassword(pw));
    startSession(req, res, id);
    res.status(201).json({ email });
  });
  app.post("/api/login", async (req, res) => {
    if (!authLimit(req.ip)) throw new UserError(429, "Too many attempts. Try again in 15 minutes.");
    const u = store.userByEmail(String(req.body?.email ?? "").trim().toLowerCase());
    if (!(await checkPassword(String(req.body?.password ?? "").slice(0, 200), u?.pass))) throw new UserError(401, "Wrong email or password.");
    startSession(req, res, u.id);
    res.json({ email: u.email });
  });
  app.post("/api/logout", (req, res) => {
    const t = cookie(req);
    if (t) store.dropSession(sha(t));
    setCookie(req, res, "", 0);
    res.json({ ok: true });
  });
  function startSession(req, res, id) {
    const token = newToken();
    store.addSession(sha(token), id, SESSION_MS);
    setCookie(req, res, token, SESSION_MS);
  }

  app.get("/api/reports", (req, res) => {
    const p = { lat: parseFloat(req.query.lat), lng: parseFloat(req.query.lng) };
    if (!validPoint(p)) throw new UserError(400, "Bad location.");
    const radius = Math.min(Math.max(parseFloat(req.query.radius) || 20_000, 500), 100_000);
    const plus = req.user?.plus_until > Date.now();
    res.json({ reports: store.listNear(p, radius, req.user?.id), sponsors: plus ? [] : store.sponsorsNear(p, radius) });
  });
  app.post("/api/reports", signedIn, (req, res) =>
    res.status(201).json(store.report(req.user.id, req.body?.type, pos(req.body), req.ip)));
  app.post("/api/reports/:id/vote", signedIn, (req, res) => {
    if (typeof req.body?.there !== "boolean") throw new UserError(400, "Say whether it's still there.");
    res.json({ report: store.vote(req.user.id, Number(req.params.id) || 0, req.body.there, pos(req.body), req.ip) });
  });

  app.get("/api/earnings", signedIn, async (req, res) => {
    let ready = false;
    if (stripe && req.user.stripe_account) ready = await canReceive(stripe, req.user.stripe_account).catch(() => false);
    res.json({ ...store.earnings(req.user.id), payoutsEnabled: !!stripe, payoutReady: ready });
  });
  app.get("/api/payouts/onboard", signedIn, needStripe, async (req, res) =>
    res.redirect(303, await onboardingUrl(stripe, store, cfg, req.user, baseUrl(req))));
  app.post("/api/payouts", signedIn, needStripe, async (req, res) => {
    if (!(await canReceive(stripe, req.user.stripe_account))) throw new UserError(409, "Set up your payout account first.");
    res.status(201).json(store.requestPayout(req.user.id));
  });

  const adminLimit = limiter(100, 15 * 60_000);
  const admin = express.Router();
  admin.use((req, res, next) => {
    if (!cfg.adminToken) throw new UserError(503, "Set ADMIN_TOKEN on the server to use the admin page.");
    if (!adminLimit(req.ip)) throw new UserError(429, "Too many requests.");
    if (!safeEqual((req.get("authorization") || "").replace(/^Bearer /, ""), cfg.adminToken)) throw new UserError(401, "Wrong admin token.");
    next();
  });
  admin.get("/payouts", (req, res) => res.json({ payouts: store.openPayouts() }));
  admin.post("/payouts/:id/approve", needStripe, async (req, res) => res.json(await sendPayout(stripe, store, cfg, Number(req.params.id) || 0)));
  admin.post("/payouts/:id/reject", (req, res) => {
    if (!store.refundPayout(Number(req.params.id) || 0, "review", "rejected", "Rejected by admin")) throw new UserError(409, "Only payouts waiting for review can be rejected.");
    res.json({ status: "rejected" });
  });
  admin.get("/finance", (req, res) => res.json(store.finance()));
  admin.post("/sponsors", (req, res) => {
    const b = req.body ?? {};
    const str = (v, max) => String(v ?? "").trim().slice(0, max);
    const s = { name: str(b.name, 60), blurb: str(b.blurb, 120), url: str(b.url, 300), ref: str(b.ref, 100),
      lat: Number(b.lat), lng: Number(b.lng), days: Number(b.days), paidCents: Number(b.paidCents) };
    if (!s.name || !s.ref || !/^https:\/\/[^\s]+$/.test(s.url)) throw new UserError(400, "Name, https link and payment reference are required.");
    if (!validPoint(s) || !Number.isInteger(s.days) || s.days < 1 || s.days > 366) throw new UserError(400, "Check the location and number of days.");
    if (!Number.isInteger(s.paidCents) || s.paidCents < 100) throw new UserError(400, "Enter the amount they already paid.");
    res.status(201).json({ id: store.addSponsor(s) });
  });
  admin.post("/users/:id/ban", (req, res) => res.json({ banned: store.ban(Number(req.params.id) || 0) }));
  app.use("/api/admin", admin);

  app.use("/api", (req, res) => res.status(404).json({ error: "Not found." }));
  app.use((err, req, res, next) => {
    const status = err instanceof UserError ? err.status : err.type?.startsWith("entity.") ? 400 : 500;
    if (status === 500) console.error(err);
    res.status(status).json({ error: err instanceof UserError ? err.message : status === 400 ? "Bad request." : "Something went wrong. Try again." });
  });
  return app;
}
