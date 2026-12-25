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

## How pay works

| Report | Tip |
|---|---|
| Crash, road closed | 15c |
| Police, hazard | 10c |
| Roadworks, pothole | 5c |
| Confirming someone's report | 1c |

1. A report earns nothing until 2 independent drivers confirm it from within 500 m.
2. The tip is held 24 hours, then becomes available.
3. At $5 the driver can cash out. An admin approves it, then Stripe sends it.

Rates are in `lib/config.js`; limits are environment variables.

Fraud limits: votes from the reporter's IP never count towards pay, the same driver can help pay the same reporter 3 times a week, impossible jumps in location are refused, and there are daily caps per driver ($3) and overall ($50). A browser can still fake GPS, so review cash-outs and keep the overall cap at a level you can afford to lose.

## Before launch

- **Police reports** are restricted or illegal in some countries. Set `POLICE_REPORTS=off` there, and get local legal advice.
- **Taxes:** you may have to report what you pay drivers.
- **Still missing:** email verification, password reset, terms and privacy pages (you store location data), and any income to fund the tips.
