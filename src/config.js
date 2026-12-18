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
export const CAL_TZ = 'Asia/Ho_Chi_Minh';
export const CAL_DIGEST_HOUR = 7; // giờ gửi bản tin buổi sáng (theo CAL_TZ)
export const CAL_PRE_ALERT_MIN = 30; // báo trước bao nhiêu phút
export const CAL_TICK_MS = 10_000; // chu kỳ kiểm tra để báo trước
export const CAL_DIGEST_CHAT_ID = process.env.CAL_DIGEST_CHAT_ID || TELEGRAM_CHAT_ID;
export const CAL_ALERT_CHAT_ID = process.env.CAL_ALERT_CHAT_ID || TELEGRAM_CHAT_ID;
// Kết quả tin (actual): feed FF không có, lấy từ lịch kinh tế TradingView sau giờ ra tin
export const TV_CAL_URL = 'https://economic-calendar.tradingview.com/events';
export const CAL_RESULT_POLL_MS = 60_000; // hỏi TradingView tối đa 1 lần/khoảng này, chỉ khi có tin đang chờ kết quả
export const CAL_RESULT_PARTIAL_MIN = 10; // quá bấy nhiêu phút sau giờ tin mà còn thiếu số => gửi phần đã có
export const CAL_RESULT_GIVEUP_MIN = 30; // quá bấy nhiêu phút không có số => bỏ
// ===== Lệnh trade Telegram -> Exness Trader API (src/exness/), 1 tài khoản =====
export const TELEGRAM_OWNER_ID = Number(process.env.TELEGRAM_OWNER_ID) || null; // chỉ người này được gửi lệnh
export const TRADE_MAX_AGE_SEC = 60; // lệnh trade cũ hơn mức này (tin tồn lúc bot tắt) => không gửi lệnh
export const MAX_RISK_USD = 10000; // R của 1 entry vượt mức này => từ chối (0 = không giới hạn)
export const EXN_API_KEY = process.env.EXN_API_KEY || '';
export const EXN_PRIVATE_KEY = process.env.EXN_PRIVATE_KEY || ''; // 128 ký tự hex hoặc PEM PKCS#8 Ed25519
export const EXN_ACCOUNT_ID = process.env.EXN_ACCOUNT_ID || '';
export const EXN_DISCOVERY_BASE_URL = process.env.EXN_DISCOVERY_BASE_URL || ''; // host trong DNS widget của Key Management
export const EXN_API_BASE_URL = process.env.EXN_API_BASE_URL || ''; // access point đã biết => bỏ qua discovery
export const EXN_WS_SUBPROTOCOL = process.env.EXN_WS_SUBPROTOCOL ?? 'exness-ws-protocol'; // để trống nếu handshake bị từ chối
export const EXN_DEFAULT_DEVIATION = Number(process.env.EXN_DEFAULT_DEVIATION) || 0; // point, 0 = tự tính (2× spread, tối thiểu 20)
export const LOG = process.env.LOG === '1'; // 1 = in log thường (lệnh, EXNESS, CISD, AUTOBE, kết nối lại...); lỗi/cảnh báo/dòng khởi động luôn in
export const TP_R = 2; // TP trên nút copy = entry ± TP_R × khoảng cách SL
export const DEFAULT_RISK_USD = 25; // R ghi sẵn trên nút copy
export const LIMIT_EXPIRY_MINUTES = 240; // thời hạn LIMIT mặc định (phút, 0 = GTC), đổi bằng /exp
export const AUTO_BE_MINUTES = 0; // tự gửi BE sau N phút kể từ mỗi lệnh vào (0 = tắt), đổi bằng /autobe
export const AUTO_BE_MAX_MIN = 1440;
// ===== Hẹn tự vào lệnh khi có CISD (/cisd, src/autotrade.js) =====
export const ARM_DEFAULT_HOURS = 4; // hẹn không ghi thời hạn => tự hủy sau 4 giờ
export const ARM_MAX_HOURS = 8;
export const ARM_MAX_LAG_SEC = 120; // nến đóng quá lâu mới được báo (nghỉ phiên 17–18h NY, cuối tuần) => không tự vào lệnh
// ===== /liq: phiên New York (giờ America/New_York, tự theo DST) =====
export const NY_SESSION_START = 8; // 08:00 NY
export const NY_SESSION_END = 17; // 17:00 NY
// ===== Bridge: các cặp được phép bắn lệnh =====
// Lệnh có tiền tố cặp: "BTC BUY 95000 SL 94200 R25", "EU SL 1.0830". Không ghi => BRIDGE_DEFAULT_SYMBOL.
// key = tên chuẩn; tên thật trên tài khoản Exness tự dò (đúng tên, rồi tên bắt đầu bằng nó: XAUUSDm, XAUUSDc...).
// digits: làm tròn nút copy (giá gửi Exness làm tròn theo point_digits của cặp). beOffset: đơn vị giá.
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
