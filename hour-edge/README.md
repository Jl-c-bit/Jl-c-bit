# HourEdgeFX — USDJPY time-of-day pattern EA for MetaTrader 5

An original Expert Advisor built around the idea of **intraday directional
patterns**. Some hours of the day have historically leaned one way, for
example because of the Tokyo fix, the London open or US data times. The EA
finds those hours, trades them for a short fixed time, and never holds a trade
overnight.

**Not financial advice. Nothing here guarantees a profit.** Backtest it and
demo it before you put a challenge fee on it.

## How it works
Once a day, it studies the last 250 days of H1 history (closed bars only, so
nothing from the future leaks in). For every GMT hour it measures:

| Check | Default | Why |
|---|---|---|
| Average move in one direction | ≥ 2 × trading costs | The edge must pay the spread and commission |
| t-statistic | ≥ 2.5 | The move must be unlikely to be random noise |
| Hit rate | ≥ 54% of days | The hour must lean the right way most days |
| Stability | Same direction in both halves of the history | Filters out patterns that have already faded |

The hours that pass, up to 3 a day and not overlapping, become **today's
schedule**, shown on the chart. At each scheduled hour it opens a trade in the
learned direction, with a hard stop loss of 1.5 × the H1 ATR. It closes the
trade after the holding time (1 hour by default).

Think of it like a café owner who notices that, at 8am on most weekdays, a
queue forms. They don't know *why* every day, but the pattern held over the
past year, in both the first and second half. So they staff up at 8am, and
stop if the queue stops showing up.

## Features
| Feature | Details |
|---|---|
| Risk levels | Low 0.25% / Medium 0.5% / High 1% per trade, or a custom % |
| Daily drawdown protection | Checks equity every tick and every second. Closes all trades at the limit (4% default). |
| Max drawdown guard | Static or trailing. 8% by default. |
| Stops | Every trade has a stop loss. One position at a time. No grid or martingale. |
| No overnight or weekend trades | Everything is closed by 20:00 GMT. Friday's late slots are skipped. |
| News filter | Skips high-impact news for **both** currencies (USD and JPY) and closes open trades |
| Broker time | Measures the GMT offset automatically when live. For backtests, enter the manual winter/summer offsets. |
| FIFO mode | Always closes the oldest position first, as US brokers require |
| Trade randomization | On by default. Entry happens 0–4 random minutes after the hour, with a new delay each day. Exit moves randomly by up to ±5 minutes. An optional lot jitter only ever makes the size *smaller*. The no-overnight cut-off and the risk limits always come first. |
| Spread filter, daily trade cap | 20 points max spread, 3 trades a day by default |

## Install
1. In MT5: **File → Open Data Folder → MQL5 → Experts**. Copy `HourEdgeFX.mq5` there.
2. Open MetaEditor (F4), open the file and press **Compile** (F7).
3. Turn on **Algo Trading** and drag the EA onto a **USDJPY chart (any timeframe)**.
4. Set **Account starting balance** to your challenge size, then pick a risk level.

## Broker time — important
The patterns are learned in GMT. If the broker's offset is wrong, the EA
trades the wrong hours.
- **Live:** leave it on *Automatic*. The panel shows the offset it detected.
- **Backtest:** switch to *Manual* and enter your broker's offsets. Most prop
  firms' servers run at GMT+2 in winter and GMT+3 in summer. Your broker's
  support or website will tell you.

## Backtest
Open the Strategy Tester and use these settings: USDJPY, **Every tick based on
real ticks**, at least 2 years. The EA needs 250 days of history *before* the
test start date, so start the test 1 year after your oldest data. The news
filter can't run in the tester.

Things to try in the optimizer: `Holding time` (1–3), `Min t-statistic`
(2.0–3.5) and `Lookback days` (120–500). Always confirm the result on a
period the optimizer didn't see.

## Honest limits
- A pattern from the past can stop working at any time. The daily re-learning
  helps, but it can't prevent losing streaks.
- On some days no hour passes the filters, and the EA won't trade. That's
  intended.
- Check your firm's rules on EAs and news trading before you run it on a
  funded account.
