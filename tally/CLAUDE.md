# Tally: Aussie Crypto Tax Estimator

Josh's rule: every change or decision on Tally goes in this file, and he gets the updated files.

## What it is
A static web page at `/tally/` on the main Netlify site (built by the root `netlify.toml`).
It estimates Australian tax on crypto disposals for FY 2026–27. A "selling shovels" product:
useful to crypto holders whether the market is up or down. Trades never leave the browser.

## Files
- `core.js`: pure logic (tax brackets, 50% discount, loss ordering, CSV import + FIFO, paywall rules, CSV export). Tested.
- `app.js`: the page. `index.html`, `styles.css`, `icon.svg`.
- `config.js`: price label, support email, preview-only demo unlock.
- `test/`: `npm test` (node --test), 19 tests.
- Payments: `connect-demo/netlify/functions/tally-checkout.mjs` (routes `/tally/api/checkout` and `/tally/api/verify`).

## Tax rules used (2026–27 resident)
0% to $18,200 · 15% to $45,000 · 30% to $135,000 · 37% to $190,000 · 45% above, plus 2% Medicare levy.
The 15% rate drops to 14% from 1 July 2027. Discount needs 12 months held, not counting buy and sell days.
Losses go against non-discountable gains first. Not included: offsets (LITO), Medicare levy surcharge,
HELP debt, personal-use assets, staking/airdrop income. Coin-to-coin swaps in a CSV are skipped with a note.

## Paywall (decided Dec 2026)
- **Free:** full estimate for up to 3 disposals, plus the "Sell now or wait?" tab.
- **Tally Pro, A$29 one-off for FY 2026–27:** unlimited disposals, accountant PDF report (print), CSV of disposals.
- Over 3 disposals without Pro: the totals show a lock and the extra rows are greyed. No wrong numbers shown.
- Checkout is Stripe-hosted (Stripe account "Streaklyapp"; card statements show the suffix TALLY).
- After paying, Stripe sends the buyer back to `/tally/?session_id=cs_...`; the function checks it with Stripe
  and the page remembers it in localStorage. "Copy unlock link" lets them unlock another device.
- **Payments stay off until Josh says yes:** they need `TALLY_PAYMENTS_ON=1` in Netlify env vars
  (plus the existing `STRIPE_SECRET_KEY`). Optional `TALLY_PRICE_CENTS` (default 2900). Keep `config.js` label in step.

## Rules
- Always show "general information only, not tax advice" and point people to a registered tax agent.
- Keep the language plain and Aussie-friendly.
- Never upload trade data. Only the payment goes to Stripe.

## Before taking real money
- Set `SUPPORT_EMAIL` in `config.js` (a business email, not a personal one).
- Add a short refund line and terms/privacy page (Australian Consumer Law guarantees still apply).
- Consider renaming the Stripe public business name, since receipts say "Streaklyapp".

## Ideas / next steps
- Test CSV import against real CoinSpot, Swyftx, Independent Reserve, Binance AU and Kraken exports; add presets.
- Treat crypto-to-crypto swaps as a disposal plus an acquisition.
- Financial year selector (2025–26 at 16%, 2026–27 at 15%).
- Launch push before tax time (returns due 31 Oct 2027): Reddit r/AusFinance and r/CryptoAustralia, short videos.
