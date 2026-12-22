// -----------------------------------------------------------------------------
// Tally Pro checkout (https://<your-site>/tally/)
//
//   POST /tally/api/checkout            -> { url }  Stripe-hosted Checkout page
//   GET  /tally/api/verify?session_id=  -> { paid }
//
// Payments stay OFF until both are set in Netlify's environment variables:
//   STRIPE_SECRET_KEY   (already used by the shop; sk_test_ or sk_live_)
//   TALLY_PAYMENTS_ON=1 (the on switch for Tally only)
// Optional: TALLY_PRICE_CENTS (default 2900 = A$29). Keep tally/config.js's
// label in step with it.
//
// No trade data ever reaches this function; it only creates and checks a
// one-off payment.
// -----------------------------------------------------------------------------
import Stripe from "stripe";

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export const SESSION_RE = /^cs_(test|live)_[A-Za-z0-9]{10,}$/;

export function checkoutParams(origin, cents) {
  return {
    mode: "payment",
    line_items: [{
      quantity: 1,
      price_data: {
        currency: "aud",
        unit_amount: cents,
        product_data: {
          name: "Tally Pro: 2026–27 crypto tax report",
          description: "Unlimited disposals, accountant-ready PDF report and CSV for the 2026–27 financial year.",
        },
      },
    }],
    payment_intent_data: { statement_descriptor_suffix: "TALLY" },
    success_url: `${origin}/tally/?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/tally/`,
    metadata: { app: "tally", fy: "2026-27" },
  };
}

export default async (req) => {
  const key = Netlify.env.get("STRIPE_SECRET_KEY")?.trim();
  const url = new URL(req.url);

  if (req.method === "POST" && url.pathname === "/tally/api/checkout") {
    if (!key || Netlify.env.get("TALLY_PAYMENTS_ON") !== "1") return json({ error: "Payments are not open yet" }, 503);
    const cents = Number.parseInt(Netlify.env.get("TALLY_PRICE_CENTS") || "2900", 10);
    if (!(cents >= 100 && cents <= 100000)) return json({ error: "Price is not set up correctly" }, 500);
    try {
      const session = await new Stripe(key).checkout.sessions.create(checkoutParams(url.origin, cents));
      return json({ url: session.url });
    } catch (err) {
      console.error("tally checkout error:", err.type || err.name, err.message);
      return json({ error: "Checkout is unavailable right now. Please try again." }, 502);
    }
  }

  if (req.method === "GET" && url.pathname === "/tally/api/verify") {
    if (!key) return json({ paid: false, error: "Payments are not set up yet" }, 503);
    const id = url.searchParams.get("session_id") || "";
    if (!SESSION_RE.test(id)) return json({ paid: false, error: "Invalid session" }, 400);
    try {
      const s = await new Stripe(key).checkout.sessions.retrieve(id);
      if (s.metadata?.app !== "tally") return json({ paid: false, error: "Not found" }, 404);
      return json({ paid: s.payment_status === "paid" });
    } catch (err) {
      if (err.statusCode === 404 || err.code === "resource_missing") return json({ paid: false, error: "Not found" }, 404);
      console.error("tally verify error:", err.type || err.name, err.message);
      return json({ paid: false, error: "Couldn't check the payment" }, 502);
    }
  }

  return json({ error: "Not found" }, 404);
};

export const config = { path: ["/tally/api/checkout", "/tally/api/verify"] };
