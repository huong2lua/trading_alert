import 'dotenv/config';

export const TIMEFRAME = process.env.TIMEFRAME || '15'; // khung nến /cisd, số phút
export const ATR_LEN = 14;
export const MIN_SERIES_LEN = 2; // CISD: số nến tối thiểu của 1 chuỗi. Đặt 2 để bỏ các chuỗi chỉ có 1 nến, 1 = như cũ
export const HISTORY = 500; // số nến đã đóng giữ để tính ATR/CISD
export const RECONNECT_DELAY_MS = 5000;
export const RECONNECT_MAX_MS = 60_000; // lỗi liên tục => giãn dần thời gian thử lại tới mức này
// Giờ giao dịch vàng (giờ America/New_York, tự theo DST): mở CN 18:00 → T6 17:00, nghỉ hằng ngày 17:00–18:00.
// Lúc đóng cửa không lấy nến, và /cisd không tự vào lệnh
export const MARKET_CLOSE_HOUR_NY = 17;
export const MARKET_OPEN_HOUR_NY = 18;
export const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;

// ===== Nguồn nến /cisd: Exness Trader API (src/exness/) =====
export const EXNESS_GATEWAY_URL = process.env.EXNESS_GATEWAY_URL;
export const EXNESS_API_KEY = process.env.EXNESS_API_KEY;
export const EXNESS_PRIVATE_KEY = process.env.EXNESS_PRIVATE_KEY;
export const EXNESS_ACCOUNT_ID = process.env.EXNESS_ACCOUNT_ID;
export const EXNESS_INSTRUMENT = process.env.EXNESS_INSTRUMENT || 'XAUUSD';
// Thiếu 1 trong 4 biến => không lấy nến (bridge vẫn chạy, hẹn /cisd không bao giờ bắn)
export const EXNESS_READY = Boolean(EXNESS_GATEWAY_URL && EXNESS_API_KEY && EXNESS_PRIVATE_KEY && EXNESS_ACCOUNT_ID);
// TIMEFRAME (phút) -> timeframe của API
const EXNESS_TIMEFRAMES = { 1: 'M1', 3: 'M3', 5: 'M5', 10: 'M10', 15: 'M15', 30: 'M30', 60: 'H1' };
export const EXNESS_TIMEFRAME = EXNESS_TIMEFRAMES[TIMEFRAME];
if (!EXNESS_TIMEFRAME) {
  throw new Error(`TIMEFRAME="${TIMEFRAME}" không hỗ trợ (dùng: ${Object.keys(EXNESS_TIMEFRAMES).join(', ')})`);
}
export const TF_MS = Number(TIMEFRAME) * 60_000;
// Độ rộng mỗi lần lấy nến: 7 ngày M15 đã chạy thật; API cho tối đa 1000 nến/request => khung nhỏ thì hẹp lại
export const HISTORY_CHUNK_MS = Math.min(7 * 24 * 3600_000, 900 * TF_MS);
export const MAX_HISTORY_CHUNKS = 4; // lấy lùi tối đa bấy nhiêu khúc để đủ HISTORY nến (chặn vòng lặp khi nghỉ lễ dài)
export const CANDLE_DELAY_MS = 3000; // đợi sau mốc đóng nến cho server chốt dữ liệu
export const CANDLE_RETRIES = 5; // chưa có nến vừa đóng thì thử lại tối đa bấy nhiêu lần
export const CANDLE_RETRY_MS = 2000;
export const MAX_FETCH_ERRORS = 3; // lỗi liên tiếp bấy nhiêu lần => kết thúc phiên, nạp lại lịch sử

// ===== Bridge Telegram -> MT5 (EA kết nối TCP tới process này) =====
export const SOCKET_TOKEN = process.env.SOCKET_TOKEN; // thiếu => không bật bridge
export const TELEGRAM_OWNER_ID = Number(process.env.TELEGRAM_OWNER_ID) || null; // chỉ người này được gửi lệnh
export const TRADE_MAX_AGE_SEC = 60; // lệnh trade cũ hơn mức này (tin tồn lúc bot tắt) => không gửi EA
export const BRIDGE_HOST = '0.0.0.0';
export const BRIDGE_PORT = 3002;
export const BRIDGE_LOG = process.env.BRIDGE_LOG === '1'; // 1 = in log lệnh/kết nối EA (bật ở local, server bỏ)
export const TP_R = 2; // TP lệnh /cisd = entry ± TP_R × khoảng cách SL (mặc định, đổi bằng /tpr)
export const DEFAULT_RISK_USD = 25; // R mặc định của hẹn /cisd
export const LIMIT_EXPIRY_MINUTES = 240; // thời hạn LIMIT mặc định (phút, 0 = GTC), đổi bằng /exp
// ===== Hẹn tự vào lệnh khi có CISD (/cisd, src/autotrade.js) =====
export const ARM_DEFAULT_HOURS = 4; // hẹn không ghi thời hạn => tự hủy sau 4 giờ
export const ARM_MAX_HOURS = 8;
export const ARM_MAX_LAG_SEC = 120; // nến đóng quá lâu mới được xử lý (lỗi API, thử lại lâu) => không tự vào lệnh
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
