# OilTrendProp — crude oil (WTI / Brent) EA for MetaTrader 5 (prop-firm safe)

An intraday trend-pullback bot for crude oil. It has the same prop-firm risk
guard as the gold and silver bots, plus handling for the things that make oil
different.

**Not financial advice. Nothing here guarantees a profit.** Backtest it, then
demo it for at least 2 weeks before using it on a paid challenge.

## How it trades
1. **Trend (M15):** EMA 50 vs EMA 200 sets the direction. **ADX must be 20 or
   higher**, so the bot only trades when oil is actually trending, not
   drifting sideways.
2. **Entry (M5):** It waits for a pullback. RSI(7) dips below 40 and crosses
   back up on a bullish candle (sells are the mirror image, at 60). Oil
   pullbacks are shallower than gold's, so the levels are tighter.
3. **Exits:** a stop loss of 2 × ATR and a take profit of 3 × ATR. The stop
   moves to breakeven at +1 ATR and trails from +1.5 ATR. Oil trends tend to
   run, so the take profit is wider.

## What's special for oil
| Problem | What the bot does |
|---|---|
| **Weekly EIA inventory report** (Wednesday 10:30 New York) can move oil $1+ in seconds | No trading from 30 min before to 30 min after, and any open trade is closed. This is a clock rule, so it also works in backtests. |
| OPEC meetings and other crude news | Live, the MT5 calendar blocks any event with "Crude" or "OPEC" in its name, plus all high-impact USD news. |
| Monthly contract roll causes price gaps | Skips a bar that gapped more than 1.5 × ATR, or spiked more than 3 × ATR. |
| Large overnight swaps and gaps | Closes everything at 22:00 server time each day. New trades stop an hour before. |
| Brokers quote oil to 2 or 3 decimals | Spread, ATR, slippage and breakeven are set **in dollars per barrel**, so the same settings work for both. |
| Contract size differs (100 or 1,000 barrels) | Lot size is worked out from the broker's own profit maths, so the % risk stays correct. |

Think of the EIA report like a bridge that opens at the same time every
Wednesday. You don't need to predict the boats; you just stay off the bridge
for those few minutes.

## Prop-firm protections (same as the gold and silver bots)
- **Limits:** a daily loss limit (4% by default) and a max drawdown limit (8%, static or trailing), checked against equity on every tick and every second.
- **Pre-trade check:** it won't open a trade if hitting its stop loss would break either limit.
- **Safe trading:** one position at a time, a hard SL and TP on every trade, and no grid, martingale or hedging.
- **Pauses:** daily profit stop (+2%), loss-streak stop (3 in a row), at most 4 trades a day, and Friday close.
- **Restarts:** the limits survive a terminal restart.

## Install
1. Copy `OilTrendProp.mq5` to **MQL5 → Experts** and compile it in MetaEditor (F7).
2. Drag it onto an **M5 oil chart**. Your broker may call it USOIL, XTIUSD,
   WTI, CL-OIL, UKOIL, XBRUSD or BRENT.
3. Set **Account starting balance** to your challenge size.
4. **Check the EIA time.** The default of 17:30 is right for most prop-firm
   servers, which run at GMT+2 in winter and GMT+3 in summer. If your
   server's clock is different, set **EIA release in SERVER time** to 10:30
   New York time converted to your server's time.

**You can run it with the gold and silver bots.** Each has its own magic
number. But they share one account's daily loss limit, so lower each bot's
**Risk per trade %**. For three bots, use about a third of the usual risk each.

## Backtest
Open the Strategy Tester and use these settings: your oil symbol, M5,
**Every tick based on real ticks**, at least 12 months. The EIA blackout and
the gap filter work in the tester. The OPEC/news calendar filter doesn't.
When a US holiday falls early in the week, the EIA report moves to Thursday.
The calendar filter catches that live, but the clock rule doesn't.
