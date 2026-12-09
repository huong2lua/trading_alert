import { round } from '../utils.js';
const LEVELS = [0.382, 0.5, 0.618, 0.786, 1, 2];
// Hậu tố key của từng mức: 0382, 0500, 0618, 0786, 1000, 2000 (upper0382 … lower2000).
// orderPlans (src/orders.js) đọc key theo tên; nút nhãn Good (outputs/telegram.js) liệt kê đủ 6 mức
export const LEVEL_KEYS = LEVELS.map((m) => String(Math.round(m * 1000)).padStart(4, '0'));

// ATR kiểu Wilder (RMA), seed = trung bình len TR đầu. Một vòng, không tạo mảng TR
export function calcATR(candles, len = 14) {
  if (candles.length < len + 1) return null;

  let atr = 0;
  for (let i = 1; i < candles.length; i++) {
    const { high, low } = candles[i];
    const prevClose = candles[i - 1].close;
    const tr = Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose));
    if (i > len) atr = (atr * (len - 1) + tr) / len;
    else if (i < len) atr += tr;
    else atr = (atr + tr) / len;
  }
  return atr;
}

// Chuỗi ATR theo từng nến, cùng công thức với calcATR: out[i] = calcATR(candles.slice(0, i + 1)), null khi chưa đủ len + 1 nến
export function atrSeries(candles, len = 14) {
  const out = new Array(candles.length).fill(null);
  let atr = 0;
  for (let i = 1; i < candles.length; i++) {
    const { high, low } = candles[i];
    const prevClose = candles[i - 1].close;
    const tr = Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose));
    if (i > len) atr = (atr * (len - 1) + tr) / len;
    else if (i < len) atr += tr;
    else atr = (atr + tr) / len;
    if (i >= len) out[i] = atr;
  }
  return out;
}

export function calcLevels(close, atrValue) {
  const out = {};
  LEVELS.forEach((m, i) => {
    out[`upper${LEVEL_KEYS[i]}`] = round(close + m * atrValue);
    out[`lower${LEVEL_KEYS[i]}`] = round(close - m * atrValue);
  });
  return out;
}
