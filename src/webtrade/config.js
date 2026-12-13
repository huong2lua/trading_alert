// Cấu hình web giao dịch Exness (src/webtrade). Process riêng: npm run web
import 'dotenv/config';

// WEBTRADE_MOCK=1: Exness giả lập (giá, nến, lệnh trong bộ nhớ). =dry: giả lập + DRY RUN. Trống = Exness thật
const mock = process.env.WEBTRADE_MOCK;
export const MOCK = mock === '1' || mock === 'dry' ? mock : null;
if (mock && !MOCK) console.warn(`[WEBTRADE] WEBTRADE_MOCK="${mock}" không hợp lệ (1 | dry), chạy với Exness thật`);

export const PASSWORD = process.env.WEBTRADE_PASSWORD || process.env.WEB_PASSWORD || null; // thiếu => không chạy
export const HOST = process.env.WEBTRADE_HOST || '127.0.0.1'; // 0.0.0.0 = mở ra mạng (nên có HTTPS)
export const PORT = Number(process.env.WEBTRADE_PORT) || 3004;
export const TLS_CERT = process.env.WEBTRADE_TLS_CERT || null; // có cả 2 file => server chạy HTTPS
export const TLS_KEY = process.env.WEBTRADE_TLS_KEY || null;
export const INSTRUMENT = process.env.EXNESS_INSTRUMENT || 'XAUUSD';

// ===== Đăng nhập =====
export const COOKIE_NAME = 'fxt'; // web vào lệnh cũ dùng 'fxw': 2 web chạy cùng máy không đè cookie nhau
export const SESSION_DAYS = 30;
export const LOGIN_MAX_FAILS = 5;
export const LOGIN_LOCK_MS = 15 * 60_000;
export const MAX_BODY = 4096;

// ===== Lệnh =====
export const TRADE_MAX_AGE_MS = 30_000; // lệnh tới server trễ hơn mức này (mạng treo, máy ngủ) => không gửi
export const IDEM_TTL_MS = 5 * 60_000; // cùng idem trong 5 phút => trả lại kết quả cũ, không gửi lần 2
export const OUTCOME_TIMEOUT_MS = 30_000; // chờ kết quả operation tối đa
export const OUTCOME_POLL_AFTER_MS = 2500; // chưa thấy transaction_event thì bắt đầu hỏi REST

// ===== Dữ liệu thị trường =====
export const TICK_FLUSH_MS = 250; // gom tick rồi đẩy SSE theo chu kỳ này
export const CLOCK_MS = 15_000; // SSE keepalive + giờ server
export const RECONCILE_DELAY_MS = 1500; // sau transaction_event, đọc lại snapshot REST để đối chiếu
export const INFO_TTL_MS = 60 * 60_000; // cache thông số mã
export const WATCHLIST_MAX = 30;
export const DEFAULT_WATCHLIST = [INSTRUMENT, 'EURUSD', 'GBPUSD', 'USDJPY', 'BTCUSD'];
export const HISTORY_MAX_ITEMS = 2000;
// giả lập lưu file riêng: thử nghiệm không đụng danh sách mã của tài khoản thật
export const PREFS_FILE = MOCK ? 'data/webtrade.mock.json' : 'data/webtrade.json';

// Khung thời gian của chart (ms). D1/W1/MN tính theo lịch nên chỉ là độ dài gần đúng để tính khoảng lấy nến
export const TIMEFRAMES = {
  M1: 60_000,
  M5: 5 * 60_000,
  M15: 15 * 60_000,
  M30: 30 * 60_000,
  H1: 3_600_000,
  H4: 4 * 3_600_000,
  D1: 86_400_000,
  W1: 7 * 86_400_000,
  MN: 31 * 86_400_000,
};
// Số nến mỗi request (API tối đa 1000). MN dùng ít hơn vì 31 ngày/nến dài hơn tháng thật
export const candlesPerRequest = (tf) => (tf === 'MN' ? 400 : 990);
export const CANDLE_EMPTY_RETRIES = 4; // khoảng trống (cuối tuần, nghỉ lễ) => lùi thêm tối đa bấy nhiêu khoảng
