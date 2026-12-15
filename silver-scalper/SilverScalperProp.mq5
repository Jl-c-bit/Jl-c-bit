//+------------------------------------------------------------------+
//|                                           SilverScalperProp.mq5   |
//|  XAGUSD trend-pullback scalper with prop-firm risk guard.         |
//|  Silver is jumpier than gold, so stops are wider, risk is lower,  |
//|  and an optional filter only trades when GOLD's trend agrees.     |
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
#property copyright "SilverScalperProp"
#property version   "1.00"
#property description "XAGUSD scalper with gold-confirmation filter and prop-firm risk guard (daily loss, max DD, news, sessions)."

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
input int             InpMaxTradesPerDay    = 5;       // Max new trades per day
input int             InpMaxConsecLosses    = 3;       // Stop for the day after N losses in a row (0 = off)

input group "=== Position sizing ==="
input double          InpRiskPct            = 0.4;     // Risk per trade, % of balance
input double          InpMaxLots            = 5.0;     // Hard cap on lot size
input double          InpCommissionPerLot   = 7.0;     // Round-turn commission per lot, account currency

input group "=== Strategy ==="
input ENUM_TIMEFRAMES InpTrendTF            = PERIOD_M15; // Trend timeframe
input int             InpTrendFastEMA       = 50;      // Trend fast EMA
input int             InpTrendSlowEMA       = 200;     // Trend slow EMA
input ENUM_TIMEFRAMES InpEntryTF            = PERIOD_M5;  // Entry timeframe
input int             InpRSIPeriod          = 7;       // Entry RSI period
input double          InpRSIBuyLevel        = 35;      // Buy: RSI dips below this, then crosses back up
input double          InpRSISellLevel       = 65;      // Sell: RSI pops above this, then crosses back down
input int             InpATRPeriod          = 14;      // ATR period (entry TF)
input double          InpSL_ATR             = 1.8;     // Stop loss = ATR x
input double          InpTP_ATR             = 2.4;     // Take profit = ATR x
input double          InpMinATRPoints       = 40;      // Skip if ATR below (points) - dead market
input double          InpMaxATRPoints       = 400;     // Skip if ATR above (points) - chaos

input group "=== Trade management ==="
input double          InpBE_ATR             = 1.0;     // Move SL to breakeven after ATR x in profit (0 = off)
input double          InpBE_LockPoints      = 5;       // Points locked in at breakeven
input double          InpTrailStart_ATR     = 1.3;     // Start trailing after ATR x in profit (0 = off)
input double          InpTrail_ATR          = 1.0;     // Trailing distance = ATR x
input int             InpMinHoldSeconds     = 120;     // Don't touch SL before this many seconds (avoids "tick scalping" flags)

input group "=== Filters ==="
input int             InpMaxSpreadPoints    = 40;      // Max spread in points
input int             InpSessionStartHour   = 9;       // Trade from (server hour)
input int             InpSessionEndHour     = 19;      // Trade until (server hour)
input int             InpFridayCloseHour    = 20;      // Friday: close everything at (server hour, -1 = off)
input string          InpDailyCloseTime     = "23:30"; // Daily: close everything at (SERVER time, "" = off). 23:30 = 4:30 PM New York on GMT+2/+3 servers
input bool            InpNewsFilter         = true;    // Block trading around high-impact news
input string          InpNewsCurrency       = "USD";   // News currency to watch
input int             InpNewsMinsBefore     = 15;      // Minutes before news: no trading
input int             InpNewsMinsAfter      = 15;      // Minutes after news: no trading
input bool            InpCloseBeforeNews    = true;    // Close open trade inside the news window

input group "=== Misc ==="
input ulong           InpMagic              = 7700452; // Magic number
input int             InpSlippagePoints     = 30;      // Max slippage (points)
input bool            InpShowPanel          = true;    // Show status panel on chart

input group "=== Gold confirmation ==="
input bool            InpUseGoldFilter      = true;    // Only trade when gold's trend agrees
input string          InpGoldSymbol         = "";      // Gold symbol ("" = auto: XAUUSD + this chart's suffix)

//--- globals ---------------------------------------------------------
CTrade   trade;
int      hTrendFast = INVALID_HANDLE, hTrendSlow = INVALID_HANDLE;
int      hGoldFast = INVALID_HANDLE, hGoldSlow = INVALID_HANDLE;
string   goldSymbol = "";
int      hRSI = INVALID_HANDLE, hATR = INVALID_HANDLE;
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
      Alert("SilverScalperProp: max drawdown guard hit. EA stopped. Remove and re-add with a new start balance to reset.");
      return false;
     }

   if(haltedToday)
      return false;

   if(eq <= DailyFloor())
     {
      CloseAll("Daily loss guard");
      haltedToday = true;
      SaveState();
      Alert("SilverScalperProp: daily loss guard hit. No more trading today.");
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
// Daily close time as minutes after server midnight, or -1 when off.
int DailyCloseMins()
  {
   if(InpDailyCloseTime == "") return -1;
   string parts[];
   if(StringSplit(InpDailyCloseTime, ':', parts) != 2) return -1;
   int h = (int)StringToInteger(parts[0]);
   int m = (int)StringToInteger(parts[1]);
   if(h < 0 || h > 23 || m < 0 || m > 59) return -1;
   return h * 60 + m;
  }

int ServerMinuteOfDay()
  {
   MqlDateTime dt;
   TimeToStruct(TimeCurrent(), dt);
   return dt.hour * 60 + dt.min;
  }

// True from the daily close time until server midnight: stay flat through
// the 5 PM New York rollover (wide spreads, swaps, firm day reset).
bool DailyCloseTime()
  {
   int c = DailyCloseMins();
   return c >= 0 && ServerMinuteOfDay() >= c;
  }

bool InSession()
  {
   int c = DailyCloseMins();
   if(c >= 0 && ServerMinuteOfDay() >= c - 30)
      return false;   // no new trades in the last 30 minutes before the daily close
   MqlDateTime dt;
   TimeToStruct(TimeCurrent(), dt);
   if(dt.day_of_week == 0 || dt.day_of_week == 6)
      return false;
   if(dt.day_of_week == 5 && InpFridayCloseHour >= 0 && dt.hour >= InpFridayCloseHour - 1)
      return false;   // no new trades in the last hour before Friday close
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

bool SpreadOK()
  {
   long spread = SymbolInfoInteger(_Symbol, SYMBOL_SPREAD);
   return spread > 0 && spread <= InpMaxSpreadPoints;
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
   if(CalendarValueHistory(vals, from, to, NULL, InpNewsCurrency) <= 0)
      return false;

   for(int i = 0; i < ArraySize(vals); i++)
     {
      MqlCalendarEvent ev;
      if(!CalendarEventById(vals[i].event_id, ev)) continue;
      if(ev.importance == CALENDAR_IMPORTANCE_HIGH)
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
   double c = iClose(_Symbol, InpTrendTF, 1);
   if(f[0] > s[0] && c > f[0]) return 1;
   if(f[0] < s[0] && c < f[0]) return -1;
   return 0;
  }

// Gold's trend on the same timeframe and EMAs. Silver usually follows gold,
// so a silver setup that gold disagrees with is skipped.
int GoldTrend()
  {
   if(hGoldFast == INVALID_HANDLE || hGoldSlow == INVALID_HANDLE) return 0;
   double f[], s[];
   if(!Read(hGoldFast, 1, 1, f) || !Read(hGoldSlow, 1, 1, s)) return 0;
   double c = iClose(goldSymbol, InpTrendTF, 1);
   if(c <= 0) return 0;
   if(f[0] > s[0] && c > f[0]) return 1;
   if(f[0] < s[0] && c < f[0]) return -1;
   return 0;
  }

// Finds the broker's gold symbol: XAUUSD with the same prefix/suffix as the chart.
string FindGoldSymbol()
  {
   if(InpGoldSymbol != "") return InpGoldSymbol;
   string sym = _Symbol;
   string up = sym;
   StringToUpper(up);
   int pos = StringFind(up, "XAGUSD");
   if(pos >= 0)
     {
      string cand = StringSubstr(sym, 0, pos) + "XAUUSD" + StringSubstr(sym, pos + 6);
      if(SymbolSelect(cand, true)) return cand;
     }
   pos = StringFind(up, "SILVER");
   if(pos >= 0)
     {
      string cand = StringSubstr(sym, 0, pos) + "GOLD" + StringSubstr(sym, pos + 6);
      if(SymbolSelect(cand, true)) return cand;
     }
   if(SymbolSelect("XAUUSD", true)) return "XAUUSD";
   if(SymbolSelect("GOLD", true))   return "GOLD";
   return "";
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

   bool ok = (dir > 0) ? trade.Buy(lots, _Symbol, entry, sl, tp, "SSP buy")
                       : trade.Sell(lots, _Symbol, entry, sl, tp, "SSP sell");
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
         double be = isBuy ? open + InpBE_LockPoints * point : open - InpBE_LockPoints * point;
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
      "SilverScalperProp  |  %s  |  gold filter: %s\n"
      "Equity: %.2f   Start: %.2f   Day ref: %.2f\n"
      "Room to daily limit: %.2f   Room to max DD: %.2f\n"
      "Trades today: %d/%d   Loss streak: %d   Spread: %d pts\n"
      "Status: %s",
      _Symbol, InpUseGoldFilter ? goldSymbol : "off", eq, startBalance, dayRefBalance,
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
      CloseAll("Daily close - flat before NY rollover");
      UpdatePanel("Daily close - flat until server midnight");
      return;
     }

   bool news = NewsWindow();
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
   else if(atr < InpMinATRPoints * _Point)      state = "Volatility too low";
   else if(atr > InpMaxATRPoints * _Point)      state = "Volatility too high";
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
         bool goldAgrees = !InpUseGoldFilter || (trend != 0 && GoldTrend() == trend);
         int sig = (trend != 0 && goldAgrees) ? EntrySignal(trend) : 0;
         if(sig != 0)
           {
            TryEnter(sig, atr);
            state = "Signal taken";
           }
         else
            state = (trend != 0 && !goldAgrees) ? "Gold disagrees - standing aside" :
                    (trend > 0) ? "Uptrend - waiting for pullback" :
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
   if(StringFind(sym, "XAG") < 0 && StringFind(sym, "SILVER") < 0)
      Print("Warning: SilverScalperProp is tuned for XAGUSD / SILVER. Current symbol: ", _Symbol);

   if(InpTrendFastEMA >= InpTrendSlowEMA || InpRiskPct <= 0 || InpRiskPct > 2.0 ||
      InpDailyLossPct <= 0 || InpMaxDrawdownPct <= 0 ||
      (InpDailyCloseTime != "" && DailyCloseMins() < 0))
     {
      Print("Invalid inputs: fast EMA must be < slow EMA, risk 0-2%, loss limits > 0, daily close as HH:MM.");
      return INIT_PARAMETERS_INCORRECT;
     }

   gvPrefix = StringFormat("SSP_%I64d_%I64u_", AccountInfoInteger(ACCOUNT_LOGIN), InpMagic);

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
   trade.SetDeviationInPoints(InpSlippagePoints);
   trade.SetTypeFillingBySymbol(_Symbol);

   hTrendFast = iMA(_Symbol, InpTrendTF, InpTrendFastEMA, 0, MODE_EMA, PRICE_CLOSE);
   hTrendSlow = iMA(_Symbol, InpTrendTF, InpTrendSlowEMA, 0, MODE_EMA, PRICE_CLOSE);
   hRSI       = iRSI(_Symbol, InpEntryTF, InpRSIPeriod, PRICE_CLOSE);
   hATR       = iATR(_Symbol, InpEntryTF, InpATRPeriod);
   if(hTrendFast == INVALID_HANDLE || hTrendSlow == INVALID_HANDLE ||
      hRSI == INVALID_HANDLE || hATR == INVALID_HANDLE)
     {
      Print("Failed to create indicator handles.");
      return INIT_FAILED;
     }

   if(InpUseGoldFilter)
     {
      goldSymbol = FindGoldSymbol();
      if(goldSymbol == "")
        {
         Print("Gold symbol not found. Set 'Gold symbol' to your broker's gold name, or turn the gold filter off.");
         return INIT_PARAMETERS_INCORRECT;
        }
      hGoldFast = iMA(goldSymbol, InpTrendTF, InpTrendFastEMA, 0, MODE_EMA, PRICE_CLOSE);
      hGoldSlow = iMA(goldSymbol, InpTrendTF, InpTrendSlowEMA, 0, MODE_EMA, PRICE_CLOSE);
      if(hGoldFast == INVALID_HANDLE || hGoldSlow == INVALID_HANDLE)
        {
         Print("Failed to create gold indicator handles for ", goldSymbol);
         return INIT_FAILED;
        }
      Print("Gold confirmation uses ", goldSymbol);
     }

   CheckNewDay();
   EventSetTimer(1);   // risk guard keeps running even when ticks are slow
   PrintFormat("SilverScalperProp ready. Start balance %.2f, daily floor %.2f, DD floor %.2f",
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
   if(hGoldFast != INVALID_HANDLE) IndicatorRelease(hGoldFast);
   if(hGoldSlow != INVALID_HANDLE) IndicatorRelease(hGoldSlow);
   Comment("");
  }

void OnTick()  { Run(); }

void OnTimer()
  {
   CheckNewDay();
   if(!RiskGuard())
      UpdatePanel(haltedForever ? "STOPPED - max drawdown guard" : "Paused for today (limit/target hit)");
   else if(DailyCloseTime() || FridayCloseTime())
      CloseAll("Scheduled close (timer)");   // also fires if no ticks arrive
  }
//+------------------------------------------------------------------+
