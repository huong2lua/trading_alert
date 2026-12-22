import 'dotenv/config';

export const SYMBOL = 'OANDA:XAUUSD';
export const TIMEFRAME = process.env.TIMEFRAME || '15';
export const ATR_LEN = 14;
export const MACD_FAST = 12;
export const MACD_SLOW = 26;
// RSI quạt mở (indicators/rsi.js), giống chỉ báo RSI Pro: RSI của close, EMA của RSI, WMA của đường EMA đó
export const RSI_LEN = 14;
export const RSI_EMA_LEN = 9;
export const RSI_WMA_LEN = 45;
export const MIN_SERIES_LEN = 2; // CISD: số nến tối thiểu của 1 chuỗi. Đặt 2 để bỏ các chuỗi chỉ có 1 nến, 1 = như cũ
export const HISTORY = 500;
export const RECONNECT_DELAY_MS = 5000;
export const RECONNECT_MAX_MS = 60_000; // lỗi liên tục => giãn dần thời gian thử lại tới mức này
export const STALE_TIMEOUT_MS = 20 * 60_000; // quá lâu không có update => coi như kết nối treo, kết nối lại
export const WATCHDOG_TICK_MS = 60_000;
// Giờ giao dịch vàng (giờ America/New_York, tự theo DST): mở CN 18:00 → T6 17:00, nghỉ hằng ngày 17:00–18:00.
// Lúc đóng cửa watchdog không tính im lặng => không kết nối lại vô ích.
export const MARKET_CLOSE_HOUR_NY = 17;
export const MARKET_OPEN_HOUR_NY = 18;
export const SEND_ONLY_ON_CHANGE = false; // true => bỏ hẳn tin khi không đổi trạng thái và không có CISD
// Thế nào là "đổi trạng thái": 'color' = đổi 1 trong 4 màu MACD, 'signal' = đổi BUY <-> SELL
export const CHANGE_MODE = 'color';
export const SILENT_WHEN_UNCHANGED = true; // tin không đổi trạng thái gửi không chuông
export const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
export const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;
export const FORWARD_CHAT_ID = process.env.FORWARD_CHAT_ID || null; // kênh B nhận bản forward tin đổi màu MACD hoặc có CISD, trống => tắt
// Dự đoán giá đi thêm từ mỗi entry, dòng "Dự đoán …" của tin có ⭐️ (src/forecast.js)
export const FORECAST_HOURS = 4; // tính trong bấy nhiêu giờ sau khi lệnh khớp, dừng sớm khi chạm SL
export const FORECAST_SHARES = [0.5, 0.25]; // 2 số của mỗi entry: mức mà 1/2 và 1/4 số kèo đi được ít nhất
export const FORECAST_SPREAD = 0.2; // spread vàng ước tính, đơn vị giá

// Cụm server WebSocket: 'data' cho tài khoản miễn phí, 'prodata' cho tài khoản trả phí (Essential trở lên).
// Sai cụm thì TradingView trả lỗi "pro on free cluster"
const TV_SERVERS = ['data', 'prodata'];
const tvServer = process.env.TV_SERVER || 'data';
if (!TV_SERVERS.includes(tvServer)) console.warn(`TV_SERVER="${tvServer}" không hợp lệ (data | prodata), dùng data`);
export const credentials = process.env.TV_SESSION && process.env.TV_SIGNATURE
  ? { session: process.env.TV_SESSION, signature: process.env.TV_SIGNATURE, server: TV_SERVERS.includes(tvServer) ? tvServer : 'data' }
  : undefined;

// ===== Economic calendar (ForexFactory) =====
export const FF_URL = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
export const CAL_DIGEST_HOUR = 7; // giờ gửi bản tin buổi sáng (giờ VN)
export const CAL_PRE_ALERT_MIN = 30; // báo trước bao nhiêu phút
export const CAL_TICK_MS = 10_000; // chu kỳ kiểm tra để báo trước
export const CAL_DIGEST_CHAT_ID = process.env.CAL_DIGEST_CHAT_ID || TELEGRAM_CHAT_ID;
export const CAL_ALERT_CHAT_ID = process.env.CAL_ALERT_CHAT_ID || TELEGRAM_CHAT_ID;
// Kết quả tin (actual): feed FF không có, lấy từ lịch kinh tế TradingView sau giờ ra tin
export const TV_CAL_URL = 'https://economic-calendar.tradingview.com/events';
export const CAL_RESULT_POLL_MS = 60_000; // hỏi TradingView tối đa 1 lần/khoảng này, chỉ khi có tin đang chờ kết quả
export const CAL_RESULT_PARTIAL_MIN = 10; // quá bấy nhiêu phút sau giờ tin mà còn thiếu số => gửi phần đã có
export const CAL_RESULT_GIVEUP_MIN = 30; // quá bấy nhiêu phút không có số => bỏ
// ===== Bridge Telegram -> MT5 (EA kết nối TCP tới process này) =====
export const SOCKET_TOKEN = process.env.SOCKET_TOKEN; // thiếu => không bật bridge
export const TELEGRAM_OWNER_ID = Number(process.env.TELEGRAM_OWNER_ID) || null; // chỉ người này được gửi lệnh
export const TRADE_MAX_AGE_SEC = 60; // lệnh trade cũ hơn mức này (tin tồn lúc bot tắt) => không gửi EA
export const BRIDGE_HOST = '0.0.0.0';
export const BRIDGE_PORT = 3002;
export const LOG = process.env.LOG === '1'; // 1 = in log thường (lệnh, EA, CISD, AUTOBE, kết nối lại...); lỗi/cảnh báo/dòng khởi động luôn in
export const TP_R = 2; // TP trên nút copy = entry ± TP_R × khoảng cách SL
export const DEFAULT_RISK_USD = 25; // R ghi sẵn trên nút copy
// Cảnh báo SL ngắn khi đặt lệnh Close/Good (src/slwarn.js): SL < hệ số × biên độ nến M15 thường có ở giờ đó
export const SL_WARN = { C: 0.7, G: 0.45 };
export const LIMIT_EXPIRY_MINUTES = 240; // thời hạn LIMIT mặc định (phút, 0 = GTC), đổi bằng /exp
export const AUTO_BE_MINUTES = 0; // EA tự BE mỗi lệnh N phút sau khi khớp (0 = tắt), đổi bằng /autobe
export const AUTO_BE_MAX_MIN = 1440;
// ===== Hẹn tự vào lệnh khi có CISD (/cisd, src/autotrade.js) =====
export const ARM_DEFAULT_HOURS = 4; // hẹn không ghi thời hạn => tự hủy sau 4 giờ
export const ARM_MAX_HOURS = 8;
export const ARM_MAX_LAG_SEC = 120; // nến đóng quá lâu mới được báo (nghỉ phiên 17–18h NY, cuối tuần) => không tự vào lệnh
export const ARM_S_MIN_SL_ATR = 0.5; // kiểu S: khoảng SL ngắn hơn bấy nhiêu ATR => lấy SL của Deep
// ===== /liq: phiên New York (giờ America/New_York, tự theo DST) =====
export const NY_SESSION_START = 8; // 08:00 NY
export const NY_SESSION_END = 17; // 17:00 NY
// ===== Bridge: các cặp được phép bắn lệnh =====
// Lệnh có tiền tố cặp: "BTC BUY 95000 SL 94200 R25", "EU SL 1.0830". Không ghi => BRIDGE_DEFAULT_SYMBOL.
// key = tên gửi EA (EA tự dò hậu tố broker: BTCUSDm, EURUSD.c, ...). digits: làm tròn nút copy. beOffset: đơn vị giá.
export const BRIDGE_SYMBOLS = {
  XAUUSD: { aliases: ['XAU', 'GOLD'], digits: 2, beOffset: 0.1 },
  XAGUSD: { aliases: ['XAG', 'SILVER'], digits: 3, beOffset: 0.01 }, // bạc: giá 3 số lẻ, BE 10 point
  BTCUSD: { aliases: ['BTC'], digits: 2, beOffset: 10 },
  EURUSD: { aliases: ['EU'], digits: 5, beOffset: 0.0001 },
  GBPUSD: { aliases: ['GU'], digits: 5, beOffset: 0.0001 },
  USDJPY: { aliases: ['UJ'], digits: 3, beOffset: 0.01 },
  AUDUSD: { aliases: ['AU'], digits: 5, beOffset: 0.0001 },
  USDCAD: { aliases: ['UCAD'], digits: 5, beOffset: 0.0001 },
  USDCHF: { aliases: ['UCHF'], digits: 5, beOffset: 0.0001 },
  NZDUSD: { aliases: ['NU'], digits: 5, beOffset: 0.0001 },
};
export const BRIDGE_DEFAULT_SYMBOL = 'XAUUSD';
