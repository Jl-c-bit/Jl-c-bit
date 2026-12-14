//+------------------------------------------------------------------+
//|                                                OilTrendProp.mq5   |
//|  Crude oil (WTI / Brent) intraday trend-pullback EA with a        |
//|  prop-firm risk guard.                                             |
//|                                                                    |
//|  Oil-specific: ADX trend-strength filter, blackout around the      |
//|  weekly EIA inventory report and OPEC/crude calendar events,       |
//|  gap/spike filter (contract rolls), end-of-day flat, and all       |
//|  price inputs in dollars so 2- and 3-digit quotes both work.       |
//|                                                                    |
//|  - One position at a time. No grid, no martingale, no hedging.    |
//|  - Every trade has a hard stop loss and take profit.              |
//|  - Lot size from % risk, using the broker's own profit maths.     |
//|  - Daily-loss and max-drawdown guards with a safety buffer,       |
//|    checked on every tick against EQUITY (open P/L included).      |
//|  - High-impact news blackout, session window, spread filter,      |
//|    Friday flat, daily trade cap and loss-streak stop.             |
//|                                                                    |
//|  Not financial advice. Backtest and run on demo before using it   |
//|  on a funded or challenge account.                                |
//+------------------------------------------------------------------+
#property copyright "OilTrendProp"
#property version   "1.00"
#property description "WTI/Brent intraday trend EA with EIA blackout and prop-firm risk guard."

#include <Trade\Trade.mqh>

//--- enums -----------------------------------------------------------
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
input group "=== Prop firm rules (set BELOW your firm's limits) ==="
input double          InpStartBalance       = 0;       // Account starting balance (0 = auto-detect on first run)
input double          InpDailyLossPct       = 4.0;     // Max daily loss % (firm 5% -> use 4%)
input ENUM_DAILY_REF  InpDailyRef           = DAILY_REF_BALANCE; // Daily loss measured from
input int             InpDayResetHour       = 0;       // Firm's day reset hour, in SERVER time
input double          InpMaxDrawdownPct     = 8.0;     // Max overall drawdown % (firm 10% -> use 8%)
input ENUM_DD_MODE    InpDDMode             = DD_STATIC; // Drawdown type
input double          InpDailyProfitStopPct = 2.0;     // Stop for the day after this profit % (0 = off, helps consistency rules)
input int             InpMaxTradesPerDay    = 4;       // Max new trades per day
input int             InpMaxConsecLosses    = 3;       // Stop for the day after N losses in a row (0 = off)

input group "=== Position sizing ==="
input double          InpRiskPct            = 0.4;     // Risk per trade, % of balance
input double          InpMaxLots            = 5.0;     // Hard cap on lot size
input double          InpCommissionPerLot   = 0.0;     // Round-turn commission per lot, account currency

input group "=== Strategy ==="
input ENUM_TIMEFRAMES InpTrendTF            = PERIOD_M15; // Trend timeframe
input int             InpTrendFastEMA       = 50;      // Trend fast EMA
input int             InpTrendSlowEMA       = 200;     // Trend slow EMA
input ENUM_TIMEFRAMES InpEntryTF            = PERIOD_M5;  // Entry timeframe
input int             InpRSIPeriod          = 7;       // Entry RSI period
input double          InpRSIBuyLevel        = 40;      // Buy: RSI dips below this, then crosses back up
input double          InpRSISellLevel       = 60;      // Sell: RSI pops above this, then crosses back down
input int             InpATRPeriod          = 14;      // ATR period (entry TF)
input double          InpSL_ATR             = 2.0;     // Stop loss = ATR x
input double          InpTP_ATR             = 3.0;     // Take profit = ATR x
input double          InpMinATRUsd          = 0.05;    // Skip if ATR below ($ per barrel) - dead market
input double          InpMaxATRUsd          = 0.60;    // Skip if ATR above ($ per barrel) - chaos
input int             InpADXPeriod          = 14;      // ADX period (trend TF)
input double          InpMinADX             = 20;      // Only trade when trend-TF ADX is at least this

input group "=== Trade management ==="
input double          InpBE_ATR             = 1.0;     // Move SL to breakeven after ATR x in profit (0 = off)
input double          InpBE_LockUsd         = 0.02;    // $ per barrel locked in at breakeven
input double          InpTrailStart_ATR     = 1.5;     // Start trailing after ATR x in profit (0 = off)
input double          InpTrail_ATR          = 1.2;     // Trailing distance = ATR x
input int             InpMinHoldSeconds     = 120;     // Don't touch SL before this many seconds (avoids "tick scalping" flags)

input group "=== Filters ==="
input double          InpMaxSpreadUsd       = 0.05;    // Max spread ($ per barrel)
input int             InpSessionStartHour   = 10;      // Trade from (server hour)
input int             InpSessionEndHour     = 21;      // Trade until (server hour)
input int             InpFridayCloseHour    = 20;      // Friday: close everything at (server hour, -1 = off)
input bool            InpNewsFilter         = true;    // Block trading around high-impact news
input string          InpNewsCurrency       = "USD";   // News currency to watch
input int             InpNewsMinsBefore     = 15;      // Minutes before news: no trading
input int             InpNewsMinsAfter      = 15;      // Minutes after news: no trading
input bool            InpCloseBeforeNews    = true;    // Close open trade inside the news window

input group "=== Oil specifics ==="
input bool            InpEIABlackout        = true;    // Block trading around the weekly EIA crude report (Wednesday)
input string          InpEIAServerTime      = "17:30"; // EIA release in SERVER time (10:30 New York = 17:30 on GMT+2/+3 servers)
input int             InpEIAMinsBefore      = 30;      // Minutes before EIA: no trading
input int             InpEIAMinsAfter       = 30;      // Minutes after EIA: no trading
input int             InpDailyCloseHour     = 22;      // Close everything daily at (server hour, -1 = hold overnight)
input double          InpGapATR             = 1.5;     // Skip if last bar gapped or spiked by more than ATR x (contract rolls)

input group "=== Misc ==="
input ulong           InpMagic              = 7700453; // Magic number
input double          InpSlippageUsd        = 0.05;    // Max slippage ($ per barrel)
input bool            InpShowPanel          = true;    // Show status panel on chart

//--- globals ---------------------------------------------------------
CTrade   trade;
int      hTrendFast = INVALID_HANDLE, hTrendSlow = INVALID_HANDLE;
int      hRSI = INVALID_HANDLE, hATR = INVALID_HANDLE, hADX = INVALID_HANDLE;
datetime lastEntryBar = 0;
string   gvPrefix;
string   statusText = "";

// persisted state (GlobalVariables survive terminal restarts)
double   startBalance, dayRefBalance, peakBalance;
datetime dayStart;
bool     haltedToday, haltedForever;

//+------------------------------------------------------------------+
//| Persistence helpers                                               |
//+------------------------------------------------------------------+
string GV(const string name) { return gvPrefix + name; }

double GVGet(const string name, const double def)
  {
   if(GlobalVariableCheck(GV(name)))
      return GlobalVariableGet(GV(name));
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
//| Day boundaries (shifted by the firm's reset hour)                 |
//+------------------------------------------------------------------+
datetime CurrentDayStart()
  {
   datetime now = TimeCurrent();
   datetime d = now - (now % 86400) + InpDayResetHour * 3600;
   if(now < d)
      d -= 86400;
   return d;
  }

void CheckNewDay()
  {
   datetime d = CurrentDayStart();
   if(d == dayStart)
      return;
   dayStart = d;
   double bal = AccountInfoDouble(ACCOUNT_BALANCE);
   double eq  = AccountInfoDouble(ACCOUNT_EQUITY);
   dayRefBalance = (InpDailyRef == DAILY_REF_MAX_BAL_EQ) ? MathMax(bal, eq) : bal;
   haltedToday = false;
   SaveState();
   PrintFormat("New trading day. Daily reference = %.2f", dayRefBalance);
  }

//+------------------------------------------------------------------+
//| Risk limits                                                       |
//+------------------------------------------------------------------+
double DailyFloor()  { return dayRefBalance * (1.0 - InpDailyLossPct / 100.0); }

double DrawdownFloor()
  {
   double base = (InpDDMode == DD_TRAILING) ? peakBalance : startBalance;
   return base - startBalance * InpMaxDrawdownPct / 100.0;
  }

// Returns false (and flattens) if a limit is hit.
bool RiskGuard()
  {
   double bal = AccountInfoDouble(ACCOUNT_BALANCE);
   double eq  = AccountInfoDouble(ACCOUNT_EQUITY);

   if(InpDDMode == DD_TRAILING && bal > peakBalance)
     {
      peakBalance = bal;
      SaveState();
     }

   if(haltedForever)
      return false;

   if(eq <= DrawdownFloor())
     {
      CloseAll("Max drawdown guard");
      haltedForever = true;
      SaveState();
      Alert("OilTrendProp: max drawdown guard hit. EA stopped. Remove and re-add with a new start balance to reset.");
      return false;
     }

   if(haltedToday)
      return false;

   if(eq <= DailyFloor())
     {
      CloseAll("Daily loss guard");
      haltedToday = true;
      SaveState();
      Alert("OilTrendProp: daily loss guard hit. No more trading today.");
      return false;
     }

   if(InpDailyProfitStopPct > 0 && eq >= dayRefBalance * (1.0 + InpDailyProfitStopPct / 100.0))
     {
      CloseAll("Daily profit target");
      haltedToday = true;
      SaveState();
      Print("Daily profit target reached. Done for the day.");
      return false;
     }
   return true;
  }

//+------------------------------------------------------------------+
//| Positions & history                                               |
//+------------------------------------------------------------------+
int CountMyPositions()
  {
   int n = 0;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong t = PositionGetTicket(i);
      if(t == 0) continue;
      if(PositionGetString(POSITION_SYMBOL) == _Symbol && (ulong)PositionGetInteger(POSITION_MAGIC) == InpMagic)
         n++;
     }
   return n;
  }

void CloseAll(const string why)
  {
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong t = PositionGetTicket(i);
      if(t == 0) continue;
      if(PositionGetString(POSITION_SYMBOL) != _Symbol || (ulong)PositionGetInteger(POSITION_MAGIC) != InpMagic)
         continue;
      if(!trade.PositionClose(t))
         PrintFormat("Close %I64u failed (%s): %d", t, why, trade.ResultRetcode());
      else
         PrintFormat("Closed %I64u: %s", t, why);
     }
  }

// Trades opened today and current losing streak (today only).
void TodayStats(int &entries, int &lossStreak)
  {
   entries = 0;
   lossStreak = 0;
   if(!HistorySelect(dayStart, TimeCurrent() + 60))
      return;
   int total = HistoryDealsTotal();
   for(int i = 0; i < total; i++)
     {
      ulong d = HistoryDealGetTicket(i);
      if(d == 0) continue;
      if(HistoryDealGetString(d, DEAL_SYMBOL) != _Symbol) continue;
      if((ulong)HistoryDealGetInteger(d, DEAL_MAGIC) != InpMagic) continue;
      long entry = HistoryDealGetInteger(d, DEAL_ENTRY);
      if(entry == DEAL_ENTRY_IN)
         entries++;
      else if(entry == DEAL_ENTRY_OUT || entry == DEAL_ENTRY_OUT_BY)
        {
         double pl = HistoryDealGetDouble(d, DEAL_PROFIT)
                   + HistoryDealGetDouble(d, DEAL_COMMISSION)
                   + HistoryDealGetDouble(d, DEAL_SWAP);
         lossStreak = (pl < 0) ? lossStreak + 1 : 0;
        }
     }
  }

//+------------------------------------------------------------------+
//| Filters                                                           |
//+------------------------------------------------------------------+
bool InSession()
  {
   MqlDateTime dt;
   TimeToStruct(TimeCurrent(), dt);
   if(dt.day_of_week == 0 || dt.day_of_week == 6)
      return false;
   if(dt.day_of_week == 5 && InpFridayCloseHour >= 0 && dt.hour >= InpFridayCloseHour - 1)
      return false;   // no new trades in the last hour before Friday close
   if(InpDailyCloseHour >= 0 && dt.hour >= InpDailyCloseHour - 1)
      return false;   // no new trades in the last hour before the daily close
   if(InpSessionStartHour <= InpSessionEndHour)
      return dt.hour >= InpSessionStartHour && dt.hour < InpSessionEndHour;
   return dt.hour >= InpSessionStartHour || dt.hour < InpSessionEndHour; // overnight window
  }

bool FridayCloseTime()
  {
   if(InpFridayCloseHour < 0) return false;
   MqlDateTime dt;
   TimeToStruct(TimeCurrent(), dt);
   return dt.day_of_week == 5 && dt.hour >= InpFridayCloseHour;
  }

bool DailyCloseTime()
  {
   if(InpDailyCloseHour < 0) return false;
   MqlDateTime dt;
   TimeToStruct(TimeCurrent(), dt);
   return dt.hour >= InpDailyCloseHour;
  }

// Spread in dollars, so it works the same on 2- and 3-digit oil quotes.
bool SpreadOK()
  {
   double spread = SymbolInfoDouble(_Symbol, SYMBOL_ASK) - SymbolInfoDouble(_Symbol, SYMBOL_BID);
   return spread > 0 && spread <= InpMaxSpreadUsd;
  }

// Weekly EIA crude inventory report: Wednesday 10:30 New York time.
// Pure clock check, so it also works in the Strategy Tester.
bool EIAWindow()
  {
   if(!InpEIABlackout) return false;
   datetime now = TimeCurrent();
   MqlDateTime dt;
   TimeToStruct(now, dt);
   if(dt.day_of_week != 3) return false;
   datetime release = StringToTime(StringFormat("%04d.%02d.%02d %s", dt.year, dt.mon, dt.day, InpEIAServerTime));
   return now >= release - InpEIAMinsBefore * 60 && now <= release + InpEIAMinsAfter * 60;
  }

// True if the last closed bar gapped from the one before it or spiked far
// beyond normal range (typical around the monthly contract roll).
bool GapOrSpike(const double atr)
  {
   if(InpGapATR <= 0 || atr <= 0) return false;
   double gap   = MathAbs(iOpen(_Symbol, InpEntryTF, 1) - iClose(_Symbol, InpEntryTF, 2));
   double range = iHigh(_Symbol, InpEntryTF, 1) - iLow(_Symbol, InpEntryTF, 1);
   return gap > atr * InpGapATR || range > atr * InpGapATR * 2.0;
  }

// MT5's built-in economic calendar. Not available in the Strategy Tester.
bool NewsWindow()
  {
   if(!InpNewsFilter || MQLInfoInteger(MQL_TESTER))
      return false;

   static datetime lastCheck = 0;
   static bool     cached    = false;
   datetime now = TimeTradeServer();
   if(now - lastCheck < 30)
      return cached;
   lastCheck = now;
   cached = false;

   MqlCalendarValue vals[];
   datetime from = now - InpNewsMinsAfter * 60;
   datetime to   = now + InpNewsMinsBefore * 60;
   if(CalendarValueHistory(vals, from, to, NULL, NULL) <= 0)
      return false;

   for(int i = 0; i < ArraySize(vals); i++)
     {
      MqlCalendarEvent ev;
      if(!CalendarEventById(vals[i].event_id, ev)) continue;
      string name = ev.name;
      StringToUpper(name);
      bool oilEvent = StringFind(name, "CRUDE") >= 0 || StringFind(name, "OPEC") >= 0;
      bool bigUSD = false;
      if(ev.importance == CALENDAR_IMPORTANCE_HIGH)
        {
         MqlCalendarCountry c;
         bigUSD = CalendarCountryById(ev.country_id, c) && c.currency == InpNewsCurrency;
        }
      if(oilEvent || bigUSD)
        {
         cached = true;
         break;
        }
     }
   return cached;
  }

//+------------------------------------------------------------------+
//| Indicator reads                                                   |
//+------------------------------------------------------------------+
bool Read(const int handle, const int shift, const int count, double &buf[])
  {
   ArraySetAsSeries(buf, true);
   return CopyBuffer(handle, 0, shift, count, buf) == count;
  }

double CurrentATR()
  {
   double a[];
   if(!Read(hATR, 1, 1, a)) return 0;
   return a[0];
  }

// +1 uptrend, -1 downtrend, 0 none. Uses the last CLOSED trend-TF bar.
int TrendDirection()
  {
   double f[], s[];
   if(!Read(hTrendFast, 1, 1, f) || !Read(hTrendSlow, 1, 1, s)) return 0;
   double adx[];
   if(!Read(hADX, 1, 1, adx) || adx[0] < InpMinADX) return 0;   // no real trend
   double c = iClose(_Symbol, InpTrendTF, 1);
   if(f[0] > s[0] && c > f[0]) return 1;
   if(f[0] < s[0] && c < f[0]) return -1;
   return 0;
  }

// +1 buy, -1 sell, 0 nothing. Evaluated once per new entry-TF bar.
int EntrySignal(const int trend)
  {
   double r[];
   if(!Read(hRSI, 1, 2, r)) return 0;     // r[0] = bar 1, r[1] = bar 2
   double o = iOpen(_Symbol, InpEntryTF, 1);
   double c = iClose(_Symbol, InpEntryTF, 1);

   if(trend > 0 && r[1] < InpRSIBuyLevel && r[0] > InpRSIBuyLevel && c > o)
      return 1;
   if(trend < 0 && r[1] > InpRSISellLevel && r[0] < InpRSISellLevel && c < o)
      return -1;
   return 0;
  }

//+------------------------------------------------------------------+
//| Sizing                                                            |
//+------------------------------------------------------------------+
double LotsForRisk(const ENUM_ORDER_TYPE type, const double entry, const double sl, const double riskMoney)
  {
   double plPerLot;
   if(!OrderCalcProfit(type, _Symbol, 1.0, entry, sl, plPerLot))
      return 0;
   double lossPerLot = MathAbs(plPerLot) + InpCommissionPerLot;
   if(lossPerLot <= 0) return 0;

   double step = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_STEP);
   double vmin = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MIN);
   double vmax = MathMin(SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MAX), InpMaxLots);

   double lots = MathFloor((riskMoney / lossPerLot) / step) * step;   // always round DOWN
   if(lots < vmin) return 0;            // can't size small enough: skip instead of over-risking
   lots = MathMin(lots, vmax);

   double margin;
   if(OrderCalcMargin(type, _Symbol, lots, entry, margin) &&
      margin > AccountInfoDouble(ACCOUNT_MARGIN_FREE) * 0.9)
      return 0;
   int volDigits = (step >= 1.0) ? 0 : (step >= 0.1 ? 1 : 2);
   return NormalizeDouble(lots, volDigits);
  }

//+------------------------------------------------------------------+
//| Entry                                                             |
//+------------------------------------------------------------------+
void TryEnter(const int dir, const double atr)
  {
   double point  = SymbolInfoDouble(_Symbol, SYMBOL_POINT);
   int    digits = (int)SymbolInfoInteger(_Symbol, SYMBOL_DIGITS);
   double ask    = SymbolInfoDouble(_Symbol, SYMBOL_ASK);
   double bid    = SymbolInfoDouble(_Symbol, SYMBOL_BID);
   double minDist = (double)SymbolInfoInteger(_Symbol, SYMBOL_TRADE_STOPS_LEVEL) * point;

   double slDist = MathMax(atr * InpSL_ATR, minDist + 5 * point);
   double tpDist = MathMax(atr * InpTP_ATR, minDist + 5 * point);

   ENUM_ORDER_TYPE type = (dir > 0) ? ORDER_TYPE_BUY : ORDER_TYPE_SELL;
   double entry = (dir > 0) ? ask : bid;
   double sl = NormalizeDouble((dir > 0) ? entry - slDist : entry + slDist, digits);
   double tp = NormalizeDouble((dir > 0) ? entry + tpDist : entry - tpDist, digits);

   double riskMoney = AccountInfoDouble(ACCOUNT_BALANCE) * InpRiskPct / 100.0;

   // Never open a trade whose full stop-out could breach a guard.
   double eq = AccountInfoDouble(ACCOUNT_EQUITY);
   double room = MathMin(eq - DailyFloor(), eq - DrawdownFloor());
   if(riskMoney >= room)
     {
      riskMoney = room * 0.8;
      if(riskMoney <= 0) return;
     }

   double lots = LotsForRisk(type, entry, sl, riskMoney);
   if(lots <= 0)
     {
      Print("Skipped signal: lot size below broker minimum for the allowed risk.");
      return;
     }

   bool ok = (dir > 0) ? trade.Buy(lots, _Symbol, entry, sl, tp, "OTP buy")
                       : trade.Sell(lots, _Symbol, entry, sl, tp, "OTP sell");
   if(ok)
      PrintFormat("%s %.2f lots @ %.2f SL %.2f TP %.2f (risk %.2f)",
                  dir > 0 ? "BUY" : "SELL", lots, entry, sl, tp, riskMoney);
   else
      PrintFormat("Order failed: %d %s", trade.ResultRetcode(), trade.ResultRetcodeDescription());
  }

//+------------------------------------------------------------------+
//| Breakeven & trailing                                              |
//+------------------------------------------------------------------+
void ManagePositions(const double atr)
  {
   if(atr <= 0) return;
   double point   = SymbolInfoDouble(_Symbol, SYMBOL_POINT);
   int    digits  = (int)SymbolInfoInteger(_Symbol, SYMBOL_DIGITS);
   double minDist = (double)MathMax(SymbolInfoInteger(_Symbol, SYMBOL_TRADE_STOPS_LEVEL),
                                    SymbolInfoInteger(_Symbol, SYMBOL_TRADE_FREEZE_LEVEL)) * point;

   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      ulong t = PositionGetTicket(i);
      if(t == 0) continue;
      if(PositionGetString(POSITION_SYMBOL) != _Symbol || (ulong)PositionGetInteger(POSITION_MAGIC) != InpMagic)
         continue;
      if(TimeCurrent() - (datetime)PositionGetInteger(POSITION_TIME) < InpMinHoldSeconds)
         continue;

      long   type  = PositionGetInteger(POSITION_TYPE);
      double open  = PositionGetDouble(POSITION_PRICE_OPEN);
      double sl    = PositionGetDouble(POSITION_SL);
      double tp    = PositionGetDouble(POSITION_TP);
      bool   isBuy = (type == POSITION_TYPE_BUY);
      double price = isBuy ? SymbolInfoDouble(_Symbol, SYMBOL_BID) : SymbolInfoDouble(_Symbol, SYMBOL_ASK);
      double profitDist = isBuy ? price - open : open - price;
      double newSL = sl;

      if(InpBE_ATR > 0 && profitDist >= atr * InpBE_ATR)
        {
         double be = isBuy ? open + InpBE_LockUsd : open - InpBE_LockUsd;
         if(isBuy ? (be > newSL) : (newSL == 0 || be < newSL))
            newSL = be;
        }

      if(InpTrailStart_ATR > 0 && profitDist >= atr * InpTrailStart_ATR)
        {
         double tr = isBuy ? price - atr * InpTrail_ATR : price + atr * InpTrail_ATR;
         if(isBuy ? (tr > newSL) : (newSL == 0 || tr < newSL))
            newSL = tr;
        }

      newSL = NormalizeDouble(newSL, digits);
      if(newSL == sl) continue;
      if(MathAbs(price - newSL) < minDist) continue;      // too close for the broker
      if(MathAbs(newSL - sl) < 5 * point) continue;       // avoid spamming tiny modifications

      if(!trade.PositionModify(t, newSL, tp))
         PrintFormat("Modify %I64u failed: %d", t, trade.ResultRetcode());
     }
  }

//+------------------------------------------------------------------+
//| Panel                                                             |
//+------------------------------------------------------------------+
void UpdatePanel(const string state)
  {
   if(!InpShowPanel) return;
   double eq = AccountInfoDouble(ACCOUNT_EQUITY);
   int entries, streak;
   TodayStats(entries, streak);
   Comment(StringFormat(
      "OilTrendProp  |  %s\n"
      "Equity: %.2f   Start: %.2f   Day ref: %.2f\n"
      "Room to daily limit: %.2f   Room to max DD: %.2f\n"
      "Trades today: %d/%d   Loss streak: %d   Spread: %d pts\n"
      "Status: %s",
      _Symbol, eq, startBalance, dayRefBalance,
      eq - DailyFloor(), eq - DrawdownFloor(),
      entries, InpMaxTradesPerDay, streak,
      (int)SymbolInfoInteger(_Symbol, SYMBOL_SPREAD), state));
  }

//+------------------------------------------------------------------+
//| Main loop                                                         |
//+------------------------------------------------------------------+
void Run()
  {
   CheckNewDay();

   if(!RiskGuard())
     {
      UpdatePanel(haltedForever ? "STOPPED - max drawdown guard" : "Paused for today (limit/target hit)");
      return;
     }

   if(FridayCloseTime())
     {
      CloseAll("Friday close");
      UpdatePanel("Friday close - flat for weekend");
      return;
     }

   if(DailyCloseTime())
     {
      CloseAll("Daily close - no overnight");
      UpdatePanel("Daily close - flat until tomorrow");
      return;
     }

   bool news = NewsWindow() || EIAWindow();
   if(news && InpCloseBeforeNews)
      CloseAll("High-impact news window");

   double atr = CurrentATR();
   ManagePositions(atr);

   // --- entry checks, once per new entry-TF bar ---
   datetime bar = iTime(_Symbol, InpEntryTF, 0);
   if(bar == lastEntryBar)
      return;

   string state = "Watching";
   if(news)                                     state = "News blackout";
   else if(!InSession())                        state = "Outside session";
   else if(!SpreadOK())                         state = "Spread too wide";
   else if(CountMyPositions() > 0)              state = "In a trade";
   else if(atr < InpMinATRUsd)                  state = "Volatility too low";
   else if(atr > InpMaxATRUsd)                  state = "Volatility too high";
   else if(GapOrSpike(atr))                     state = "Gap/spike - skipping bar";
   else
     {
      int entries, streak;
      TodayStats(entries, streak);
      if(entries >= InpMaxTradesPerDay)
         state = "Daily trade cap reached";
      else if(InpMaxConsecLosses > 0 && streak >= InpMaxConsecLosses)
         state = "Loss streak stop";
      else
        {
         int trend = TrendDirection();
         int sig = (trend != 0) ? EntrySignal(trend) : 0;
         if(sig != 0)
           {
            TryEnter(sig, atr);
            state = "Signal taken";
           }
         else
            state = (trend > 0) ? "Uptrend - waiting for pullback" :
                    (trend < 0) ? "Downtrend - waiting for pullback" : "No trend";
        }
     }

   lastEntryBar = bar;   // evaluated this bar (spread/session failures retry next bar)
   statusText = state;
   UpdatePanel(state);
  }

//+------------------------------------------------------------------+
int OnInit()
  {
   string sym = _Symbol;
   StringToUpper(sym);
   if(StringFind(sym, "OIL") < 0 && StringFind(sym, "WTI") < 0 && StringFind(sym, "BRENT") < 0 &&
      StringFind(sym, "XTI") < 0 && StringFind(sym, "XBR") < 0 && StringFind(sym, "CL") < 0)
      Print("Warning: OilTrendProp is tuned for crude oil (USOIL, XTIUSD, WTI, UKOIL, XBRUSD). Current symbol: ", _Symbol);

   if(InpTrendFastEMA >= InpTrendSlowEMA || InpRiskPct <= 0 || InpRiskPct > 2.0 ||
      InpDailyLossPct <= 0 || InpMaxDrawdownPct <= 0)
     {
      Print("Invalid inputs: fast EMA must be < slow EMA, risk 0-2%, loss limits > 0.");
      return INIT_PARAMETERS_INCORRECT;
     }

   gvPrefix = StringFormat("OTP_%I64d_%I64u_", AccountInfoInteger(ACCOUNT_LOGIN), InpMagic);

   double bal = AccountInfoDouble(ACCOUNT_BALANCE);
   startBalance = (InpStartBalance > 0) ? InpStartBalance : GVGet("startBal", bal);
   peakBalance  = MathMax(GVGet("peak", startBalance), startBalance);
   dayStart     = (datetime)GVGet("dayStart", 0);
   dayRefBalance= GVGet("dayRef", bal);
   haltedToday  = GVGet("haltDay", 0) > 0;
   haltedForever= GVGet("haltAll", 0) > 0;
   if(InpStartBalance > 0 && MathAbs(GVGet("startBal", 0) - InpStartBalance) > 0.01)
      haltedForever = false;   // user set a new start balance: allow a fresh start
   SaveState();

   trade.SetExpertMagicNumber(InpMagic);
   trade.SetDeviationInPoints((ulong)MathMax(1, MathRound(InpSlippageUsd / _Point)));
   trade.SetTypeFillingBySymbol(_Symbol);

   hTrendFast = iMA(_Symbol, InpTrendTF, InpTrendFastEMA, 0, MODE_EMA, PRICE_CLOSE);
   hTrendSlow = iMA(_Symbol, InpTrendTF, InpTrendSlowEMA, 0, MODE_EMA, PRICE_CLOSE);
   hRSI       = iRSI(_Symbol, InpEntryTF, InpRSIPeriod, PRICE_CLOSE);
   hATR       = iATR(_Symbol, InpEntryTF, InpATRPeriod);
   hADX       = iADX(_Symbol, InpTrendTF, InpADXPeriod);
   if(hTrendFast == INVALID_HANDLE || hTrendSlow == INVALID_HANDLE ||
      hRSI == INVALID_HANDLE || hATR == INVALID_HANDLE || hADX == INVALID_HANDLE)
     {
      Print("Failed to create indicator handles.");
      return INIT_FAILED;
     }

   CheckNewDay();
   EventSetTimer(1);   // risk guard keeps running even when ticks are slow
   PrintFormat("OilTrendProp ready. Start balance %.2f, daily floor %.2f, DD floor %.2f",
               startBalance, DailyFloor(), DrawdownFloor());
   return INIT_SUCCEEDED;
  }

void OnDeinit(const int reason)
  {
   EventKillTimer();
   IndicatorRelease(hTrendFast);
   IndicatorRelease(hTrendSlow);
   IndicatorRelease(hRSI);
   IndicatorRelease(hATR);
   IndicatorRelease(hADX);
   Comment("");
  }

void OnTick()  { Run(); }

void OnTimer()
  {
   CheckNewDay();
   if(!RiskGuard())
      UpdatePanel(haltedForever ? "STOPPED - max drawdown guard" : "Paused for today (limit/target hit)");
  }
//+------------------------------------------------------------------+
