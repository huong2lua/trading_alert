#property strict
#property version "6.50"

// Nhận lệnh từ bot Telegram (repo fx, src/bridge/tcp.js) qua TCP.
// Mỗi dòng là một JSON phẳng:
//   {"id":"m3k9x-1","sym":"XAUUSD","type":"BUY","entry":4147.47,"sl":4140.15,"tp":4161.11,"risk":12.5,"exp":240,"beMin":30,"beOffset":0.1}
//   exp = thời hạn LIMIT (phút) do server gửi, 0 hoặc thiếu = GTC. Mặc định đổi bằng /exp trên Telegram.
//   beMin = tự BE lệnh này sau ngần ấy phút kể từ lúc KHỚP, 0 hoặc thiếu = không (bật/tắt bằng /autobe). beOffset = khoảng BE theo giá.
//   {"sym":"BTCUSD","type":"SL","price":94500}  {"type":"TP","price":4164.75}  {"sym":"EURUSD","type":"BE","offset":0.0001}
//   {"type":"CANCEL"}  {"type":"CLOSE","side":"ALL"|"BUY"|"SELL"}
//   {"type":"AUTOBE","min":0}   /autobe off: bỏ mọi hẹn tự BE đang chờ
//   sym = tên chuẩn (XAUUSD, BTCUSD, EURUSD...), EA tự dò tên thật của broker (BTCUSDm, EURUSD.c...).
//   Thiếu sym = vàng. offset = khoảng BE theo giá, thiếu = BE_OFFSET_PRICE.
// EA gửi lên: HELLO ("autobe":1 = bản này tự BE được), PING/PONG, và mỗi lần tự BE xong (age = số phút từ lúc khớp):
//   {"type":"BE_DONE","sym":"XAUUSDm","side":"BUY","open":4152.35,"sl":4152.45,"age":47}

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

// Chốt chặn lot khi vào MARKET: tối đa = hệ số này x lot tính theo entry gốc. 0 = không chặn.
// Giá càng trôi sát SL thì lot tính theo risk càng phình to, chỉ cần trượt giá nhẹ là lỗ vượt xa risk.
input double MARKET_LOT_CAP       = 2.0;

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

//================ CONSTANTS =================//

#define PING_INTERVAL_MS  20000    // nhịp gửi PING cho server
#define PONG_TIMEOUT_MS   30000    // PING không có hồi âm lâu hơn mức này => coi như kết nối đã chết
#define AUTH_RETRY_MS     60000    // sai token: nghỉ bấy nhiêu rồi mới thử lại
#define SEND_ATTEMPTS     3        // số lần gửi tối đa cho mỗi lệnh / mỗi loạt lệnh
#define RETRY_PAUSE_MS    200      // nghỉ giữa hai lần gửi
#define ASYNC_FIRST_MS    2000     // gửi cả loạt: chờ kết quả đầu tiên tối đa bấy nhiêu
#define ASYNC_IDLE_MS     500      // sau đó không có thêm kết quả nào trong khoảng này thì thôi chờ
#define TICK_WAIT_MS      3000     // chờ giá của cặp vừa thêm vào Market Watch
#define TICK_MAX_AGE_SEC  300      // giá cũ hơn mức này không được dùng để tính lot MARKET
#define EXPIRY_KEEP_SEC   604800   // hạn đã qua 7 ngày mà vẫn không thấy lệnh thì xóa bản ghi (hạn LIMIT, hẹn tự BE)
#define SYNC_WAIT_MS      60000    // vừa nối lại broker: danh sách position có thể chưa tải xong, chờ rồi mới kết luận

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
datetime g_last_second          = 0;   // OnTimer: việc định kỳ (dò symbol, chart, expiry) chạy 1 lần/giây
string   g_trade_symbol         = "";

// Cache symbol khác vàng: tên chuẩn (BTCUSD) -> tên thật của broker (BTCUSDm)
string   g_sym_base[];
string   g_sym_real[];

// Các mốc của kết nối server, tính bằng GetTickCount64 (ms) để không bị ảnh hưởng khi đồng hồ Windows chỉnh giờ.
ulong    g_next_connect_ms      = 0;       // từ lúc này mới được kết nối lại
ulong    g_last_ping_ms         = 0;
ulong    g_ping_waiting_ms      = 0;       // lúc gửi PING đầu tiên chưa có hồi âm, 0 = không chờ
bool     g_server_pongs         = false;   // server có trả PONG (đã thấy ít nhất một lần)
bool     g_link_ok              = false;   // đã AUTH_OK trên kết nối hiện tại
bool     g_connect_fail_logged  = false;   // mỗi đợt mất kết nối chỉ báo lỗi một lần

ulong    g_broker_ms            = 0;       // từ lúc nào terminal nối được broker (GetTickCount64), 0 = đang mất kết nối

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
// Cặp khác: thử đúng tên, rồi quét mọi symbol của broker bắt đầu bằng tên chuẩn và lấy tên NGẮN NHẤT
// (US30 -> US30m chứ không phải US30_x10m).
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

      for(int i = 0; i < total; i++)
      {
         string symbol = SymbolName(i, false);

         if(found != "" && StringLen(symbol) >= StringLen(found))
            continue;

         if(StringFind(Upper(symbol), base) == 0 && IsUsableSymbol(symbol))
            found = symbol;
      }

      if(!TrySelect(found))
         found = "";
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

   return NormalizeDouble(MathMin(lot, volumeMax), 8);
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

// Số tiền (tiền tệ tài khoản) mất khi 1 lot đi từ price tới SL. 0 = không tính được hoặc SL nằm sai phía.
// OrderCalcProfit đã tính sẵn contract size, tick value, tỷ giá của broker này.
double LossPerLot(const string symbol, const bool isBuy, const double price, const double stopLoss)
{
   double pnl = 0.0;

   ResetLastError();

   if(!OrderCalcProfit(isBuy ? ORDER_TYPE_BUY : ORDER_TYPE_SELL,
                       symbol, 1.0, price, stopLoss, pnl))
   {
      Info(StringFormat("ORDER CALC PROFIT FAILED | symbol=%s | error=%d", symbol, GetLastError()));
      return 0.0;
   }

   return (pnl < 0.0) ? -pnl : 0.0;
}

//================ TCP SOCKET =================//

void CloseSignalSocket(const string reason = "")
{
   if(g_socket != INVALID_HANDLE)
   {
      SocketClose(g_socket);
      g_socket = INVALID_HANDLE;
   }

   g_socket_buffer   = "";
   g_ping_waiting_ms = 0;

   // Mất kết nối đang dùng được thì luôn báo. Hỏng lúc còn đang thử nối chỉ ghi khi DEBUG_LOG.
   if(reason != "")
   {
      if(g_link_ok)
         Info("SOCKET CLOSED | " + reason);
      else
         Log("SOCKET CLOSED | " + reason);
   }

   g_link_ok = false;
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

// Chỉ báo lần đầu của mỗi đợt mất kết nối, các lần thử lại sau đó không ghi nữa.
void LogConnectFail(const string step)
{
   int errorCode = GetLastError();

   if(g_connect_fail_logged)
      return;

   g_connect_fail_logged = true;

   Info(StringFormat("SOCKET %s FAILED | %s:%d | error=%d | tự thử lại mỗi %d giây. Kiểm tra server có đang chạy không và địa chỉ đã thêm trong Tools > Options > Expert Advisors chưa",
                     step, SOCKET_HOST, SOCKET_PORT, errorCode, RECONNECT_SECONDS));
}

bool ConnectSignalSocket()
{
   if(g_socket != INVALID_HANDLE)
   {
      if(SocketIsConnected(g_socket))
         return true;

      CloseSignalSocket("mất kết nối tới server");
   }

   ulong nowMs = GetTickCount64();

   if(nowMs < g_next_connect_ms)
      return false;

   g_next_connect_ms = nowMs + (ulong)RECONNECT_SECONDS * 1000;

   ResetLastError();
   g_socket = SocketCreate(SOCKET_DEFAULT);

   if(g_socket == INVALID_HANDLE)
   {
      LogConnectFail("CREATE");
      return false;
   }

   SocketTimeouts(g_socket, 1000, 1000);
   ResetLastError();

   if(!SocketConnect(g_socket, SOCKET_HOST, (uint)SOCKET_PORT, 2000))
   {
      LogConnectFail("CONNECT");
      CloseSignalSocket();
      return false;
   }

   string hello = StringFormat(
      "{\"type\":\"HELLO\",\"token\":\"%s\",\"login\":%I64d,\"server\":\"%s\",\"id\":\"%s\",\"autobe\":1}",
      SOCKET_TOKEN,
      (long)AccountInfoInteger(ACCOUNT_LOGIN),
      AccountInfoString(ACCOUNT_SERVER),
      EA_ID);

   if(!SendSocketLine(hello))
      return false;

   g_last_ping_ms        = GetTickCount64();
   g_connect_fail_logged = false;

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

   string failure   = "";
   uint   available = SocketIsReadable(g_socket);

   while(available > 0)
   {
      uchar bytes[];
      int readCount = SocketRead(g_socket, bytes, available, 10);

      if(readCount <= 0)
      {
         failure = "read failed";
         break;
      }

      g_socket_buffer  += CharArrayToString(bytes, 0, readCount, CP_UTF8);
      g_ping_waiting_ms = 0;   // có dữ liệu về = server còn sống

      if(StringLen(g_socket_buffer) > 1024 * 1024)
      {
         failure = "receive buffer overflow";
         break;
      }

      available = SocketIsReadable(g_socket);
   }

   // Tách ra biến riêng: socket có hỏng giữa chừng thì những lệnh đã nhận đủ dòng vẫn được xử lý hết.
   string buffer = g_socket_buffer;
   g_socket_buffer = "";

   int newline = StringFind(buffer, "\n");

   while(newline >= 0)
   {
      string line = (newline > 0) ? Trim(StringSubstr(buffer, 0, newline)) : "";

      buffer  = StringSubstr(buffer, newline + 1);
      newline = StringFind(buffer, "\n");

      if(line == "")
         continue;

      if(line == "PONG")
      {
         g_server_pongs = true;
         continue;
      }

      if(line == "AUTH_OK")
      {
         g_link_ok = true;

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
         g_next_connect_ms = GetTickCount64() + AUTH_RETRY_MS;
         return;
      }

      ProcessSignalJson(line);
   }

   if(failure != "")
      CloseSignalSocket(failure);

   if(g_socket == INVALID_HANDLE)
      return;

   g_socket_buffer = buffer;   // phần dòng chưa nhận đủ, chờ gói sau

   ulong nowMs = GetTickCount64();

   // Server vẫn hay trả PONG mà giờ im: kết nối chết ngầm, SocketIsConnected vẫn báo còn nối.
   // Không nối lại thì EA ngồi im và lỡ hết lệnh.
   if(g_server_pongs && g_ping_waiting_ms > 0 && nowMs - g_ping_waiting_ms >= PONG_TIMEOUT_MS)
   {
      CloseSignalSocket("server không trả lời PING");
      return;
   }

   if(nowMs - g_last_ping_ms >= PING_INTERVAL_MS && SendSocketLine("PING"))
   {
      g_last_ping_ms = nowMs;

      if(g_ping_waiting_ms == 0)
         g_ping_waiting_ms = nowMs;
   }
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

//================ GỬI HÀNG LOẠT =================//
// Đóng, hủy, dời SL/TP đều là làm cùng một việc cho nhiều ticket, nên dùng chung chỗ gửi và thử lại.

enum ENUM_JOB
{
   JOB_CLOSE,
   JOB_CANCEL,
   JOB_MODIFY
};

struct TradeJob
{
   ulong  ticket;
   double sl;        // sl, tp: chỉ dùng cho JOB_MODIFY
   double tp;
   bool   pending;   // còn phải làm
};

void AddJob(TradeJob &jobs[], const ulong ticket, const double sl = 0.0, const double tp = 0.0)
{
   int n = ArraySize(jobs);

   ArrayResize(jobs, n + 1, 32);

   jobs[n].ticket  = ticket;
   jobs[n].sl      = sl;
   jobs[n].tp      = tp;
   jobs[n].pending = true;
}

bool IsHedgingAccount()
{
   return (ENUM_ACCOUNT_MARGIN_MODE)AccountInfoInteger(ACCOUNT_MARGIN_MODE)
          == ACCOUNT_MARGIN_MODE_RETAIL_HEDGING;
}

// Lỗi nhất thời, gửi lại có thể được. Các lỗi khác (thị trường đóng cửa, SL sai...) gửi lại cũng vô ích.
bool IsTemporaryError(const uint retcode)
{
   switch(retcode)
   {
      case TRADE_RETCODE_REQUOTE:
      case TRADE_RETCODE_REJECT:
      case TRADE_RETCODE_PLACED:
      case TRADE_RETCODE_DONE_PARTIAL:
      case TRADE_RETCODE_ERROR:
      case TRADE_RETCODE_TIMEOUT:
      case TRADE_RETCODE_INVALID_PRICE:
      case TRADE_RETCODE_PRICE_CHANGED:
      case TRADE_RETCODE_PRICE_OFF:
      case TRADE_RETCODE_TOO_MANY_REQUESTS:
      case TRADE_RETCODE_LOCKED:
      case TRADE_RETCODE_CONNECTION:
      case TRADE_RETCODE_CLOSE_ORDER_EXIST:
         return true;
   }

   return false;
}

// Việc này xong chưa, xét theo trạng thái thật trên tài khoản.
bool IsJobDone(const ENUM_JOB kind, const TradeJob &job)
{
   if(kind == JOB_CANCEL)
      return !OrderSelect(job.ticket);

   if(!PositionSelectByTicket(job.ticket))
      return true;   // không còn position: vừa đóng xong, hoặc vừa tự chạm SL/TP

   if(kind == JOB_CLOSE)
      return false;

   double halfPoint = SymbolInfoDouble(PositionGetString(POSITION_SYMBOL), SYMBOL_POINT) * 0.5;

   return MathAbs(PositionGetDouble(POSITION_SL) - job.sl) < halfPoint &&
          MathAbs(PositionGetDouble(POSITION_TP) - job.tp) < halfPoint;
}

// Gạch tên những việc đã xong, trả về số việc vừa gạch.
int SweepJobs(const ENUM_JOB kind, TradeJob &jobs[])
{
   int finished = 0;

   for(int i = ArraySize(jobs) - 1; i >= 0; i--)
   {
      if(!jobs[i].pending || !IsJobDone(kind, jobs[i]))
         continue;

      jobs[i].pending = false;
      finished++;
   }

   return finished;
}

bool SendJob(const ENUM_JOB kind, const TradeJob &job)
{
   if(kind == JOB_CLOSE)
      return trade.PositionClose(job.ticket);

   if(kind == JOB_CANCEL)
      return trade.OrderDelete(job.ticket);

   return trade.PositionModify(job.ticket, job.sl, job.tp);
}

// Làm hết các việc trong jobs, trả về số việc xong.
// Từ 2 việc trở lên thì lượt đầu gửi async: bắn cả loạt, không chờ broker trả lời từng cái,
// nên đóng 10 position mất gần bằng đóng 1 cái. Cái nào còn sót thì các lượt sau gửi lại lần lượt.
int RunJobs(const ENUM_JOB kind, const string name, TradeJob &jobs[])
{
   int total = ArraySize(jobs);
   int done  = 0;
   int left  = total;

   // Tài khoản netting: lỡ đóng trùng là thành mở ngược chiều => chỉ gửi đúng một lần, không async.
   bool repeatable = (kind != JOB_CLOSE || IsHedgingAccount());
   int  attempts   = repeatable ? SEND_ATTEMPTS : 1;

   for(int attempt = 1; attempt <= attempts && left > 0; attempt++)
   {
      bool async = (repeatable && attempt == 1 && total > 1);

      if(attempt > 1)
      {
         Sleep(RETRY_PAUSE_MS);

         int late = SweepJobs(kind, jobs);
         done += late;
         left -= late;
      }

      trade.SetAsyncMode(async);

      for(int i = 0; i < total; i++)
      {
         if(!jobs[i].pending)
            continue;

         ResetLastError();

         bool ok      = SendJob(kind, jobs[i]);
         uint retcode = trade.ResultRetcode();

         if(ok && async)
            continue;   // mới chỉ là đã gửi đi, kết quả thật xem ở bước chờ bên dưới

         if((ok && (retcode == TRADE_RETCODE_DONE || retcode == TRADE_RETCODE_NO_CHANGES)) ||
            IsJobDone(kind, jobs[i]))
         {
            jobs[i].pending = false;
            done++;
            left--;
            continue;
         }

         Info(StringFormat("%s FAIL | lần %d/%d | ticket=%I64u | ret=%u | %s | error=%d",
                           name, attempt, attempts, jobs[i].ticket, retcode,
                           trade.ResultRetcodeDescription(), GetLastError()));

         if(!IsTemporaryError(retcode))
         {
            jobs[i].pending = false;
            left--;
         }
      }

      trade.SetAsyncMode(false);

      if(!async)
         continue;

      ulong markMs = GetTickCount64();
      ulong waitMs = ASYNC_FIRST_MS;

      while(left > 0 && !IsStopped() && GetTickCount64() - markMs < waitMs)
      {
         Sleep(10);

         int finished = SweepJobs(kind, jobs);

         if(finished == 0)
            continue;

         done  += finished;
         left  -= finished;
         markMs = GetTickCount64();
         waitMs = ASYNC_IDLE_MS;
      }
   }

   // Broker trả lời trễ (TIMEOUT) thì việc vẫn có thể đã xong: xét lại lần cuối rồi mới kết luận.
   return done + SweepJobs(kind, jobs);
}

//================ SL / TP / BE ALL =================//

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

// Mức BE (entry ± offset) của position đang chọn, dùng chung cho BE gõ tay và tự BE.
// false = SL đã ở mức đó hoặc tốt hơn: không dời, BE không được kéo SL lùi lại.
bool BeTarget(const double offset, double &target)
{
   string symbol    = PositionGetString(POSITION_SYMBOL);
   bool   isBuy     = ((ENUM_POSITION_TYPE)PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY);
   double openPrice = PositionGetDouble(POSITION_PRICE_OPEN);
   double currentSL = PositionGetDouble(POSITION_SL);
   double halfPoint = SymbolInfoDouble(symbol, SYMBOL_POINT) * 0.5;

   target = NormalizePrice(symbol, isBuy ? openPrice + offset : openPrice - offset);

   return currentSL <= 0.0 || (isBuy ? currentSL < target - halfPoint : currentSL > target + halfPoint);
}

// type: "SL" | "TP" | "BE". Áp cho mọi position đang mở trên symbol;
// position nào mà mức này nằm sai phía thì bỏ qua.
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

   TradeJob jobs[];

   for(int i = PositionsTotal() - 1; i >= 0; i--)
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

      double target = NormalizeDouble(requestedPrice, digits);

      if(isBE)
      {
         if(!BeTarget(offset, target))
            continue;
      }
      else
      {
         double existing = isSL ? currentSL : currentTP;

         if(existing > 0.0 && MathAbs(existing - target) < halfPoint)
            continue;
      }

      if(!IsLevelValid(posSymbol, side, touchesSL, target, currentPrice, !isBE))
      {
         Log(StringFormat("%s SKIP | ticket=%I64u | %s %s | mức=%.*f | giá=%.*f",
                          type, ticket, posSymbol, side == POSITION_TYPE_BUY ? "BUY" : "SELL",
                          digits, target, digits, currentPrice));
         continue;
      }

      AddJob(jobs, ticket, touchesSL ? target : currentSL, touchesSL ? currentTP : target);
   }

   int modifiedCount = RunJobs(JOB_MODIFY, type, jobs);
   int failed        = ArraySize(jobs) - modifiedCount;

   int logDigits = allSymbols ? 5 : (int)SymbolInfoInteger(symbol, SYMBOL_DIGITS);

   Info(StringFormat("%s ALL | symbol=%s | price=%.*f | modified=%d | failed=%d",
                     type, allSymbols ? "ALL" : symbol, logDigits, requestedPrice, modifiedCount, failed));

   return modifiedCount;
}

//================ CANCEL =================//

// Chỉ hủy Buy Limit / Sell Limit trên symbol (rỗng = mọi cặp). Lệnh Stop, Stop Limit giữ nguyên.
int CancelPendingOrders(const string symbol)
{
   TradeJob jobs[];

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

      AddJob(jobs, ticket);
   }

   int cancelled = RunJobs(JOB_CANCEL, "CANCEL", jobs);
   int failed    = ArraySize(jobs) - cancelled;

   // Hết pending chưa chắc là đã hủy: lệnh có thể vừa khớp ngay trước đó và thành position (cùng số ticket).
   for(int i = ArraySize(jobs) - 1; i >= 0; i--)
   {
      ulong ticket = jobs[i].ticket;

      if(OrderSelect(ticket) || !PositionSelectByTicket(ticket))
         continue;

      cancelled--;
      Info(StringFormat("CANCEL | ticket=%I64u đã khớp trước khi kịp hủy, giờ là position", ticket));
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

   TradeJob jobs[];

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

      AddJob(jobs, ticket);
   }

   int closed = RunJobs(JOB_CLOSE, "CLOSE", jobs);
   int failed = ArraySize(jobs) - closed;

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
   // Chưa nối được broker: không hủy được lệnh, mà danh sách lệnh cũng có thể đang trống.
   if(!(bool)TerminalInfoInteger(TERMINAL_CONNECTED))
      return;

   string   prefix = ExpiryVarPrefix();
   datetime now    = TimeTradeServer();

   for(int i = GlobalVariablesTotal() - 1; i >= 0; i--)
   {
      string name = GlobalVariableName(i);

      if(StringFind(name, prefix) != 0)
         continue;

      ulong    ticket   = (ulong)StringToInteger(StringSubstr(name, StringLen(prefix)));
      datetime deadline = (datetime)GlobalVariableGet(name);

      if(ticket == 0 || !OrderSelect(ticket))
      {
         // Không thấy lệnh chưa chắc là lệnh đã hết: MT5 vừa mở lại thì danh sách lệnh chưa tải xong.
         // Xóa hạn lúc đó là lệnh chờ nằm lại mãi. Chỉ xóa khi lịch sử xác nhận lệnh đã khớp / đã hủy.
         if(ticket == 0 || HistoryOrderSelect(ticket) || now > deadline + EXPIRY_KEEP_SEC)
            GlobalVariableDel(name);

         continue;
      }

      if(now < deadline)
         continue;

      ResetLastError();

      if(trade.OrderDelete(ticket))
      {
         GlobalVariableDel(name);
         Info(StringFormat("EXPIRED (EA) | ticket=%I64u | hạn %s", ticket, TimeToString(deadline, TIME_DATE | TIME_SECONDS)));
         continue;
      }

      // Hủy không được (hay gặp nhất: thị trường đóng cửa) thì dời hạn một chút, không gửi dồn dập mỗi giây.
      uint retcode = trade.ResultRetcode();
      int  waitSec = (retcode == TRADE_RETCODE_MARKET_CLOSED) ? 60 : 5;

      Info(StringFormat("EXPIRE FAIL | ticket=%I64u | ret=%u | %s | error=%d | thử lại sau %d giây",
                        ticket, retcode, trade.ResultRetcodeDescription(), GetLastError(), waitSec));

      GlobalVariableSet(name, (double)(now + waitSec));
   }
}

//================ TỰ BE SAU KHI KHỚP =================//
// /autobe bật thì lệnh BUY/SELL mang theo beMin, beOffset. Đặt lệnh xong EA ghi 1 GlobalVariable (còn qua restart):
//   tên = fxbe_<login>_<ticket>_<beMin>_<beOffset>, giá trị = chưa xét lại trước lúc này.
// Đủ beMin phút kể từ lúc khớp thì dời SL về BE, chỉ đúng position của lệnh đó. Đang lỗ thì chờ tới khi có lời.
// Dời xong là xóa hẹn, không đụng lệnh đó nữa. EA tự làm hết nên mất kết nối server vẫn chạy.

string AutoBePrefix()
{
   return StringFormat("fxbe_%I64d_", AccountInfoInteger(ACCOUNT_LOGIN));
}

void AddAutoBe(const ulong ticket, const int minutes, const double offset)
{
   if(minutes <= 0)
      return;

   string name = AutoBePrefix() + StringFormat("%I64u_%d_%s", ticket, minutes, DoubleToString(offset, 8));

   ResetLastError();

   if(ticket == 0 || GlobalVariableSet(name, (double)TimeCurrent()) == 0)
   {
      Info(StringFormat("AUTO BE | ticket=%I64u | không ghi được hẹn, lệnh này sẽ KHÔNG tự BE | error=%d", ticket, GetLastError()));
      return;
   }

   GlobalVariablesFlush();   // ghi xuống đĩa ngay, VPS có sập cũng không mất hẹn
}

// /autobe off: bỏ mọi hẹn đang chờ của tài khoản này.
void CancelAutoBe()
{
   int removed = GlobalVariablesDeleteAll(AutoBePrefix());

   if(removed > 0)
      Info(StringFormat("AUTO BE | tắt, bỏ %d hẹn đang chờ", removed));
}

// Chọn position theo identifier: = ticket của lệnh đã mở nó, không đổi kể cả khi broker mở lại position để tính swap.
// Netting: lệnh vào sau cộng vào position có sẵn, ORDER_POSITION_ID của lệnh là identifier của position đó.
bool SelectPositionById(const long id)
{
   if(id <= 0)
      return false;

   for(int i = PositionsTotal() - 1; i >= 0; i--)
      if(PositionGetTicket(i) > 0 && PositionGetInteger(POSITION_IDENTIFIER) == id)
         return true;

   return false;
}

// Dời SL của position đang chọn về target. Trả false nếu chưa dời được.
bool MoveToBe(const double target, const datetime filledAt, const int ageMin)
{
   ulong  ticket    = (ulong)PositionGetInteger(POSITION_TICKET);
   string symbol    = PositionGetString(POSITION_SYMBOL);
   string side      = ((ENUM_POSITION_TYPE)PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY) ? "BUY" : "SELL";
   double openPrice = PositionGetDouble(POSITION_PRICE_OPEN);
   double oldSL     = PositionGetDouble(POSITION_SL);
   int    digits    = (int)SymbolInfoInteger(symbol, SYMBOL_DIGITS);

   TradeJob jobs[];
   AddJob(jobs, ticket, target, PositionGetDouble(POSITION_TP));

   if(RunJobs(JOB_MODIFY, "AUTO BE", jobs) == 0)
      return false;

   // RunJobs cũng tính là xong khi position vừa đóng đúng lúc gửi: khi đó SL không dời, không báo gì.
   if(!PositionSelectByTicket(ticket))
      return true;

   Info(StringFormat("AUTO BE OK | ticket=%I64u | %s %s | entry=%.*f | sl %.*f -> %.*f | khớp lúc %s, %d phút trước",
                     ticket, side, symbol, digits, openPrice, digits, oldSL, digits, target,
                     TimeToString(filledAt, TIME_DATE | TIME_SECONDS), ageMin));

   // Báo cho chủ bot. Đang mất kết nối thì bỏ tin, SL vẫn đã dời.
   if(g_link_ok)
      SendSocketLine(StringFormat("{\"type\":\"BE_DONE\",\"sym\":\"%s\",\"side\":\"%s\",\"open\":%.*f,\"sl\":%.*f,\"age\":%d}",
                                  symbol, side, digits, openPrice, digits, target, ageMin));

   return true;
}

void CheckAutoBe()
{
   // Chưa nối được broker: không dời được SL, mà danh sách position cũng có thể đang trống.
   if(!(bool)TerminalInfoInteger(TERMINAL_CONNECTED))
   {
      g_broker_ms = 0;
      return;
   }

   if(g_broker_ms == 0)
      g_broker_ms = GetTickCount64();

   string   prefix = AutoBePrefix();
   datetime now    = TimeCurrent();   // giờ của tick cuối: thị trường đóng cửa thì đứng yên, khỏi gửi vô ích

   for(int i = GlobalVariablesTotal() - 1; i >= 0; i--)
   {
      string name = GlobalVariableName(i);
      string part[];

      if(StringFind(name, prefix) != 0 || StringSplit(name, '_', part) != 5)
         continue;

      ulong    ticket    = (ulong)StringToInteger(part[2]);
      int      waitMin   = (int)StringToInteger(part[3]);
      double   offset    = StringToDouble(part[4]);
      datetime notBefore = (datetime)GlobalVariableGet(name);

      // Chưa tới lúc thử lại sau lần dời hỏng, hoặc LIMIT còn chờ khớp.
      if(now < notBefore || OrderSelect(ticket))
         continue;

      if(!HistoryOrderSelect(ticket))
      {
         // Lịch sử chưa tải xong thì chờ. Quá lâu vẫn không có lệnh này thì bỏ.
         if(now > notBefore + EXPIRY_KEEP_SEC)
            GlobalVariableDel(name);

         continue;
      }

      datetime filledAt = (datetime)HistoryOrderGetInteger(ticket, ORDER_TIME_DONE);
      long     ageSec   = (long)(now - filledAt);

      if(ageSec < (long)waitMin * 60)
         continue;

      if(!SelectPositionById(HistoryOrderGetInteger(ticket, ORDER_POSITION_ID)))
      {
         // Lệnh đã hủy / hết hạn, hoặc position đã đóng.
         if(GetTickCount64() - g_broker_ms >= SYNC_WAIT_MS)
            GlobalVariableDel(name);

         continue;
      }

      double target = 0.0;

      if(!BeTarget(offset, target))
      {
         GlobalVariableDel(name);   // SL đã ở BE hoặc tốt hơn
         continue;
      }

      double currentPrice = PositionGetDouble(POSITION_PRICE_CURRENT);

      // Đang lỗ, hoặc giá còn sát mức BE quá: chờ, giây sau xem lại.
      if(currentPrice <= 0.0 ||
         !IsLevelValid(PositionGetString(POSITION_SYMBOL), (ENUM_POSITION_TYPE)PositionGetInteger(POSITION_TYPE),
                       true, target, currentPrice, false))
         continue;

      if(MoveToBe(target, filledAt, (int)(ageSec / 60)))
      {
         GlobalVariableDel(name);
         continue;
      }

      // Giá vừa lùi lại hoặc lỗi nhất thời thì thử lại sớm; lỗi khác (thị trường đóng cửa, tắt Algo Trading...) thì thưa hơn.
      uint retcode = trade.ResultRetcode();
      bool soon    = (IsTemporaryError(retcode) || retcode == TRADE_RETCODE_INVALID_STOPS);

      GlobalVariableSet(name, (double)(now + (soon ? 5 : 60)));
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

   uint   rejRet  = trade.ResultRetcode();
   string rejDesc = trade.ResultRetcodeDescription();

   // Broker không nhận expiry (hạn quá ngắn / không hỗ trợ) => đặt GTC rồi EA tự hủy khi tới hạn.
   // Chỉ đặt lại khi broker trả lời dứt khoát là từ chối. Gặp TIMEOUT thì lệnh có thể đã nằm trên server rồi,
   // đặt lại là thành 2 lệnh, gấp đôi risk.
   if(!ok && timeType == ORDER_TIME_SPECIFIED &&
      (rejRet == TRADE_RETCODE_INVALID_EXPIRATION || rejRet == TRADE_RETCODE_INVALID || rejRet == TRADE_RETCODE_REJECT))
   {
      ResetLastError();

      ok = trade.OrderOpen(symbol, orderType, lot, 0.0, entry, stopLoss, takeProfit, ORDER_TIME_GTC, 0, COMMENT_TXT);

      if(ok && trade.ResultOrder() > 0)
      {
         ulong ticket = trade.ResultOrder();
         GlobalVariableSet(ExpiryVarName(ticket), (double)expiry);
         GlobalVariablesFlush();   // ghi xuống đĩa ngay, VPS có sập cũng không mất hạn
         managedExpiry = true;

         Info(StringFormat("LIMIT expiry bị từ chối (ret=%u | %s) -> GTC, EA tự hủy ticket=%I64u lúc %s",
                           rejRet, rejDesc, ticket, TimeToString(expiry, TIME_DATE | TIME_SECONDS)));
      }
   }

   return ok;
}

// Giá hiện tại của symbol. Cặp vừa thêm vào Market Watch có thể chưa có giá, hoặc còn giữ giá cũ từ lần trước,
// nên chờ tối đa TICK_WAIT_MS. ageSec = giá này cũ hơn báo giá mới nhất của terminal bao nhiêu giây.
bool GetTick(const string symbol, MqlTick &tick, long &ageSec)
{
   bool  ok      = false;
   ulong startMs = GetTickCount64();

   do
   {
      ok     = SymbolInfoTick(symbol, tick) && tick.ask > 0.0 && tick.bid > 0.0;
      ageSec = ok ? (long)(TimeCurrent() - tick.time) : 0;

      if(ok && ageSec <= TICK_MAX_AGE_SEC)
         return true;

      Sleep(50);
   }
   while(!IsStopped() && GetTickCount64() - startMs < TICK_WAIT_MS);

   return ok;
}

// Giá vừa chạy đúng lúc gửi. Broker chắc chắn chưa đặt lệnh, nên lấy giá mới rồi gửi lại được.
bool IsPriceMoved(const uint retcode)
{
   return retcode == TRADE_RETCODE_REQUOTE   || retcode == TRADE_RETCODE_PRICE_CHANGED ||
          retcode == TRADE_RETCODE_PRICE_OFF || retcode == TRADE_RETCODE_INVALID_PRICE;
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
   int    beMin  = (int)MathMax(0.0, GetDouble(json, "beMin"));   // 0 = không tự BE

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

   if(isBuy ? (sl >= entry) : (sl <= entry))
   {
      Info(StringFormat("REJECTED | id=%s | %s | SL %.*f nằm sai phía entry %.*f", id, side, digits, sl, digits, entry));
      return;
   }

   string currency    = AccountInfoString(ACCOUNT_CURRENCY);
   double riskAccount = risk * RiskCurrencyFactor();
   double minDistance = SymbolInfoInteger(symbol, SYMBOL_TRADE_STOPS_LEVEL) * SymbolInfoDouble(symbol, SYMBOL_POINT);

   // Giá chạy đúng lúc gửi thì làm lại từ đầu với giá mới: xét lại MARKET / LIMIT, tính lại lot.
   for(int attempt = 1; attempt <= SEND_ATTEMPTS; attempt++)
   {
      if(attempt > 1)
         Sleep(RETRY_PAUSE_MS);

      MqlTick tick;
      long    ageSec = 0;

      if(!GetTick(symbol, tick, ageSec))
      {
         Info(StringFormat("REJECTED | id=%s | không lấy được giá hiện tại", id));
         return;
      }

      // LIMIT chỉ hợp lệ khi entry nằm dưới Ask (BUY) / trên Bid (SELL) ít nhất stops level
      bool   useMarket = isBuy ? (entry >= tick.ask || entry > tick.ask - minDistance)
                               : (entry <= tick.bid || entry < tick.bid + minDistance);
      double price     = useMarket ? (isBuy ? tick.ask : tick.bid) : entry;

      if(useMarket && ageSec > TICK_MAX_AGE_SEC)
      {
         Info(StringFormat("REJECTED | id=%s | giá của %s đã cũ %I64d giây, không dùng để tính lot MARKET được", id, symbol, ageSec));
         return;
      }

      if(isBuy ? (sl >= price) : (sl <= price))
      {
         Info(StringFormat("REJECTED | id=%s | %s | giá %.*f đã chạm/vượt SL %.*f", id, side, digits, price, digits, sl));
         return;
      }

      double lossPerLot = LossPerLot(symbol, isBuy, price, sl);

      if(lossPerLot <= 0.0)
      {
         Info(StringFormat("REJECTED | id=%s | không tính được số tiền lỗ mỗi lot", id));
         return;
      }

      double volume = riskAccount / lossPerLot;
      bool   capped = false;

      // Giá còn cách SL 1/10 quãng đường gốc thì lot theo risk gấp 10 lần: chặn lại theo lot của entry gốc.
      if(useMarket && MARKET_LOT_CAP > 0.0)
      {
         double lossAtEntry = LossPerLot(symbol, isBuy, entry, sl);
         double maxVolume   = (lossAtEntry > 0.0) ? MARKET_LOT_CAP * riskAccount / lossAtEntry : volume;

         // Không chặn xuống dưới lot tối thiểu, kẻo lệnh đủ risk lại bị bỏ.
         maxVolume = MathMax(maxVolume, SymbolInfoDouble(symbol, SYMBOL_VOLUME_MIN));

         if(volume > maxVolume)
         {
            volume = maxVolume;
            capped = true;
         }
      }

      double lot = FloorVolume(symbol, volume);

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

      if(ok && (retcode == TRADE_RETCODE_DONE || retcode == TRADE_RETCODE_PLACED || retcode == TRADE_RETCODE_DONE_PARTIAL))
      {
         // MARKET: ghi theo giá khớp thật nếu broker có trả về
         if(useMarket && trade.ResultPrice() > 0.0)
         {
            price      = trade.ResultPrice();
            lossPerLot = LossPerLot(symbol, isBuy, price, sl);
         }

         Info(StringFormat("TRADE OK | id=%s | %s %s | ticket=%I64u | %s | lot=%.3f%s | entry=%.*f | sl=%.*f | tp=%.*f | risk=%.2f/%.2f %s | exp=%s | be=%s",
                           id, side, useMarket ? "MARKET" : "LIMIT", trade.ResultOrder(), symbol,
                           lot, capped ? " (bị chặn bởi MARKET_LOT_CAP)" : "",
                           digits, price, digits, sl, digits, tp,
                           lot * lossPerLot, riskAccount, currency,
                           useMarket ? "-" : (expMin > 0 ? IntegerToString(expMin) + "m" + (managedExpiry ? " (EA tự hủy)" : "") : "GTC"),
                           beMin > 0 ? IntegerToString(beMin) + "m" : "-"));

         AddAutoBe(trade.ResultOrder(), beMin, GetDouble(json, "beOffset"));
         return;
      }

      bool uncertain = (retcode == TRADE_RETCODE_TIMEOUT || retcode == TRADE_RETCODE_CONNECTION);

      Info(StringFormat("TRADE FAIL | id=%s | %s %s | lần %d/%d | lot=%.3f | ret=%u | %s | error=%d%s",
                        id, side, useMarket ? "MARKET" : "LIMIT", attempt, SEND_ATTEMPTS, lot, retcode,
                        trade.ResultRetcodeDescription(), GetLastError(),
                        uncertain ? " | CHƯA CHẮC là hỏng, lệnh có thể đã vào: xem tab Trade trước khi gửi lại" : ""));

      if(!IsPriceMoved(retcode))
         return;
   }
}

//================ SIGNAL DISPATCH =================//

void ProcessSignalJson(string json)
{
   json = Trim(json);

   if(StringLen(json) < 2 || StringFind(json, "{") < 0)
      return;

   string type = Upper(GetString(json, "type"));
   string base = GetString(json, "sym");

   if(type == "AUTOBE")
   {
      // Chỉ có "tắt" là phải làm ngay. Số phút BE đi kèm từng lệnh BUY/SELL (beMin).
      if(GetDouble(json, "min") <= 0.0)
         CancelAutoBe();

      return;
   }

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

   if(MAX_RISK_MONEY < 0.0 || RISK_CURRENCY_FACTOR < 0.0 || MARKET_LOT_CAP < 0.0)
   {
      Print("MAX_RISK_MONEY, RISK_CURRENCY_FACTOR và MARKET_LOT_CAP phải >= 0");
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

   // Vừa đổi input (vd. sửa lại token) thì nối ngay, không chờ hết thời gian nghỉ của lần lỗi trước.
   g_next_connect_ms     = 0;
   g_connect_fail_logged = false;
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
      g_next_connect_ms      = 0;
      g_broker_ms            = 0;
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

      // Trước ReadSignalSocket: server tắt thì mỗi lần thử nối lại có thể mất tới 2 giây.
      CheckManagedExpiry();
      CheckAutoBe();
   }

   ReadSignalSocket();
}