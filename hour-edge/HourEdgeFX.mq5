//+------------------------------------------------------------------+
//|                                                  HourEdgeFX.mq5   |
//|  Intraday time-of-day pattern EA (built for USDJPY).              |
//|                                                                    |
//|  Each day it studies the last N days of H1 history and asks:      |
//|  "At which GMT hours has price tended to move the same way?"      |
//|  It keeps only hours whose edge is statistically strong, stable   |
//|  in both halves of the history and larger than trading costs,     |
//|  then trades those hours for a fixed holding time.                |
//|                                                                    |
//|  - Uses only data from BEFORE the current bar (no look-ahead).    |
//|  - One position at a time, hard stop loss on every trade.         |
//|  - Nothing held overnight or over the weekend.                    |
//|  - Prop-firm guard: daily loss, max drawdown, news, spread.       |
//|                                                                    |
//|  Not financial advice. Backtest and demo-test before live use.    |
//+------------------------------------------------------------------+
#property copyright "HourEdgeFX"
#property version   "1.00"
#property description "Learns intraday hourly direction patterns and trades them with a prop-firm risk guard."

#include <Trade\Trade.mqh>

//--- enums -----------------------------------------------------------
enum ENUM_RISK_LEVEL
  {
   RISK_LOW = 0,      // Low (0.25% per trade)
   RISK_MEDIUM = 1,   // Medium (0.5% per trade)
   RISK_HIGH = 2,     // High (1.0% per trade)
   RISK_CUSTOM = 3    // Custom (use Custom risk %)
  };

enum ENUM_GMT_MODE
  {
   GMT_AUTO = 0,      // Automatic (live trading only)
   GMT_MANUAL = 1     // Manual winter/summer offsets (use for backtests)
  };

enum ENUM_DAILY_REF
  {
   DAILY_REF_BALANCE = 0,     // Balance at day reset (FTMO style)
   DAILY_REF_MAX_BAL_EQ = 1   // Higher of balance/equity at reset
  };

enum ENUM_DD_MODE
  {
   DD_STATIC = 0,             // Static: from starting balance
   DD_TRAILING = 1            // Trailing: from highest closed balance
  };

//--- inputs ----------------------------------------------------------
input group "=== Risk ==="
input ENUM_RISK_LEVEL InpRiskLevel          = RISK_MEDIUM; // Risk level
input double          InpCustomRiskPct      = 0.5;     // Custom risk % (only with Custom level)
input double          InpMaxLots            = 10.0;    // Hard cap on lot size
input double          InpCommissionPerLot   = 7.0;     // Round-turn commission per lot, account currency

input group "=== Prop firm rules (set BELOW your firm's limits) ==="
input double          InpStartBalance       = 0;       // Account starting balance (0 = auto-detect on first run)
input double          InpDailyLossPct       = 4.0;     // Max daily loss % (firm 5% -> use 4%)
input ENUM_DAILY_REF  InpDailyRef           = DAILY_REF_BALANCE; // Daily loss measured from
input int             InpDayResetHour       = 0;       // Firm's day reset hour, in SERVER time
input double          InpMaxDrawdownPct     = 8.0;     // Max overall drawdown % (firm 10% -> use 8%)
input ENUM_DD_MODE    InpDDMode             = DD_STATIC; // Drawdown type
input int             InpMaxTradesPerDay    = 3;       // Max new trades per day

input group "=== Broker time (GMT offset) ==="
input ENUM_GMT_MODE   InpGMTMode            = GMT_AUTO; // GMT offset mode
input int             InpWinterGMT          = 2;       // Manual: broker offset in winter (most brokers: +2)
input int             InpSummerGMT          = 3;       // Manual: broker offset in summer (most brokers: +3)

input group "=== Pattern learning ==="
input int             InpLookbackDays       = 250;     // Days of H1 history to study
input int             InpHoldHours          = 1;       // Holding time per trade (hours)
input int             InpMaxSlots           = 3;       // Max trading hours per day
input double          InpMinTStat           = 2.5;     // Min t-statistic (strength of the edge)
input double          InpMinHitRate         = 0.54;    // Min share of days moving the right way
input double          InpCostPoints         = 15;      // Typical spread+commission, in points
input double          InpMinEdgeVsCost      = 2.0;     // Average move must be at least this x cost
input int             InpFirstEntryGMT      = 1;       // Earliest entry hour (GMT)
input int             InpLastExitGMT        = 20;      // Everything closed by this hour (GMT) - no overnight
input int             InpEntryWindowMins    = 5;       // Enter only in the first N minutes of the hour

input group "=== Stops ==="
input int             InpATRPeriod          = 14;      // ATR period (H1)
input double          InpSL_ATR             = 1.5;     // Stop loss = H1 ATR x
input double          InpTP_ATR             = 0;       // Take profit = H1 ATR x (0 = exit on time only)

input group "=== Filters ==="
input int             InpMaxSpreadPoints    = 20;      // Max spread in points
input bool            InpNewsFilter         = true;    // Block trading around high-impact news
input int             InpNewsMinsBefore     = 30;      // Minutes before news: no trading
input int             InpNewsMinsAfter      = 30;      // Minutes after news: no trading
input bool            InpCloseBeforeNews    = true;    // Close open trade inside the news window
input bool            InpFIFOMode           = true;    // FIFO: always close oldest position first (US brokers)

input group "=== Trade randomization ==="
input bool            InpRandomize          = true;    // Randomize entry and exit times slightly
input int             InpEntryJitterMins    = 4;       // Entry delay: random 0..N minutes after the hour
input int             InpExitJitterMins     = 5;       // Exit time: random -N..+N minutes around holding time
input double          InpLotJitterPct       = 0;       // Lot size: random reduction of 0..N % (never larger than risk allows)

input group "=== Misc ==="
input ulong           InpMagic              = 4410227; // Magic number
input int             InpSlippagePoints     = 20;      // Max slippage (points)
input bool            InpShowPanel          = true;    // Show status panel on chart

//--- learned schedule ------------------------------------------------
struct Slot
  {
   int    hourGMT;     // entry hour (GMT)
   int    dir;         // +1 buy, -1 sell
   double meanPts;     // average move in points
   double tstat;
   double hitRate;
   int    samples;
   int    delayMins;   // today's random entry delay (0 when randomization is off)
  };
Slot     slots[];
datetime learnedDay = 0;

//--- globals ---------------------------------------------------------
CTrade   trade;
int      hATR = INVALID_HANDLE;
string   gvPrefix;
int      autoOffset = 0;       // live server-GMT offset (hours) measured now
bool     autoOffsetIsDST = false;
long     lastSlotKey = 0;      // stops the same slot being entered twice

// persisted guard state
double   startBalance, dayRefBalance, peakBalance;
datetime dayStart;
bool     haltedToday, haltedForever;

//+------------------------------------------------------------------+
//| Time helpers                                                      |
//+------------------------------------------------------------------+
datetime NthSunday(const int year, const int month, const int n)
  {
   datetime first = StringToTime(StringFormat("%04d.%02d.01", year, month));
   MqlDateTime d;
   TimeToStruct(first, d);
   int add = (7 - d.day_of_week) % 7;
   return first + (datetime)((add + 7 * (n - 1)) * 86400);
  }

// US daylight saving (most brokers switch GMT+2 <-> GMT+3 on these dates).
bool IsUSDST(const datetime t)
  {
   MqlDateTime dt;
   TimeToStruct(t, dt);
   datetime start = NthSunday(dt.year, 3, 2) + 2 * 3600;
   datetime end   = NthSunday(dt.year, 11, 1) + 2 * 3600;
   return t >= start && t < end;
  }

// Broker offset (hours) for a given server time.
int OffsetAt(const datetime serverTime)
  {
   bool dst = IsUSDST(serverTime);
   if(InpGMTMode == GMT_MANUAL || MQLInfoInteger(MQL_TESTER))
      return dst ? InpSummerGMT : InpWinterGMT;
   // Auto: measured offset now; assume the broker shifts 1h with US DST.
   if(dst == autoOffsetIsDST) return autoOffset;
   return dst ? autoOffset + 1 : autoOffset - 1;
  }

void MeasureAutoOffset()
  {
   if(InpGMTMode != GMT_AUTO || MQLInfoInteger(MQL_TESTER)) return;
   long diff = (long)(TimeTradeServer() - TimeGMT());
   autoOffset = (int)MathRound(diff / 3600.0);
   autoOffsetIsDST = IsUSDST(TimeTradeServer());
  }

datetime ToGMT(const datetime serverTime) { return serverTime - OffsetAt(serverTime) * 3600; }

int GMTHour(const datetime serverTime)
  {
   MqlDateTime dt;
   TimeToStruct(ToGMT(serverTime), dt);
   return dt.hour;
  }

//+------------------------------------------------------------------+
//| Persistence                                                       |
//+------------------------------------------------------------------+
string GV(const string name) { return gvPrefix + name; }
double GVGet(const string name, const double def)
  {
   if(GlobalVariableCheck(GV(name))) return GlobalVariableGet(GV(name));
   return def;
  }
void GVSet(const string name, const double v) { GlobalVariableSet(GV(name), v); }

void SaveState()
  {
   GVSet("startBal", startBalance);
   GVSet("dayRef",   dayRefBalance);
   GVSet("peak",     peakBalance);
   GVSet("dayStart", (double)dayStart);
   GVSet("haltDay",  haltedToday ? 1 : 0);
   GVSet("haltAll",  haltedForever ? 1 : 0);
  }

//+------------------------------------------------------------------+
//| Day handling & risk guard                                         |
//+------------------------------------------------------------------+
datetime CurrentDayStart()
  {
   datetime now = TimeCurrent();
   datetime d = now - (now % 86400) + InpDayResetHour * 3600;
   if(now < d) d -= 86400;
   return d;
  }

void CheckNewDay()
  {
   datetime d = CurrentDayStart();
   if(d == dayStart) return;
   dayStart = d;
   double bal = AccountInfoDouble(ACCOUNT_BALANCE);
   double eq  = AccountInfoDouble(ACCOUNT_EQUITY);
   dayRefBalance = (InpDailyRef == DAILY_REF_MAX_BAL_EQ) ? MathMax(bal, eq) : bal;
   haltedToday = false;
   SaveState();
  }

double DailyFloor() { return dayRefBalance * (1.0 - InpDailyLossPct / 100.0); }
double DrawdownFloor()
  {
   double base = (InpDDMode == DD_TRAILING) ? peakBalance : startBalance;
   return base - startBalance * InpMaxDrawdownPct / 100.0;
  }

bool RiskGuard()
  {
   double bal = AccountInfoDouble(ACCOUNT_BALANCE);
   double eq  = AccountInfoDouble(ACCOUNT_EQUITY);
   if(InpDDMode == DD_TRAILING && bal > peakBalance) { peakBalance = bal; SaveState(); }
   if(haltedForever) return false;

   if(eq <= DrawdownFloor())
     {
      CloseAll("Max drawdown guard");
      haltedForever = true;
      SaveState();
      Alert("HourEdgeFX: max drawdown guard hit. EA stopped.");
      return false;
     }
   if(haltedToday) return false;
   if(eq <= DailyFloor())
     {
      CloseAll("Daily drawdown protection");
      haltedToday = true;
      SaveState();
      Alert("HourEdgeFX: daily loss limit hit. No more trading today.");
      return false;
     }
   return true;
  }

double RiskPct()
  {
   switch(InpRiskLevel)
     {
      case RISK_LOW:    return 0.25;
      case RISK_MEDIUM: return 0.5;
      case RISK_HIGH:   return 1.0;
     }
   return InpCustomRiskPct;
  }

//+------------------------------------------------------------------+
//| Positions                                                         |
//+------------------------------------------------------------------+
bool IsMine()
  {
   return PositionGetString(POSITION_SYMBOL) == _Symbol &&
          (ulong)PositionGetInteger(POSITION_MAGIC) == InpMagic;
  }

int CountMyPositions()
  {
   int n = 0;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
      if(PositionGetTicket(i) > 0 && IsMine()) n++;
   return n;
  }

// Closes our positions; with FIFO mode the oldest goes first.
void CloseAll(const string why)
  {
   ulong    tickets[];
   datetime times[];
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong t = PositionGetTicket(i);
      if(t == 0 || !IsMine()) continue;
      int n = ArraySize(tickets);
      ArrayResize(tickets, n + 1);
      ArrayResize(times, n + 1);
      tickets[n] = t;
      times[n]   = (datetime)PositionGetInteger(POSITION_TIME_MSC);
     }
   int n = ArraySize(tickets);
   if(InpFIFOMode)   // simple insertion sort, oldest first
      for(int i = 1; i < n; i++)
         for(int j = i; j > 0 && times[j] < times[j - 1]; j--)
           {
            ulong tt = tickets[j]; tickets[j] = tickets[j - 1]; tickets[j - 1] = tt;
            datetime tm = times[j]; times[j] = times[j - 1]; times[j - 1] = tm;
           }
   for(int i = 0; i < n; i++)
     {
      if(trade.PositionClose(tickets[i]))
         PrintFormat("Closed %I64u: %s", tickets[i], why);
      else
         PrintFormat("Close %I64u failed (%s): %d", tickets[i], why, trade.ResultRetcode());
     }
  }

int TradesToday()
  {
   int n = 0;
   if(!HistorySelect(dayStart, TimeCurrent() + 60)) return 0;
   for(int i = HistoryDealsTotal() - 1; i >= 0; i--)
     {
      ulong d = HistoryDealGetTicket(i);
      if(d == 0) continue;
      if(HistoryDealGetString(d, DEAL_SYMBOL) == _Symbol &&
         (ulong)HistoryDealGetInteger(d, DEAL_MAGIC) == InpMagic &&
         HistoryDealGetInteger(d, DEAL_ENTRY) == DEAL_ENTRY_IN)
         n++;
     }
   return n;
  }

//+------------------------------------------------------------------+
//| Pattern learning                                                  |
//+------------------------------------------------------------------+
void LearnPatterns()
  {
   ArrayResize(slots, 0);
   MqlRates r[];
   int need = InpLookbackDays * 24 + InpHoldHours;
   int got = CopyRates(_Symbol, PERIOD_H1, 1, need, r);   // closed bars only, oldest first
   if(got < 24 * 40)
     {
      PrintFormat("Not enough H1 history to learn (%d bars). Waiting for more data.", got);
      return;
     }

   double sum[24], sumsq[24], sumA[24], sumB[24];
   int    cnt[24], up[24], cntA[24], cntB[24];
   ArrayInitialize(sum, 0);  ArrayInitialize(sumsq, 0);
   ArrayInitialize(sumA, 0); ArrayInitialize(sumB, 0);
   ArrayInitialize(cnt, 0);  ArrayInitialize(up, 0);
   ArrayInitialize(cntA, 0); ArrayInitialize(cntB, 0);

   int half = got / 2;
   for(int i = 0; i + InpHoldHours - 1 < got; i++)
     {
      int last = i + InpHoldHours - 1;
      // window must be continuous (no weekend or data gap inside it)
      if(r[last].time != r[i].time + (InpHoldHours - 1) * 3600) continue;
      int h = GMTHour(r[i].time);
      double pts = (r[last].close - r[i].open) / _Point;
      sum[h] += pts;
      sumsq[h] += pts * pts;
      cnt[h]++;
      if(pts > 0) up[h]++;
      if(i < half) { sumA[h] += pts; cntA[h]++; }
      else         { sumB[h] += pts; cntB[h]++; }
     }

   Slot cand[];
   for(int h = 0; h < 24; h++)
     {
      if(h < InpFirstEntryGMT || h + InpHoldHours > InpLastExitGMT) continue;
      int n = cnt[h];
      if(n < 30 || cntA[h] < 10 || cntB[h] < 10) continue;
      double mean = sum[h] / n;
      double var  = sumsq[h] / n - mean * mean;
      if(var <= 0) continue;
      double sd = MathSqrt(var * n / (n - 1));
      double t  = mean / (sd / MathSqrt(n));
      int    dir = (mean > 0) ? 1 : -1;
      double hit = (dir > 0) ? (double)up[h] / n : (double)(n - up[h]) / n;
      bool stable = (sumA[h] / cntA[h]) * (sumB[h] / cntB[h]) > 0;   // same sign in both halves

      if(MathAbs(t) < InpMinTStat || hit < InpMinHitRate || !stable) continue;
      if(MathAbs(mean) < InpCostPoints * InpMinEdgeVsCost) continue;

      int k = ArraySize(cand);
      ArrayResize(cand, k + 1);
      cand[k].hourGMT = h;
      cand[k].dir     = dir;
      cand[k].meanPts = mean;
      cand[k].tstat   = t;
      cand[k].hitRate = hit;
      cand[k].samples = n;
     }

   // strongest first, then keep non-overlapping hours (one trade at a time)
   int m = ArraySize(cand);
   for(int i = 1; i < m; i++)
      for(int j = i; j > 0 && MathAbs(cand[j].tstat) > MathAbs(cand[j - 1].tstat); j--)
        {
         Slot tmp = cand[j]; cand[j] = cand[j - 1]; cand[j - 1] = tmp;
        }
   for(int i = 0; i < m && ArraySize(slots) < InpMaxSlots; i++)
     {
      bool clash = false;
      for(int s = 0; s < ArraySize(slots); s++)
         if(MathAbs(slots[s].hourGMT - cand[i].hourGMT) < InpHoldHours) clash = true;
      if(clash) continue;
      int k = ArraySize(slots);
      ArrayResize(slots, k + 1);
      slots[k] = cand[i];
      // new random delay every day, so entries don't land on the same minute
      slots[k].delayMins = (InpRandomize && InpEntryJitterMins > 0) ? MathRand() % (InpEntryJitterMins + 1) : 0;
     }

   string s = "";
   for(int i = 0; i < ArraySize(slots); i++)
      s += StringFormat(" %02d:00 GMT %s (avg %.0f pts, t=%.1f, hit %.0f%%);",
                        slots[i].hourGMT, slots[i].dir > 0 ? "BUY" : "SELL",
                        slots[i].meanPts, slots[i].tstat, slots[i].hitRate * 100);
   PrintFormat("Learned %d slot(s) from %d H1 bars:%s", ArraySize(slots), got, s == "" ? " none" : s);
  }

//+------------------------------------------------------------------+
//| Filters                                                           |
//+------------------------------------------------------------------+
bool SpreadOK()
  {
   long spread = SymbolInfoInteger(_Symbol, SYMBOL_SPREAD);
   return spread > 0 && spread <= InpMaxSpreadPoints;
  }

bool HighImpactSoon(const string currency, const datetime now)
  {
   MqlCalendarValue vals[];
   if(CalendarValueHistory(vals, now - InpNewsMinsAfter * 60, now + InpNewsMinsBefore * 60, NULL, currency) <= 0)
      return false;
   for(int i = 0; i < ArraySize(vals); i++)
     {
      MqlCalendarEvent ev;
      if(CalendarEventById(vals[i].event_id, ev) && ev.importance == CALENDAR_IMPORTANCE_HIGH)
         return true;
     }
   return false;
  }

// Checks both currencies of the pair (USD and JPY for USDJPY).
bool NewsWindow()
  {
   if(!InpNewsFilter || MQLInfoInteger(MQL_TESTER)) return false;
   static datetime lastCheck = 0;
   static bool cached = false;
   datetime now = TimeTradeServer();
   if(now - lastCheck < 30) return cached;
   lastCheck = now;
   string base  = SymbolInfoString(_Symbol, SYMBOL_CURRENCY_BASE);
   string quote = SymbolInfoString(_Symbol, SYMBOL_CURRENCY_PROFIT);
   cached = HighImpactSoon(base, now) || HighImpactSoon(quote, now);
   return cached;
  }

//+------------------------------------------------------------------+
//| Sizing & entry                                                    |
//+------------------------------------------------------------------+
double LotsForRisk(const ENUM_ORDER_TYPE type, const double entry, const double sl, const double riskMoney)
  {
   double plPerLot;
   if(!OrderCalcProfit(type, _Symbol, 1.0, entry, sl, plPerLot)) return 0;
   double lossPerLot = MathAbs(plPerLot) + InpCommissionPerLot;
   if(lossPerLot <= 0) return 0;
   double step = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_STEP);
   double vmin = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MIN);
   double vmax = MathMin(SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MAX), InpMaxLots);
   double lots = MathFloor((riskMoney / lossPerLot) / step) * step;   // round DOWN
   if(lots < vmin) return 0;
   lots = MathMin(lots, vmax);
   double margin;
   if(OrderCalcMargin(type, _Symbol, lots, entry, margin) &&
      margin > AccountInfoDouble(ACCOUNT_MARGIN_FREE) * 0.9)
      return 0;
   int volDigits = (step >= 1.0) ? 0 : (step >= 0.1 ? 1 : 2);
   return NormalizeDouble(lots, volDigits);
  }

void Enter(const Slot &s)
  {
   double atrBuf[];
   ArraySetAsSeries(atrBuf, true);
   if(CopyBuffer(hATR, 0, 1, 1, atrBuf) != 1) return;
   double atr = atrBuf[0];

   double point   = SymbolInfoDouble(_Symbol, SYMBOL_POINT);
   int    digits  = (int)SymbolInfoInteger(_Symbol, SYMBOL_DIGITS);
   double minDist = (double)SymbolInfoInteger(_Symbol, SYMBOL_TRADE_STOPS_LEVEL) * point + 5 * point;
   double slDist  = MathMax(atr * InpSL_ATR, minDist);

   ENUM_ORDER_TYPE type = (s.dir > 0) ? ORDER_TYPE_BUY : ORDER_TYPE_SELL;
   double entry = (s.dir > 0) ? SymbolInfoDouble(_Symbol, SYMBOL_ASK) : SymbolInfoDouble(_Symbol, SYMBOL_BID);
   double sl = NormalizeDouble(entry - s.dir * slDist, digits);
   double tp = 0;
   if(InpTP_ATR > 0)
      tp = NormalizeDouble(entry + s.dir * MathMax(atr * InpTP_ATR, minDist), digits);

   double riskMoney = AccountInfoDouble(ACCOUNT_BALANCE) * RiskPct() / 100.0;
   double eq = AccountInfoDouble(ACCOUNT_EQUITY);
   double room = MathMin(eq - DailyFloor(), eq - DrawdownFloor());
   if(riskMoney >= room) riskMoney = room * 0.8;   // never risk a guard breach
   if(riskMoney <= 0) return;

   double lots = LotsForRisk(type, entry, sl, riskMoney);
   if(lots <= 0) { Print("Skipped: lot size below broker minimum for allowed risk."); return; }

   // optional lot jitter: only ever shrinks the size, so risk never goes up
   if(InpRandomize && InpLotJitterPct > 0)
     {
      double step = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_STEP);
      double vmin = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MIN);
      double cut  = (MathRand() / 32767.0) * InpLotJitterPct / 100.0;
      double jl   = MathFloor(lots * (1.0 - cut) / step) * step;
      int volDigits = (step >= 1.0) ? 0 : (step >= 0.1 ? 1 : 2);
      if(jl >= vmin) lots = NormalizeDouble(jl, volDigits);
     }

   string cmt = StringFormat("HE %02dGMT", s.hourGMT);
   bool ok = (s.dir > 0) ? trade.Buy(lots, _Symbol, entry, sl, tp, cmt)
                         : trade.Sell(lots, _Symbol, entry, sl, tp, cmt);
   if(ok)
      PrintFormat("%s %.2f lots @ %.3f SL %.3f (slot %02d:00 GMT, risk %.2f)",
                  s.dir > 0 ? "BUY" : "SELL", lots, entry, sl, s.hourGMT, riskMoney);
   else
      PrintFormat("Order failed: %d %s", trade.ResultRetcode(), trade.ResultRetcodeDescription());
  }

// Random exit shift for one position, derived from its ticket so it stays
// the same after a terminal restart.
int ExitJitterSecs(const ulong ticket)
  {
   if(!InpRandomize || InpExitJitterMins <= 0) return 0;
   ulong span = (ulong)(2 * InpExitJitterMins + 1);
   int r = (int)((ticket * 2654435761) % span);
   return (r - InpExitJitterMins) * 60;
  }

// Time exit: close after the holding time, and always before the cut-off hour.
void TimeExits()
  {
   datetime now = TimeCurrent();
   bool cutoff = GMTHour(now) >= InpLastExitGMT;
   MqlDateTime dt;
   TimeToStruct(now, dt);
   bool weekend = (dt.day_of_week == 5 && cutoff) || dt.day_of_week == 6 || dt.day_of_week == 0;

   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong t = PositionGetTicket(i);
      if(t == 0 || !IsMine()) continue;
      datetime opened = (datetime)PositionGetInteger(POSITION_TIME);
      if(now >= opened + InpHoldHours * 3600 - 60 + ExitJitterSecs(t) || cutoff || weekend)
        {
         if(InpFIFOMode) { CloseAll(cutoff ? "Daily cut-off (no overnight)" : "Holding time over"); return; }
         trade.PositionClose(t);
        }
     }
  }

//+------------------------------------------------------------------+
//| Panel                                                             |
//+------------------------------------------------------------------+
void UpdatePanel(const string state)
  {
   if(!InpShowPanel) return;
   string sched = "";
   for(int i = 0; i < ArraySize(slots); i++)
      sched += StringFormat("\n  %02d:%02d GMT  %s  avg %.0f pts  t=%.1f  hit %.0f%%",
                            slots[i].hourGMT, slots[i].delayMins, slots[i].dir > 0 ? "BUY " : "SELL",
                            slots[i].meanPts, slots[i].tstat, slots[i].hitRate * 100);
   if(sched == "") sched = "\n  (no hour passed the filters today)";
   double eq = AccountInfoDouble(ACCOUNT_EQUITY);
   Comment(StringFormat(
      "HourEdgeFX | %s | risk %.2f%% | broker GMT%+d now\n"
      "Equity %.2f | room to daily limit %.2f | room to max DD %.2f\n"
      "Trades today %d/%d | status: %s\n"
      "Today's schedule:%s",
      _Symbol, RiskPct(), OffsetAt(TimeCurrent()),
      eq, eq - DailyFloor(), eq - DrawdownFloor(),
      TradesToday(), InpMaxTradesPerDay, state, sched));
  }

//+------------------------------------------------------------------+
//| Main                                                              |
//+------------------------------------------------------------------+
void Run()
  {
   CheckNewDay();

   // re-learn once per server day (uses only bars that are already closed)
   datetime today = TimeCurrent() - (TimeCurrent() % 86400);
   if(today != learnedDay)
     {
      MeasureAutoOffset();
      LearnPatterns();
      learnedDay = today;
     }

   if(!RiskGuard())
     {
      UpdatePanel(haltedForever ? "STOPPED - max drawdown guard" : "Paused for today (daily limit)");
      return;
     }

   bool news = NewsWindow();
   if(news && InpCloseBeforeNews) CloseAll("High-impact news window");
   TimeExits();

   datetime now = TimeCurrent();
   datetime gmt = ToGMT(now);
   MqlDateTime g;
   TimeToStruct(gmt, g);

   string state = "Waiting for next slot";
   for(int i = 0; i < ArraySize(slots); i++)
     {
      if(g.hour != slots[i].hourGMT || g.min < slots[i].delayMins ||
         g.min >= slots[i].delayMins + InpEntryWindowMins) continue;
      long key = (long)(gmt / 86400) * 100 + slots[i].hourGMT;
      if(key == lastSlotKey) break;

      if(g.day_of_week == 0 || g.day_of_week == 6) state = "Weekend";
      else if(g.day_of_week == 5 && slots[i].hourGMT + InpHoldHours > InpLastExitGMT - 1) state = "Friday - skipped";
      else if(news)                              state = "News blackout - slot skipped";
      else if(!SpreadOK())                       { state = "Spread too wide - retrying"; break; }
      else if(CountMyPositions() > 0)            state = "Already in a trade";
      else if(TradesToday() >= InpMaxTradesPerDay) state = "Daily trade cap reached";
      else { Enter(slots[i]); state = "Slot traded"; }
      lastSlotKey = key;
      break;
     }
   UpdatePanel(state);
  }

int OnInit()
  {
   if(InpHoldHours < 1 || InpHoldHours > 6 || InpLookbackDays < 60 ||
      RiskPct() <= 0 || RiskPct() > 2.0 || InpDailyLossPct <= 0 || InpMaxDrawdownPct <= 0 ||
      InpEntryJitterMins < 0 || InpEntryJitterMins + InpEntryWindowMins > 30 ||
      InpExitJitterMins < 0 || InpExitJitterMins > 20 || InpLotJitterPct < 0 || InpLotJitterPct > 30)
     {
      Print("Invalid inputs: hold 1-6h, lookback >= 60 days, risk 0-2%, loss limits > 0, "
            "entry jitter + window <= 30 min, exit jitter 0-20 min, lot jitter 0-30%.");
      return INIT_PARAMETERS_INCORRECT;
     }
   if(MQLInfoInteger(MQL_TESTER) && InpGMTMode == GMT_AUTO)
      Print("Backtest: automatic GMT can't be measured, so the manual winter/summer offsets are used.");

   gvPrefix = StringFormat("HE_%I64d_%I64u_", AccountInfoInteger(ACCOUNT_LOGIN), InpMagic);
   double bal = AccountInfoDouble(ACCOUNT_BALANCE);
   startBalance  = (InpStartBalance > 0) ? InpStartBalance : GVGet("startBal", bal);
   peakBalance   = MathMax(GVGet("peak", startBalance), startBalance);
   dayStart      = (datetime)GVGet("dayStart", 0);
   dayRefBalance = GVGet("dayRef", bal);
   haltedToday   = GVGet("haltDay", 0) > 0;
   haltedForever = GVGet("haltAll", 0) > 0;
   if(InpStartBalance > 0 && MathAbs(GVGet("startBal", 0) - InpStartBalance) > 0.01)
      haltedForever = false;
   SaveState();

   trade.SetExpertMagicNumber(InpMagic);
   trade.SetDeviationInPoints(InpSlippagePoints);
   trade.SetTypeFillingBySymbol(_Symbol);

   MathSrand((int)(GetTickCount() ^ (uint)AccountInfoInteger(ACCOUNT_LOGIN)));

   hATR = iATR(_Symbol, PERIOD_H1, InpATRPeriod);
   if(hATR == INVALID_HANDLE) { Print("Failed to create ATR."); return INIT_FAILED; }

   MeasureAutoOffset();
   CheckNewDay();
   EventSetTimer(1);
   return INIT_SUCCEEDED;
  }

void OnDeinit(const int reason)
  {
   EventKillTimer();
   IndicatorRelease(hATR);
   Comment("");
  }

void OnTick()  { Run(); }

void OnTimer()
  {
   CheckNewDay();
   if(RiskGuard()) TimeExits();
  }
//+------------------------------------------------------------------+
