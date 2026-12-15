# GoldScalperProp — XAUUSD scalper for MetaTrader 5 (prop-firm safe)

An Expert Advisor (EA) that scalps gold with the trend. It has a risk guard
built to keep a prop-firm challenge or funded account inside the rules.

**Not financial advice. Nothing here guarantees a profit.** Backtest it, then
run it on a demo or free trial for at least 2 weeks before using it on a paid
challenge.

## How it trades
1. **Trend (M15):** EMA 50 above EMA 200 and price above EMA 50 → buys only. The reverse → sells only.
2. **Entry (M5):** It waits for a pullback. RSI(7) drops below 35 and then
   crosses back up on a bullish candle (sells are the mirror image, at 65).
3. **Exits:** It sets a hard SL of 1.5×ATR and a TP of 2×ATR on every trade.
   At +1×ATR it moves the SL to breakeven. From +1.3×ATR it trails the SL.
4. **Filters:** session hours, max spread, a minimum and maximum ATR, and a
   high-impact USD news blackout.

Think of it like a surfer. The trend is the tide, the pullback is waiting for
a wave, and the risk guard is the lifeguard who pulls you out before you drown.

## Prop-firm protections
| Rule | What the EA does |
|---|---|
| Daily loss limit | Checks **equity** (open P/L included) every tick and every second. Closes everything at 4% by default (firm limit 5%). |
| Max drawdown | Static or trailing. Closes everything and stops for good at 8% by default (firm limit 10%). |
| Pre-trade check | It won't open a trade whose full stop-out would break either limit. |
| No grid, martingale or hedging | One position at a time, and every trade has a fixed SL and TP. |
| News | Pauses trading for 15 minutes either side of high-impact USD news, and closes any open trade. |
| Weekend holding | Closes everything on Friday at 20:00 server time. |
| Daily rollover | Closes everything daily at 23:30 server time (4:30 PM New York on GMT+2/+3 servers), before the 5 PM ET rollover with its wide spreads, swaps and firm day reset. New trades stop 30 minutes before. |
| Consistency rules | Stops for the day after +2%. Also stops after 6 trades or 3 losses in a row. |
| "Tick scalping" flags | Leaves the SL alone for the first 120 seconds of each trade. |

The limits are saved in MT5 Global Variables, so a terminal restart doesn't reset them.

## Install
1. In MT5: **File → Open Data Folder → MQL5 → Experts**. Copy `GoldScalperProp.mq5` there.
2. Open MetaEditor (F4), open the file and press **Compile** (F7).
3. In MT5, turn on **Algo Trading**. The news filter uses MT5's built-in economic
   calendar, so it needs no extra setup.
4. Drag the EA onto an **XAUUSD M5** chart. In the inputs, set **Account starting
   balance** to your challenge size (for example 100000).

## Settings to match your firm
| Input | FTMO-style | Notes |
|---|---|---|
| Max daily loss % | 4.0 | Stay about 1% under the firm's limit |
| Daily loss measured from | Balance at day reset | Use "Higher of balance/equity" if your firm says so |
| Day reset hour | Server hour of firm midnight | Many firms reset at midnight CE(S)T |
| Max overall drawdown % | 8.0 | |
| Drawdown type | Static | Use Trailing for firms with a trailing DD |
| Risk per trade % | 0.25–0.5 | Don't go over 1% |
| Commission per lot | Your broker's round-turn cost | Counted in the lot size |
| Max spread (points) | 25–40 | Depends on the broker's gold quote: 2 or 3 digits |

**Check your symbol's digits.** The ATR and spread inputs are in *points*. On a
2-digit gold quote (2650.12), 150 points = $1.50. On a 3-digit quote
(2650.123), you need about 10× the values.

## Backtest
Open the Strategy Tester (Ctrl+R) and use these settings: Expert
`GoldScalperProp`, XAUUSD, M5, **Every tick based on real ticks**, and at least
the last 12 months. The news filter can't run in the tester, so expect live
results to differ somewhat. Optimize carefully: check the result on a period
the optimizer didn't see.

## Before going live
- Check that your firm allows EAs, and read its rules on high-frequency trading and news trading.
- If you change the magic number, the risk tracking starts fresh.
- If the max drawdown guard fires, the EA stays stopped. To reset it, remove the EA and add it again with a new starting balance.
