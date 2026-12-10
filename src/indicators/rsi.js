import { RSI_LEN, RSI_EMA_LEN, RSI_WMA_LEN } from '../config.js';
import { round } from '../utils.js';
import { ema, wma } from './ma.js';
// =====================
// RSI "quạt mở", theo chỉ báo RSI Pro (Double Smooth) trên TradingView:
// RSI(RSI_LEN) của close, EMA(RSI_EMA_LEN) của RSI, WMA(RSI_WMA_LEN) của chính đường EMA đó (làm mượt 2 lớp).
// Quạt giảm tại 1 nến: RSI < EMA < WMA, cả 3 đường cùng thấp hơn nến trước,
// khoảng EMA−RSI và WMA−EMA cùng rộng hơn nến trước (3 đường xòe ra). Quạt tăng: ngược lại.
// Đợt = chuỗi nến liên tiếp RSI nằm dưới cả EMA lẫn WMA (SELL) / trên cả hai (BUY), tức RSI đã cắt qua cả 2 đường.
// Mỗi đợt chỉ báo 1 lần, ở nến quạt đầu tiên. RSI quay lại qua 1 trong 2 đường => hết đợt, lần cắt sau báo tiếp.
// Tính lại từ lịch sử nến nên reconnect không mất/lặp tín hiệu. Cần ~70 nến, HISTORY 500 dư đủ.
// =====================

// RSI kiểu Wilder giống ta.rsi của Pine: RMA phần tăng/giảm, seed = trung bình len nến đầu. Chưa đủ nến => null
export function rsiSeries(closes, len = RSI_LEN) {
  const out = new Array(closes.length).fill(null);
  let up = 0;
  let down = 0;
  for (let i = 1; i < closes.length; i++) {
    const change = closes[i] - closes[i - 1];
    const u = Math.max(change, 0);
    const d = Math.max(-change, 0);
    if (i < len) {
      up += u;
      down += d;
      continue;
    }
    if (i === len) {
      up = (up + u) / len;
      down = (down + d) / len;
    } else {
      up = (up * (len - 1) + u) / len;
      down = (down * (len - 1) + d) / len;
    }
    out[i] = down === 0 ? 100 : up === 0 ? 0 : 100 - 100 / (1 + up / down);
  }
  return out;
}

// s = { r, e, w }: 3 đường RSI/EMA/WMA. g = +1 cho BUY, −1 cho SELL: nhân dấu để "theo chiều tín hiệu" luôn > 0
function fanAt({ r, e, w }, i, g) {
  if (i < 1 || w[i - 1] === null) return false;
  const gapFast = g * (r[i] - e[i]); // RSI ↔ EMA
  const gapSlow = g * (e[i] - w[i]); // EMA ↔ WMA
  return (
    gapFast > 0 &&
    gapSlow > 0 && // đúng thứ tự
    g * (r[i] - r[i - 1]) > 0 &&
    g * (e[i] - e[i - 1]) > 0 &&
    g * (w[i] - w[i - 1]) > 0 && // cả 3 cùng hướng
    gapFast > g * (r[i - 1] - e[i - 1]) &&
    gapSlow > g * (e[i - 1] - w[i - 1]) // xòe ra
  );
}

// RSI nằm ngoài cả 2 đường theo chiều g (dưới cả EMA lẫn WMA khi SELL)
const beyondAt = ({ r, e, w }, i, g) => w[i] !== null && g * (r[i] - e[i]) > 0 && g * (r[i] - w[i]) > 0;

// Nến cuối là nến quạt đầu tiên của đợt hiện tại?
function detect(s, g) {
  const t = s.r.length - 1;
  if (!fanAt(s, t, g)) return false;
  for (let i = t - 1; ; i--) {
    if (i < 0 || s.w[i] === null) return false; // hết dữ liệu mà chưa thấy đầu đợt => không biết đã báo chưa, bỏ
    if (!beyondAt(s, i, g)) return true; // tới nến trước khi RSI cắt qua cả 2 đường mà chưa có nến quạt nào
    if (fanAt(s, i, g)) return false; // đợt này đã báo ở nến i
  }
}

// RSI/EMA/WMA tại nến vừa đóng và tín hiệu quạt ('BUY' | 'SELL' | null). 2 chiều không thể cùng đúng (thứ tự ngược nhau)
export function calcRsiFan(closedCandles) {
  const r = rsiSeries(closedCandles.map((c) => c.close));
  const e = ema(r, RSI_EMA_LEN);
  const w = wma(e, RSI_WMA_LEN);
  const s = { r, e, w };
  const t = r.length - 1;
  return {
    rsi: round(r[t], 2),
    rsiEma: round(e[t], 2),
    rsiWma: round(w[t], 2),
    rsiFan: detect(s, 1) ? 'BUY' : detect(s, -1) ? 'SELL' : null,
  };
}
