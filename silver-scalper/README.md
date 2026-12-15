# SilverScalperProp — XAGUSD scalper for MetaTrader 5 (prop-firm safe)

The silver version of `gold-scalper`. It uses the same trend-pullback strategy
and the same prop-firm risk guard, retuned for silver, plus a **gold
confirmation filter**.

**Not financial advice. Nothing here guarantees a profit.** Backtest it, then
demo it for at least 2 weeks before using it on a paid challenge.

## What's different from the gold bot
| | Gold bot | Silver bot | Why |
|---|---|---|---|
| Stop loss | 1.5 × ATR | 1.8 × ATR | Silver's wicks are sharper and would hit tight stops |
| Take profit | 2.0 × ATR | 2.4 × ATR | Keeps the reward-to-risk ratio about the same |
| Risk per trade | 0.5% | 0.4% | Silver moves around more |
| ATR range (points) | 150–1500 | 40–400 | Silver is quoted at 3 digits (30.123) |
| Max spread | 35 points | 40 points | Silver's spreads are wider relative to its price |
| Session | 09–20 server time | 09–19 server time | Silver liquidity thins out earlier |
| Trades per day | 6 | 5 | |
| **Gold filter** | — | On | See below |

### Gold confirmation filter
Silver usually follows gold. Before each trade, the bot checks gold's trend on
the same timeframe and EMAs, and only takes the silver trade if gold points
the same way. If gold disagrees, the panel shows "Gold disagrees - standing
aside".

Think of it like a small boat sailing next to a big ship. When both are
heading the same way, the small boat rides in the ship's wake. When they
point in different directions, the water gets choppy, so the bot stays in
harbour.

It finds your broker's gold symbol automatically. For example, on
`XAGUSD.pro` it uses `XAUUSD.pro`. If it can't, type the name into **Gold
symbol**, or turn the filter off.

## Prop-firm protections (same as the gold bot)
- **Limits:** a daily loss limit (4% by default) and a max drawdown limit (8%, static or trailing), checked against equity on every tick and every second.
- **Pre-trade check:** it won't open a trade if hitting its stop loss would break either limit.
- **Safe trading:** one position at a time, a hard SL and TP on every trade, and no grid, martingale or hedging.
- **Pauses:** high-impact USD news, Friday close, a daily profit stop, a loss-streak stop, and a daily trade cap.
- **Daily close:** everything is closed at 23:30 server time (4:30 PM New York on GMT+2/+3 servers), before the 5 PM ET rollover. Change **Daily close** if your server keeps a different clock.
- **Restarts:** the limits survive a terminal restart.

## Install
1. Copy `SilverScalperProp.mq5` to **MQL5 → Experts** and compile it in MetaEditor (F7).
2. Drag it onto an **XAGUSD M5** chart.
3. Set **Account starting balance** to your challenge size.
4. Make sure your broker also offers gold (XAUUSD), or turn the gold filter off.

**You can run it next to the gold bot.** The two use different magic numbers,
so their trades and limits are tracked separately. But each bot's daily loss
limit only watches the account as a whole. If both run on one account, halve
each bot's **Risk per trade %**.

**Check the digits.** If your broker quotes silver at 2 digits (30.12), divide
the ATR and spread inputs by 10.

## Backtest
Open the Strategy Tester and use these settings: XAGUSD, M5, **Every tick
based on real ticks**, at least 12 months. The tester loads gold's data
automatically for the filter. The news filter can't run in the tester.
