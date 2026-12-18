#property strict
#property version "6.32"

// Nhận lệnh từ bot Telegram (repo fx, src/bridge/tcp.js) qua TCP.
// Mỗi dòng là một JSON phẳng:
//   {"id":"m3k9x-1","sym":"XAUUSD","type":"BUY","entry":4147.47,"sl":4140.15,"tp":4161.11,"risk":12.5,"exp":240}
//   exp = thời hạn LIMIT (phút) do server gửi, 0 hoặc thiếu = GTC. Mặc định đổi bằng /exp trên Telegram.
//   {"sym":"BTCUSD","type":"SL","price":94500}  {"type":"TP","price":4164.75}  {"sym":"EURUSD","type":"BE","offset":0.0001}
//   {"type":"CANCEL"}  {"type":"CLOSE","side":"ALL"|"BUY"|"SELL"}
//   sym = tên chuẩn (XAUUSD, BTCUSD, EURUSD...), EA tự dò tên thật của broker (BTCUSDm, EURUSD.c...).
//   Thiếu sym = vàng. offset = khoảng BE theo giá, thiếu = BE_OFFSET_PRICE.

#include <Trade/Trade.mqh>

CTrade trade;

//================ INPUTS =================//

// Chỉ IP hoặc domain, KHÔNG có "http://". Nhớ thêm vào Tools > Options > Expert Advisors > Allow WebRequest/Socket.
input string SOCKET_HOST          = "127.0.0.1";
input int    SOCKET_PORT          = 3002;
input string SOCKET_TOKEN         = "CHANGE_ME";
// Id của EA này (chữ/số). Lệnh có hậu tố "@<id>" chỉ tới EA có id trùng (hoặc số tài khoản trùng); không hậu tố = mọi EA.
input string EA_ID                = "";
input int    SOCKET_TIMER_MS      = 100;
input int    RECONNECT_SECONDS    = 3;
input long   MAGIC                = 2501153001;
input string COMMENT_TXT          = "";
input bool   DEBUG_LOG            = false;

// Khoảng BE (đơn vị giá) khi server không gửi offset. Server gửi offset riêng cho từng cặp.
input double BE_OFFSET_PRICE      = 0.1;

// Chốt chặn tại tài khoản: risk (USD) trong lệnh lớn hơn mức này => bỏ lệnh. 0 = không chặn.
input double MAX_RISK_MONEY       = 100;

// Hệ số quy USD sang tiền tệ tài khoản. 0 = tự nhận (USC / cent -> 100, còn lại 1).
input double RISK_CURRENCY_FACTOR = 0;

// Lệnh CANCEL: false = hủy MỌI lệnh Buy/Sell Limit trên cặp được chỉ định (kể cả đặt tay).
// true = chỉ hủy lệnh Limit do EA này đặt (đúng MAGIC).
input bool   CANCEL_ONLY_OWN_ORDERS = false;

// Lệnh CLOSE: false = đóng MỌI position trên cặp được chỉ định (kể cả vào tay). true = chỉ position đúng MAGIC.
input bool   CLOSE_ONLY_OWN_POSITIONS = false;

// false = cho phép đổi chart sang cặp khác (EA chỉ tự chuyển chart khi symbol của chart không dùng được).
// true = luôn ép chart về vàng như trước.
input bool   FORCE_GOLD_CHART = false;

//================ SYMBOL CANDIDATES =================//

const string GOLD_CANDIDATES[] =
{
   "XAUUSD", "XAUUSDc", "XAUUSD.sc", "XAUUSD.c",
   "XAUUSDm", "XAUUSD.a", "XAUUSD.v", "GOLD"
};

//================ GLOBALS =================//

long     g_last_login           = -1;
int      g_socket               = INVALID_HANDLE;
string   g_socket_buffer        = "";
datetime g_last_connect_attempt = 0;
datetime g_last_heartbeat       = 0;
datetime g_last_second          = 0;   // OnTimer: việc định kỳ (dò symbol, chart, expiry) chạy 1 lần/giây
string   g_trade_symbol         = "";

// Cache symbol khác vàng: tên chuẩn (BTCUSD) -> tên thật của broker (BTCUSDm)
string   g_sym_base[];
string   g_sym_real[];

bool     g_chart_recovering     = false;
bool     g_pending_chart        = false;
datetime g_last_chart_recovery  = 0;

//================ LOG / STRING =================//

// Log quan trọng (vào lệnh, từ chối lệnh) luôn in ra, không phụ thuộc DEBUG_LOG.
void Info(const string msg)
{
   Print(TimeToString(TimeCurrent(), TIME_DATE | TIME_SECONDS), " | ", msg);
}

// Log chi tiết: chỉ in khi DEBUG_LOG = true.
void Log(const string msg)
{
   if(DEBUG_LOG)
      Info(msg);
}

string Trim(string value)
{
   StringTrimLeft(value);
   StringTrimRight(value);
   return value;
}

// Bỏ khoảng trắng hai đầu rồi viết hoa.
string Upper(string value)
{
   value = Trim(value);
   StringToUpper(value);
   return value;
}

//================ SYMBOL UTILS =================//

bool IsUsableSymbol(const string symbol)
{
   if(symbol == "")
      return false;

   if(!(bool)SymbolInfoInteger(symbol, SYMBOL_EXIST))
      return false;

   return (ENUM_SYMBOL_TRADE_MODE)SymbolInfoInteger(symbol, SYMBOL_TRADE_MODE)
          != SYMBOL_TRADE_MODE_DISABLED;
}

bool TrySelect(const string symbol)
{
   if(!IsUsableSymbol(symbol))
      return false;

   ResetLastError();

   if(SymbolSelect(symbol, true))
      return true;

   Log(StringFormat("SYMBOL SELECT FAILED | symbol=%s | error=%d", symbol, GetLastError()));
   return false;
}

// Vàng là cặp mặc định (lệnh không có sym). EA tự dò symbol vàng của broker hiện tại.
string ResolveGoldSymbol()
{
   for(int i = 0; i < ArraySize(GOLD_CANDIDATES); i++)
      if(TrySelect(GOLD_CANDIDATES[i]))
         return GOLD_CANDIDATES[i];

   // Dự phòng: quét Market Watch, lấy symbol bắt đầu bằng "XAU".
   int total = SymbolsTotal(true);

   for(int i = 0; i < total; i++)
   {
      string symbol = SymbolName(i, true);

      if(StringFind(Upper(symbol), "XAU") != 0)
         continue;

      if(TrySelect(symbol))
         return symbol;
   }

   Log(StringFormat("GOLD SYMBOL NOT FOUND | company=%s | server=%s",
                    AccountInfoString(ACCOUNT_COMPANY),
                    AccountInfoString(ACCOUNT_SERVER)));

   return "";
}

// Tên chuẩn từ server -> symbol thật của broker. Rỗng / XAUUSD = vàng (g_trade_symbol).
// Cặp khác: thử đúng tên, rồi quét mọi symbol của broker lấy cái đầu tiên bắt đầu bằng tên chuẩn.
string ResolveSymbolFor(string base)
{
   base = Upper(base);

   if(base == "" || base == "XAUUSD")
   {
      if(!IsUsableSymbol(g_trade_symbol))
         g_trade_symbol = ResolveGoldSymbol();

      return g_trade_symbol;
   }

   // Vị trí trong cache (n = chưa có)
   int n   = ArraySize(g_sym_base);
   int idx = 0;

   while(idx < n && g_sym_base[idx] != base)
      idx++;

   if(idx < n && IsUsableSymbol(g_sym_real[idx]))
      return g_sym_real[idx];

   string found = "";

   if(TrySelect(base))
      found = base;
   else
   {
      int total = SymbolsTotal(false);

      for(int i = 0; i < total && found == ""; i++)
      {
         string symbol = SymbolName(i, false);

         if(StringFind(Upper(symbol), base) == 0 && TrySelect(symbol))
            found = symbol;
      }
   }

   if(found == "")
   {
      Info(StringFormat("SYMBOL NOT FOUND | %s | company=%s", base, AccountInfoString(ACCOUNT_COMPANY)));
      return "";
   }

   if(idx == n)
   {
      ArrayResize(g_sym_base, n + 1);
      ArrayResize(g_sym_real, n + 1);
      g_sym_base[idx] = base;
   }

   g_sym_real[idx] = found;

   Log(StringFormat("SYMBOL RESOLVED | %s -> %s", base, found));

   return found;
}

//================ CHART SYMBOL =================//

string PickChartSymbol()
{
   if(IsUsableSymbol(g_trade_symbol))
      return g_trade_symbol;

   g_trade_symbol = ResolveGoldSymbol();

   if(g_trade_symbol != "")
      return g_trade_symbol;

   for(int pass = 0; pass < 2; pass++)
   {
      bool selectedOnly = (pass == 0);   // 0 = Market Watch, 1 = toàn bộ broker
      int  total        = SymbolsTotal(selectedOnly);

      for(int i = 0; i < total; i++)
      {
         string symbol = SymbolName(i, selectedOnly);

         if(TrySelect(symbol))
            return symbol;
      }
   }

   return "";
}

void SyncChartSymbol()
{
   // Ngăn gọi lồng nhau khi ChartSetSymbolPeriod phát sinh CHARTEVENT_CHART_CHANGE.
   if(g_chart_recovering)
      return;

   string chartSymbol = Symbol();

   bool needGoldChart = g_pending_chart &&
                        !(IsUsableSymbol(g_trade_symbol) && chartSymbol == g_trade_symbol);

   if(IsUsableSymbol(chartSymbol) && !needGoldChart)
      return;

   datetime now = TimeLocal();

   if(now - g_last_chart_recovery < 2)
      return;

   g_last_chart_recovery = now;
   g_chart_recovering    = true;

   string safeSymbol = PickChartSymbol();

   if(safeSymbol == "")
   {
      Log("NO SAFE CHART SYMBOL FOUND");
      g_chart_recovering = false;
      return;
   }

   ResetLastError();

   bool requested = ChartSetSymbolPeriod(0, safeSymbol, (ENUM_TIMEFRAMES)Period());
   int  errorCode = GetLastError();

   Log(StringFormat("CHART SYMBOL RECOVERY | old=%s | new=%s | requested=%d | error=%d",
                    chartSymbol, safeSymbol, (int)requested, errorCode));

   if(requested)
      ChartRedraw(0);

   g_chart_recovering = false;
}

//================ NORMALIZE =================//

double NormalizePrice(const string symbol, const double price)
{
   return NormalizeDouble(price, (int)SymbolInfoInteger(symbol, SYMBOL_DIGITS));
}

// Làm tròn XUỐNG theo volume step. Nhỏ hơn lot tối thiểu => trả 0 (bỏ lệnh) để không vượt rủi ro.
double FloorVolume(const string symbol, const double volume)
{
   double volumeMin  = SymbolInfoDouble(symbol, SYMBOL_VOLUME_MIN);
   double volumeMax  = SymbolInfoDouble(symbol, SYMBOL_VOLUME_MAX);
   double volumeStep = SymbolInfoDouble(symbol, SYMBOL_VOLUME_STEP);

   if(volumeStep <= 0.0)
      volumeStep = 0.01;

   // +1e-9 để 0.14 / 0.01 = 13.99999999 không bị floor thành 13
   double lot = MathFloor(volume / volumeStep + 1e-9) * volumeStep;

   if(lot < volumeMin - 1e-12)
      return 0.0;

   lot = MathMin(lot, volumeMax);

   int stepDigits = (int)MathMax(0.0, MathCeil(-MathLog10(volumeStep) - 1e-9));

   return NormalizeDouble(lot, stepDigits);
}

//================ RISK -> LOT =================//

double RiskCurrencyFactor()
{
   if(RISK_CURRENCY_FACTOR > 0.0)
      return RISK_CURRENCY_FACTOR;

   string currency = Upper(AccountInfoString(ACCOUNT_CURRENCY));

   if(currency == "USC" || currency == "USX" || StringFind(currency, "CENT") >= 0)
      return 100.0;

   return 1.0;
}

// lossPerLot: số tiền (tiền tệ tài khoản) mất khi 1 lot đi từ entry tới SL.
// OrderCalcProfit đã tính sẵn contract size, tick value, tỷ giá của broker này.
double CalcLotForRisk(const string symbol,
                      const bool isBuy,
                      const double entry,
                      const double stopLoss,
                      const double riskAccountMoney,
                      double &lossPerLot)
{
   lossPerLot = 0.0;

   if(stopLoss <= 0.0 || riskAccountMoney <= 0.0)
      return 0.0;

   double pnl = 0.0;

   ResetLastError();

   if(!OrderCalcProfit(isBuy ? ORDER_TYPE_BUY : ORDER_TYPE_SELL,
                       symbol, 1.0, entry, stopLoss, pnl))
   {
      Info(StringFormat("ORDER CALC PROFIT FAILED | symbol=%s | error=%d", symbol, GetLastError()));
      return 0.0;
   }

   // pnl >= 0 nghĩa là SL nằm sai phía entry
   if(pnl >= 0.0)
      return 0.0;

   lossPerLot = -pnl;

   return FloorVolume(symbol, riskAccountMoney / lossPerLot);
}

//================ TCP SOCKET =================//

void CloseSignalSocket(const string reason = "")
{
   if(g_socket != INVALID_HANDLE)
   {
      SocketClose(g_socket);
      g_socket = INVALID_HANDLE;
   }

   g_socket_buffer = "";

   if(reason != "")
      Log("SOCKET CLOSED | " + reason);
}

bool SendSocketLine(const string line)
{
   if(g_socket == INVALID_HANDLE || !SocketIsConnected(g_socket))
      return false;

   uchar data[];
   int length = StringToCharArray(line + "\n", data, 0, WHOLE_ARRAY, CP_UTF8) - 1;

   if(length <= 0)
      return false;

   ResetLastError();
   int sent = SocketSend(g_socket, data, (uint)length);

   if(sent != length)
   {
      Log(StringFormat("SOCKET SEND FAILED | sent=%d/%d | error=%d",
                       sent, length, GetLastError()));
      CloseSignalSocket("send failed");
      return false;
   }

   return true;
}

bool ConnectSignalSocket()
{
   if(g_socket != INVALID_HANDLE && SocketIsConnected(g_socket))
      return true;

   datetime now = TimeLocal();

   if(now - g_last_connect_attempt < RECONNECT_SECONDS)
      return false;

   g_last_connect_attempt = now;
   CloseSignalSocket();

   ResetLastError();
   g_socket = SocketCreate(SOCKET_DEFAULT);

   if(g_socket == INVALID_HANDLE)
   {
      Log(StringFormat("SOCKET CREATE FAILED | error=%d", GetLastError()));
      return false;
   }

   SocketTimeouts(g_socket, 1000, 1000);
   ResetLastError();

   if(!SocketConnect(g_socket, SOCKET_HOST, (uint)SOCKET_PORT, 2000))
   {
      Log(StringFormat("SOCKET CONNECT FAILED | %s:%d | error=%d",
                       SOCKET_HOST, SOCKET_PORT, GetLastError()));
      CloseSignalSocket();
      return false;
   }

   string hello = StringFormat(
      "{\"type\":\"HELLO\",\"token\":\"%s\",\"login\":%I64d,\"server\":\"%s\",\"id\":\"%s\"}",
      SOCKET_TOKEN,
      (long)AccountInfoInteger(ACCOUNT_LOGIN),
      AccountInfoString(ACCOUNT_SERVER),
      EA_ID);

   if(!SendSocketLine(hello))
      return false;

   g_last_heartbeat = TimeLocal();

   Log(StringFormat("SOCKET CONNECTED | %s:%d | login=%I64d",
                    SOCKET_HOST, SOCKET_PORT,
                    (long)AccountInfoInteger(ACCOUNT_LOGIN)));

   return true;
}

void ProcessSignalJson(string json);

void ReadSignalSocket()
{
   // true = socket đang kết nối (vừa kiểm SocketIsConnected hoặc vừa kết nối + gửi HELLO xong)
   if(!ConnectSignalSocket())
      return;

   uint available = SocketIsReadable(g_socket);

   while(available > 0)
   {
      uchar bytes[];
      int readCount = SocketRead(g_socket, bytes, available, 10);

      if(readCount <= 0)
      {
         CloseSignalSocket("read failed");
         return;
      }

      g_socket_buffer += CharArrayToString(bytes, 0, readCount, CP_UTF8);

      if(StringLen(g_socket_buffer) > 1024 * 1024)
      {
         CloseSignalSocket("receive buffer overflow");
         return;
      }

      available = SocketIsReadable(g_socket);
   }

   while(true)
   {
      int newline = StringFind(g_socket_buffer, "\n");

      if(newline < 0)
         break;

      string line = Trim(StringSubstr(g_socket_buffer, 0, newline));
      g_socket_buffer = StringSubstr(g_socket_buffer, newline + 1);

      if(line == "" || line == "PONG")
         continue;

      if(line == "AUTH_OK")
      {
         Info(StringFormat("SOCKET AUTH OK | login=%I64d | server=%s",
                           (long)AccountInfoInteger(ACCOUNT_LOGIN),
                           AccountInfoString(ACCOUNT_SERVER)));
         continue;
      }

      if(line == "PING")
      {
         SendSocketLine("PONG");
         continue;
      }

      if(line == "AUTH_FAILED")
      {
         Info("SOCKET AUTH FAILED: sai SOCKET_TOKEN");
         CloseSignalSocket("authentication failed");
         return;
      }

      ProcessSignalJson(line);
   }

   datetime now = TimeLocal();

   if(now - g_last_heartbeat >= 20 && SendSocketLine("PING"))
      g_last_heartbeat = now;
}

//================ SIMPLE JSON PARSER =================//
// Chỉ dùng cho JSON phẳng do server tự sinh. Không hỗ trợ object lồng / mảng.

bool HasKey(const string json, const string key)
{
   return StringFind(json, "\"" + key + "\"") >= 0;
}

// Vị trí ngay sau dấu ":" của key; không có key => -1
int ValuePos(const string json, const string key)
{
   int keyPosition = StringFind(json, "\"" + key + "\"");
   if(keyPosition < 0)
      return -1;

   int colonPosition = StringFind(json, ":", keyPosition);
   return (colonPosition < 0) ? -1 : colonPosition + 1;
}

string GetString(const string json, const string key)
{
   int valueStart = ValuePos(json, key);
   if(valueStart < 0)
      return "";

   int quoteStart = StringFind(json, "\"", valueStart);
   if(quoteStart < 0)
      return "";

   quoteStart++;

   int quoteEnd = StringFind(json, "\"", quoteStart);
   if(quoteEnd < 0)
      return "";

   return StringSubstr(json, quoteStart, quoteEnd - quoteStart);
}

double GetDouble(const string json, const string key)
{
   int valueStart = ValuePos(json, key);
   if(valueStart < 0)
      return 0.0;

   int valueEnd = StringFind(json, ",", valueStart);

   if(valueEnd < 0)
      valueEnd = StringFind(json, "}", valueStart);

   if(valueEnd < 0)
      return 0.0;

   return StringToDouble(StringSubstr(json, valueStart, valueEnd - valueStart));
}

//================ LEVEL VALIDATION =================//

bool IsLevelValid(const string symbol,
                  const ENUM_POSITION_TYPE side,
                  const bool isStop,
                  const double level,
                  const double currentPrice,
                  const bool useFreeze)
{
   if(level <= 0.0)
      return false;

   int requiredLevel = (int)SymbolInfoInteger(symbol, SYMBOL_TRADE_STOPS_LEVEL);

   if(useFreeze)
      requiredLevel = MathMax(requiredLevel,
                              (int)SymbolInfoInteger(symbol, SYMBOL_TRADE_FREEZE_LEVEL));

   double minimumDistance = requiredLevel * SymbolInfoDouble(symbol, SYMBOL_POINT);

   // BUY-SL và SELL-TP phải nằm dưới giá hiện tại; hai trường hợp còn lại nằm trên.
   bool mustBeBelow = ((side == POSITION_TYPE_BUY) == isStop);

   return mustBeBelow ? (level <= currentPrice - minimumDistance)
                      : (level >= currentPrice + minimumDistance);
}

//================ SL / TP / BE ALL =================//

// type: "SL" | "TP" | "BE". Áp cho mọi position đang mở trên symbol;
// position nào mà mức này nằm sai phía thì bỏ qua.
// Lệnh "ALL BE": tìm offset BE cho symbol của position theo bases/off_<CẶP> trong JSON.
// Vàng (g_trade_symbol) = XAUUSD; cặp khác: base đầu tiên mà tên symbol bắt đầu bằng nó.
bool BeOffsetForSymbol(const string posSymbol, const string json, double &offset)
{
   string base = "";

   if(posSymbol != "" && posSymbol == g_trade_symbol)
      base = "XAUUSD";
   else
   {
      string upper = Upper(posSymbol);
      string bases[];
      int n = StringSplit(GetString(json, "bases"), ',', bases);

      for(int i = 0; i < n && base == ""; i++)
      {
         string b = Upper(bases[i]);

         if(b != "" && StringFind(upper, b) == 0)
            base = b;
      }
   }

   if(base == "" || !HasKey(json, "off_" + base))
      return false;

   offset = GetDouble(json, "off_" + base);
   return true;
}

// symbol rỗng = mọi cặp (lệnh ALL). allJson: JSON gốc của "ALL BE" để lấy offset từng cặp.
int ApplyLevel(const string type, const double requestedPrice, const string symbol, const double beOffset,
               const string allJson = "")
{
   bool isBE = (type == "BE");
   bool isSL = (type == "SL");
   bool isTP = (type == "TP");

   if(!isBE && !isSL && !isTP)
      return 0;

   if(!isBE && requestedPrice <= 0.0)
   {
      Info(StringFormat("%s FAILED | giá không hợp lệ=%.5f", type, requestedPrice));
      return 0;
   }

   bool   allSymbols = (symbol == "");
   bool   touchesSL  = (isBE || isSL);

   int modifiedCount  = 0;
   int totalPositions = PositionsTotal();

   for(int i = totalPositions - 1; i >= 0; i--)
   {
      ulong ticket = PositionGetTicket(i);

      if(ticket == 0 || !PositionSelectByTicket(ticket))
         continue;

      string posSymbol = PositionGetString(POSITION_SYMBOL);

      if(!allSymbols && posSymbol != symbol)
         continue;

      double offset = beOffset;

      if(isBE && allSymbols && !BeOffsetForSymbol(posSymbol, allJson, offset))
      {
         Info(StringFormat("BE SKIP | ticket=%I64u | %s | không rõ offset", ticket, posSymbol));
         continue;
      }

      int    digits    = (int)SymbolInfoInteger(posSymbol, SYMBOL_DIGITS);
      double halfPoint = SymbolInfoDouble(posSymbol, SYMBOL_POINT) * 0.5;

      ENUM_POSITION_TYPE side = (ENUM_POSITION_TYPE)PositionGetInteger(POSITION_TYPE);

      double currentSL    = PositionGetDouble(POSITION_SL);
      double currentTP    = PositionGetDouble(POSITION_TP);
      double currentPrice = PositionGetDouble(POSITION_PRICE_CURRENT);

      if(currentPrice <= 0.0)
         continue;

      double target = requestedPrice;

      if(isBE)
      {
         double openPrice = PositionGetDouble(POSITION_PRICE_OPEN);

         target = (side == POSITION_TYPE_BUY)
                  ? openPrice + offset
                  : openPrice - offset;
      }

      target = NormalizeDouble(target, digits);

      double existing = touchesSL ? currentSL : currentTP;

      if(existing > 0.0 && MathAbs(existing - target) < halfPoint)
         continue;

      // BE không được kéo SL về vị trí xấu hơn hiện tại.
      if(isBE)
      {
         if(side == POSITION_TYPE_BUY && currentSL > target)
            continue;

         if(side == POSITION_TYPE_SELL && currentSL > 0.0 && currentSL < target)
            continue;
      }

      if(!IsLevelValid(posSymbol, side, touchesSL, target, currentPrice, !isBE))
      {
         Log(StringFormat("%s SKIP | ticket=%I64u | %s %s | mức=%.*f | giá=%.*f",
                          type, ticket, posSymbol, side == POSITION_TYPE_BUY ? "BUY" : "SELL",
                          digits, target, digits, currentPrice));
         continue;
      }

      double newSL = touchesSL ? target : currentSL;
      double newTP = touchesSL ? currentTP : target;

      ResetLastError();

      bool ok = trade.PositionModify(ticket, newSL, newTP);
      uint retcode = trade.ResultRetcode();

      if(!ok || (retcode != TRADE_RETCODE_DONE && retcode != TRADE_RETCODE_NO_CHANGES))
      {
         Info(StringFormat("%s FAIL | ticket=%I64u | ret=%u | %s | error=%d",
                           type, ticket, retcode,
                           trade.ResultRetcodeDescription(), GetLastError()));
         continue;
      }

      modifiedCount++;
   }

   int logDigits = allSymbols ? 5 : (int)SymbolInfoInteger(symbol, SYMBOL_DIGITS);

   Info(StringFormat("%s ALL | symbol=%s | price=%.*f | modified=%d",
                     type, allSymbols ? "ALL" : symbol, logDigits, requestedPrice, modifiedCount));

   return modifiedCount;
}

//================ CANCEL =================//

// Chỉ hủy Buy Limit / Sell Limit trên symbol (rỗng = mọi cặp). Lệnh Stop, Stop Limit giữ nguyên.
int CancelPendingOrders(const string symbol)
{
   int cancelled = 0;
   int failed    = 0;

   for(int i = OrdersTotal() - 1; i >= 0; i--)
   {
      ulong ticket = OrderGetTicket(i);

      if(ticket == 0 || !OrderSelect(ticket))
         continue;

      if(symbol != "" && OrderGetString(ORDER_SYMBOL) != symbol)
         continue;

      if(CANCEL_ONLY_OWN_ORDERS && OrderGetInteger(ORDER_MAGIC) != MAGIC)
         continue;

      ENUM_ORDER_TYPE orderType = (ENUM_ORDER_TYPE)OrderGetInteger(ORDER_TYPE);

      if(orderType != ORDER_TYPE_BUY_LIMIT && orderType != ORDER_TYPE_SELL_LIMIT)
         continue;

      ResetLastError();

      if(trade.OrderDelete(ticket) && trade.ResultRetcode() == TRADE_RETCODE_DONE)
         cancelled++;
      else
      {
         failed++;
         Info(StringFormat("CANCEL FAIL | ticket=%I64u | ret=%u | %s | error=%d",
                           ticket, trade.ResultRetcode(),
                           trade.ResultRetcodeDescription(), GetLastError()));
      }
   }

   Info(StringFormat("CANCEL | symbol=%s | ownOnly=%d | cancelled=%d | failed=%d",
                     symbol == "" ? "ALL" : symbol, (int)CANCEL_ONLY_OWN_ORDERS, cancelled, failed));

   return cancelled;
}

//================ CLOSE =================//

// side: "BUY" | "SELL" | còn lại = đóng cả hai chiều. symbol rỗng = mọi cặp.
int ClosePositions(const string side, const string symbol)
{
   bool onlyBuy  = (side == "BUY");
   bool onlySell = (side == "SELL");

   int closed = 0;
   int failed = 0;

   for(int i = PositionsTotal() - 1; i >= 0; i--)
   {
      ulong ticket = PositionGetTicket(i);

      if(ticket == 0 || !PositionSelectByTicket(ticket))
         continue;

      if(symbol != "" && PositionGetString(POSITION_SYMBOL) != symbol)
         continue;

      if(CLOSE_ONLY_OWN_POSITIONS && PositionGetInteger(POSITION_MAGIC) != MAGIC)
         continue;

      ENUM_POSITION_TYPE type = (ENUM_POSITION_TYPE)PositionGetInteger(POSITION_TYPE);

      if((onlyBuy && type != POSITION_TYPE_BUY) || (onlySell && type != POSITION_TYPE_SELL))
         continue;

      ResetLastError();

      if(trade.PositionClose(ticket) && trade.ResultRetcode() == TRADE_RETCODE_DONE)
         closed++;
      else
      {
         failed++;
         Info(StringFormat("CLOSE FAIL | ticket=%I64u | ret=%u | %s | error=%d",
                           ticket, trade.ResultRetcode(),
                           trade.ResultRetcodeDescription(), GetLastError()));
      }
   }

   Info(StringFormat("CLOSE | side=%s | symbol=%s | ownOnly=%d | closed=%d | failed=%d",
                     (onlyBuy || onlySell) ? side : "ALL", symbol == "" ? "ALL" : symbol,
                     (int)CLOSE_ONLY_OWN_POSITIONS, closed, failed));

   return closed;
}

//================ EXPIRY DO EA QUẢN LÝ =================//
// Khi broker không nhận expiration, lệnh đặt GTC và hạn lưu ở GlobalVariable
// (còn qua restart EA/terminal). OnTimer kiểm tra mỗi giây và tự hủy khi tới hạn.

string ExpiryVarPrefix()
{
   return StringFormat("fxexp_%I64d_", AccountInfoInteger(ACCOUNT_LOGIN));
}

string ExpiryVarName(const ulong ticket)
{
   return ExpiryVarPrefix() + StringFormat("%I64u", ticket);
}

void CheckManagedExpiry()
{
   string   prefix = ExpiryVarPrefix();
   datetime now    = TimeTradeServer();

   for(int i = GlobalVariablesTotal() - 1; i >= 0; i--)
   {
      string name = GlobalVariableName(i);

      if(StringFind(name, prefix) != 0)
         continue;

      ulong ticket = (ulong)StringToInteger(StringSubstr(name, StringLen(prefix)));

      // Đã khớp / đã hủy => không còn pending
      if(ticket == 0 || !OrderSelect(ticket))
      {
         GlobalVariableDel(name);
         continue;
      }

      datetime deadline = (datetime)GlobalVariableGet(name);

      if(now < deadline)
         continue;

      ResetLastError();

      if(trade.OrderDelete(ticket))
      {
         GlobalVariableDel(name);
         Info(StringFormat("EXPIRED (EA) | ticket=%I64u | hạn %s", ticket, TimeToString(deadline, TIME_DATE | TIME_SECONDS)));
      }
      else
      {
         Info(StringFormat("EXPIRE FAIL | ticket=%I64u | ret=%u | %s | error=%d",
                           ticket, trade.ResultRetcode(), trade.ResultRetcodeDescription(), GetLastError()));
      }
   }
}

//================ PLACE ORDER =================//

bool PlaceLimit(const bool isBuy,
                const string symbol,
                const double lot,
                const double entry,
                const double stopLoss,
                const double takeProfit,
                const int expMin,
                bool &managedExpiry)
{
   managedExpiry = false;

   // Thời hạn pending LIMIT tính từ lúc nhận lệnh (phút). 0 = GTC.
   // Dùng giờ server thật (TimeTradeServer), không dùng TimeCurrent (giờ tick cuối, có thể trễ).
   ENUM_ORDER_TYPE_TIME timeType = (expMin > 0) ? ORDER_TIME_SPECIFIED : ORDER_TIME_GTC;
   datetime expiry = (expMin > 0)
                     ? (datetime)(TimeTradeServer() + (long)expMin * 60)
                     : (datetime)0;

   // = trade.BuyLimit / SellLimit (lot > 0 và symbol đã kiểm tra trước khi gọi)
   ENUM_ORDER_TYPE orderType = isBuy ? ORDER_TYPE_BUY_LIMIT : ORDER_TYPE_SELL_LIMIT;

   ResetLastError();

   bool ok = trade.OrderOpen(symbol, orderType, lot, 0.0, entry, stopLoss, takeProfit, timeType, expiry, COMMENT_TXT);

   // Broker không nhận expiry (hạn quá ngắn / không hỗ trợ) => đặt GTC rồi EA tự hủy khi tới hạn
   if(!ok && timeType == ORDER_TIME_SPECIFIED)
   {
      uint   rejRet  = trade.ResultRetcode();
      string rejDesc = trade.ResultRetcodeDescription();

      ResetLastError();

      ok = trade.OrderOpen(symbol, orderType, lot, 0.0, entry, stopLoss, takeProfit, ORDER_TIME_GTC, 0, COMMENT_TXT);

      if(ok && trade.ResultOrder() > 0)
      {
         ulong ticket = trade.ResultOrder();
         GlobalVariableSet(ExpiryVarName(ticket), (double)expiry);
         managedExpiry = true;

         Info(StringFormat("LIMIT expiry bị từ chối (ret=%u | %s) -> GTC, EA tự hủy ticket=%I64u lúc %s",
                           rejRet, rejDesc, ticket, TimeToString(expiry, TIME_DATE | TIME_SECONDS)));
      }
   }

   return ok;
}

// BUY/SELL: đặt LIMIT tại entry. Nếu giá đã đi qua entry theo hướng có lợi
// (BUY: Ask <= entry, SELL: Bid >= entry) thì vào MARKET, lot tính lại theo giá khớp.
void PlaceSignalOrder(const bool isBuy, const string json, const string symbol)
{
   string id    = GetString(json, "id");
   string side  = isBuy ? "BUY" : "SELL";
   double entry = GetDouble(json, "entry");
   double sl    = GetDouble(json, "sl");
   double tp    = GetDouble(json, "tp");
   double risk  = GetDouble(json, "risk");
   int    expMin = (int)MathMax(0.0, GetDouble(json, "exp"));

   if(entry <= 0.0 || sl <= 0.0 || risk <= 0.0)
   {
      Info(StringFormat("REJECTED | id=%s | thiếu entry/sl/risk | %s", id, json));
      return;
   }

   if(MAX_RISK_MONEY > 0.0 && risk > MAX_RISK_MONEY)
   {
      Info(StringFormat("REJECTED | id=%s | risk=%.2f USD > MAX_RISK_MONEY=%.2f USD", id, risk, MAX_RISK_MONEY));
      return;
   }

   if(!SymbolSelect(symbol, true))
   {
      Info(StringFormat("REJECTED | id=%s | không chọn được symbol %s", id, symbol));
      return;
   }

   trade.SetTypeFillingBySymbol(symbol);

   int digits = (int)SymbolInfoInteger(symbol, SYMBOL_DIGITS);

   entry = NormalizePrice(symbol, entry);
   sl    = NormalizePrice(symbol, sl);
   tp    = (tp > 0.0) ? NormalizePrice(symbol, tp) : 0.0;

   MqlTick tick;

   if(!SymbolInfoTick(symbol, tick) || tick.ask <= 0.0 || tick.bid <= 0.0)
   {
      Info(StringFormat("REJECTED | id=%s | không lấy được giá hiện tại", id));
      return;
   }

   double minDistance = SymbolInfoInteger(symbol, SYMBOL_TRADE_STOPS_LEVEL) * SymbolInfoDouble(symbol, SYMBOL_POINT);
   double marketPrice = isBuy ? tick.ask : tick.bid;

   // LIMIT chỉ hợp lệ khi entry nằm dưới Ask (BUY) / trên Bid (SELL) ít nhất stops level
   bool   useMarket = isBuy ? (entry > tick.ask - minDistance) : (entry < tick.bid + minDistance);
   double price     = useMarket ? marketPrice : entry;

   if(isBuy ? (sl >= price) : (sl <= price))
   {
      Info(StringFormat("REJECTED | id=%s | %s | giá %.*f đã chạm/vượt SL %.*f", id, side, digits, price, digits, sl));
      return;
   }

   string currency    = AccountInfoString(ACCOUNT_CURRENCY);
   double riskAccount = risk * RiskCurrencyFactor();
   double lossPerLot  = 0.0;
   double lot         = CalcLotForRisk(symbol, isBuy, price, sl, riskAccount, lossPerLot);

   if(lot <= 0.0)
   {
      double minLot = SymbolInfoDouble(symbol, SYMBOL_VOLUME_MIN);

      Info(StringFormat("REJECTED | id=%s | lot < min | risk=%.2f %s | minLot=%.3f cần risk=%.2f %s",
                        id, riskAccount, currency, minLot, minLot * lossPerLot, currency));
      return;
   }

   ResetLastError();

   bool managedExpiry = false;
   bool ok = useMarket
      ? (isBuy ? trade.Buy(lot, symbol, 0.0, sl, tp, COMMENT_TXT)
               : trade.Sell(lot, symbol, 0.0, sl, tp, COMMENT_TXT))
      : PlaceLimit(isBuy, symbol, lot, entry, sl, tp, expMin, managedExpiry);

   uint retcode = trade.ResultRetcode();

   if(!ok || (retcode != TRADE_RETCODE_DONE && retcode != TRADE_RETCODE_PLACED))
   {
      Info(StringFormat("TRADE FAIL | id=%s | %s %s | lot=%.3f | ret=%u | %s | error=%d",
                        id, side, useMarket ? "MARKET" : "LIMIT", lot, retcode,
                        trade.ResultRetcodeDescription(), GetLastError()));
      return;
   }

   Info(StringFormat("TRADE OK | id=%s | %s %s | ticket=%I64u | %s | lot=%.3f | entry=%.*f | sl=%.*f | tp=%.*f | risk=%.2f/%.2f %s | exp=%s",
                     id, side, useMarket ? "MARKET" : "LIMIT", trade.ResultOrder(), symbol, lot,
                     digits, price, digits, sl, digits, tp,
                     lot * lossPerLot, riskAccount, currency,
                     useMarket ? "-" : (expMin > 0 ? IntegerToString(expMin) + "m" + (managedExpiry ? " (EA tự hủy)" : "") : "GTC")));
}

//================ SIGNAL DISPATCH =================//

void ProcessSignalJson(string json)
{
   json = Trim(json);

   if(StringLen(json) < 2 || StringFind(json, "{") < 0)
      return;

   string type = Upper(GetString(json, "type"));
   string base = GetString(json, "sym");

   if(type != "BUY" && type != "SELL" && type != "SL" && type != "TP" &&
      type != "BE" && type != "CANCEL" && type != "CLOSE")
   {
      Info("UNSUPPORTED | " + json);
      return;
   }

   // symbol rỗng = tiền tố ALL: CLOSE / CANCEL / BE trên mọi cặp (không dò symbol).
   string symbol = "";

   if(Upper(base) == "ALL")
   {
      if(type != "CLOSE" && type != "CANCEL" && type != "BE")
      {
         Info(StringFormat("REJECTED | %s | ALL chỉ dùng với CLOSE, CANCEL, BE | %s", type, json));
         return;
      }
   }
   else
   {
      symbol = ResolveSymbolFor(base);

      if(symbol == "")
      {
         Info(StringFormat("REJECTED | %s | không tìm thấy symbol %s trên broker | %s",
                           type, base == "" ? "XAUUSD" : base, json));
         return;
      }
   }

   if(type == "BUY" || type == "SELL")
      PlaceSignalOrder(type == "BUY", json, symbol);
   else if(type == "SL" || type == "TP")
      ApplyLevel(type, GetDouble(json, "price"), symbol, 0.0);
   else if(type == "BE")   // "offset" có trong JSON thì dùng (kể cả 0); ALL BE lấy off_<CẶP> theo từng position
      ApplyLevel(type, 0.0, symbol, HasKey(json, "offset") ? GetDouble(json, "offset") : BE_OFFSET_PRICE, json);
   else if(type == "CANCEL")
      CancelPendingOrders(symbol);
   else                    // CLOSE: side BUY / SELL, thiếu hoặc ALL = cả hai chiều
      ClosePositions(Upper(GetString(json, "side")), symbol);
}

//================ INIT / DEINIT =================//

int OnInit()
{
   if(SOCKET_PORT <= 0 || SOCKET_PORT > 65535)
   {
      Print("SOCKET_PORT must be between 1 and 65535");
      return INIT_PARAMETERS_INCORRECT;
   }

   if(StringFind(SOCKET_HOST, "://") >= 0)
   {
      Print("SOCKET_HOST chỉ ghi IP hoặc domain, không có http://");
      return INIT_PARAMETERS_INCORRECT;
   }

   if(SOCKET_TIMER_MS < 20)
   {
      Print("SOCKET_TIMER_MS must be >= 20");
      return INIT_PARAMETERS_INCORRECT;
   }

   if(RECONNECT_SECONDS < 1)
   {
      Print("RECONNECT_SECONDS must be >= 1");
      return INIT_PARAMETERS_INCORRECT;
   }

   if(MAX_RISK_MONEY < 0.0 || RISK_CURRENCY_FACTOR < 0.0)
   {
      Print("MAX_RISK_MONEY và RISK_CURRENCY_FACTOR phải >= 0");
      return INIT_PARAMETERS_INCORRECT;
   }

   trade.SetExpertMagicNumber(MAGIC);

   g_last_login   = (long)AccountInfoInteger(ACCOUNT_LOGIN);
   g_trade_symbol = ResolveGoldSymbol();

   g_pending_chart = FORCE_GOLD_CHART;
   SyncChartSymbol();

   EventKillTimer();

   if(!EventSetMillisecondTimer(SOCKET_TIMER_MS))
   {
      Log(StringFormat("EVENT TIMER FAILED | error=%d", GetLastError()));
      return INIT_FAILED;
   }

   Info(StringFormat("INIT | login=%I64d | server=%s | tradeSymbol=%s | currency=%s | riskFactor=%.0f | maxRisk=%.2f USD",
                     g_last_login,
                     AccountInfoString(ACCOUNT_SERVER),
                     g_trade_symbol,
                     AccountInfoString(ACCOUNT_CURRENCY),
                     RiskCurrencyFactor(),
                     MAX_RISK_MONEY));

   ConnectSignalSocket();

   return INIT_SUCCEEDED;
}

void OnDeinit(const int reason)
{
   EventKillTimer();

   // Đổi symbol/timeframe: EA không bị unload, giữ socket để khỏi mất kết nối với server.
   if(reason != REASON_CHARTCHANGE)
      CloseSignalSocket("EA deinit");

   Log(StringFormat("DEINIT | reason=%d", reason));
}

//================ CHART EVENT =================//

void OnChartEvent(const int id, const long &lparam, const double &dparam, const string &sparam)
{
   if(id != CHARTEVENT_CHART_CHANGE)
      return;

   if(IsUsableSymbol(Symbol()))
      return;

   g_pending_chart = true;
   SyncChartSymbol();
}

//================ TIMER =================//

void OnTimer()
{
   long login = (long)AccountInfoInteger(ACCOUNT_LOGIN);

   if(login != g_last_login)
   {
      g_last_login = login;
      trade.SetExpertMagicNumber(MAGIC);

      g_trade_symbol         = "";
      g_last_second          = 0;   // tick sau dò lại symbol vàng ngay
      ArrayResize(g_sym_base, 0);
      ArrayResize(g_sym_real, 0);
      g_last_connect_attempt = 0;
      g_pending_chart        = FORCE_GOLD_CHART;

      CloseSignalSocket("account changed");

      Info(StringFormat("ACCOUNT CHANGED | login=%I64d | company=%s | server=%s | currency=%s",
                        g_last_login,
                        AccountInfoString(ACCOUNT_COMPANY),
                        AccountInfoString(ACCOUNT_SERVER),
                        AccountInfoString(ACCOUNT_CURRENCY)));

      return;
   }

   // Việc định kỳ chỉ cần 1 lần/giây; socket vẫn đọc mỗi tick (SOCKET_TIMER_MS)
   datetime now         = TimeLocal();
   bool     everySecond = (now != g_last_second);

   if(everySecond)
   {
      g_last_second = now;

      if(!IsUsableSymbol(g_trade_symbol))
      {
         g_trade_symbol = ResolveGoldSymbol();

         if(g_trade_symbol != "")
            Log("TRADE SYMBOL RESOLVED | " + g_trade_symbol);
      }

      SyncChartSymbol();

      if(g_pending_chart &&
         IsUsableSymbol(g_trade_symbol) &&
         Symbol() == g_trade_symbol)
      {
         g_pending_chart = false;

         Log(StringFormat("CHART RECOVERY COMPLETED | chartSymbol=%s | tradeSymbol=%s",
                          Symbol(), g_trade_symbol));
      }
   }

   ReadSignalSocket();

   if(everySecond)
      CheckManagedExpiry();
}
