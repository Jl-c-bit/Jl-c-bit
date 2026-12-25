# TarmacTip

A community road map that pays drivers for reports **other drivers confirm**. It is an original app: it isn't affiliated with, or built from, any other navigation product.

- Live map of police, crashes, hazards, closures, roadworks and potholes
- One-tap reports; "Still there / Gone" votes when you're near one
- Destination search, traffic-aware routes, steps, automatic re-routing, count of reports ahead
- Earnings wallet, Stripe payouts to a bank account, admin review page (`/admin.html`)

## Try it

```sh
npm install
npm run demo   # http://localhost:4300, sign in as you@demo.example / demo-driver-1
npm test
```

Demo data lives in memory. Click the map to move yourself. Add `MAPBOX_TOKEN=pk...` for search and directions.

## Run it for real

Copy `.env.example` to `.env`, fill it in, then `npm start`. It needs:

- **HTTPS**, or phones won't share their location.
- **A persistent disk** for `DB_PATH`. The database holds what you owe people; on a host that wipes its disk you lose it.
- **One server process.** SQLite and the login limiter assume it.
- **`TRUST_PROXY`** set to the number of proxies in front (Render: 1). If wrong, all drivers appear to share one IP and nobody gets paid.
- **Stripe Connect** enabled, and enough Stripe balance to cover payouts. Test with an `sk_test_` key first.

## How the money works

Tips are only ever promised from income already received. Nothing is paid from the owner's pocket by design.

1. **Income:** TarmacTip Plus ($4.99/month) and local sponsors.
2. **Split:** card fees (and GST if `GST_REGISTERED=1`) come off, then 50% goes to the driver tip fund and 50% to the owner. Change with `FUND_SHARE_PCT`.
3. **Promise:** when a driver reports, the tip is reserved from the fund. If the fund can't cover it, the button says "No tip right now" *before* they tap.
4. **Pay:** 2 independent drivers confirm within 500 m, the tip is credited, and it can be cashed out after a 24-hour hold. Unconfirmed reports release their reservation.
5. **Payout fees:** 25% on top of each tip is set aside for Stripe's payout fees, so cash-outs are free to drivers. The $10 minimum keeps that enough.

| Report | Tip | Fund cost |
|---|---|---|
| Crash, road closed | $1.00 | $1.38 |
| Police, hazard | $0.50 | $0.75 |
| Roadworks, pothole | $0.25 | $0.44 |

Fund cost includes 5c for each of the 2 confirming drivers. One $4.99 member puts about $2.22 in the fund: roughly 3 police tips a month. A $99 sponsor puts in about $46.

Refunds and chargebacks take the drivers' share back out. If that money was already spent, the fund goes negative and tips pause until it recovers.

**Owner rules**
- In Stripe, set your bank payouts to **manual**. `/admin.html` shows how much must stay in Stripe for drivers. Automatic payouts would send their money to you.
- Add sponsors on the admin page only after they've paid.
- Stripe dispute fees, hosting and income tax come out of your share.

**Stripe setup:** add a webhook endpoint at `https://YOUR-SITE/webhooks/stripe` for `invoice.paid`, `charge.refunded` and `charge.dispute.created`, and put its signing secret in `STRIPE_WEBHOOK_SECRET`. Plus can't be bought until that's set. A live key is refused until `PERSISTENT_DISK=1`.

Fraud limits: votes from the reporter's IP never count towards pay, the same driver can help pay the same reporter 3 times a week, impossible jumps in location are refused, and tips are capped daily per driver ($10) and overall ($50). A browser can still fake GPS, so review cash-outs.

## Before launch

- **Police reports** are restricted or illegal in some countries. Set `POLICE_REPORTS=off` there, and get local legal advice.
- **Taxes:** you may have to report what you pay drivers.
- **Still missing:** email verification, password reset, and terms and privacy pages (you store location data and sell a subscription).
