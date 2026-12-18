import { MARKET_CLOSE_HOUR_NY, NY_SESSION_START, NY_SESSION_END } from '../config.js';
import { NY_TZ, zonedParts } from '../time.js';
import { round } from '../utils.js';
// =====================
// Mức thanh khoản của phiên D1 trước, cùng định nghĩa với /liq (src/liquidity.js), tính từ chính nến khung tín hiệu:
// PDH/PDL = High/Low phiên D1 trước (17:00 NY hôm trước → 17:00 NY),
// NYH/NYL = High/Low các nến NY_SESSION_START–NY_SESSION_END giờ NY trong phiên đó.
// "Phiên trước" tính theo phiên của nến vừa đóng, không theo giờ hiện tại: nến 16:45 NY chỉ được báo lúc 18:00 NY,
// nến cuối T6 tới CN mới được báo, cả hai vẫn so với phiên trước của chính chúng.
// Qua cuối tuần, ngày nghỉ: phiên trước là phiên gần nhất có nến.
// Không phiên vàng nào chứa lúc đổi giờ DST (2h sáng CN, thị trường đóng) => trong 1 phiên tính giờ NY bằng cộng trừ,
// mỗi lần gọi chỉ cần 2 lần zonedParts.
// =====================
const HOUR = 3600; // giây
const NONE = { pdh: null, pdl: null, nyh: null, nyl: null };

// Mốc 17:00 NY mở phiên D1 chứa thời điểm sec (Unix giây, số nguyên: giây lẻ thì kết quả cũng lẻ theo).
// /liq (src/liquidity.js) dùng làm khoá cache theo phiên
export function dayStart(sec) {
  const p = zonedParts(sec * 1000, NY_TZ);
  return sec - ((p.hour - MARKET_CLOSE_HOUR_NY + 24) % 24) * HOUR - p.minute * 60 - p.second;
}

// candles: cũ -> mới, phần tử cuối là nến vừa đóng. Trả { pdh, pdl, nyh, nyl }, thiếu dữ liệu => null
export function calcDayLevels(candles) {
  let i = candles.length - 1;
  if (i < 0) return NONE;
  const current = dayStart(candles[i].time);
  while (i >= 0 && candles[i].time >= current) i--; // bỏ các nến của phiên đang chạy
  if (i < 0) return NONE;
  const start = dayStart(candles[i].time); // phiên trước = phiên của nến gần nhất trước phiên đang chạy
  let pdh = -Infinity;
  let pdl = Infinity;
  let nyh = -Infinity;
  let nyl = Infinity;
  for (; i >= 0 && candles[i].time >= start; i--) {
    const c = candles[i];
    if (c.high > pdh) pdh = c.high;
    if (c.low < pdl) pdl = c.low;
    const h = (MARKET_CLOSE_HOUR_NY + Math.floor((c.time - start) / HOUR)) % 24; // giờ NY của nến
    if (h >= NY_SESSION_START && h < NY_SESSION_END) {
      if (c.high > nyh) nyh = c.high;
      if (c.low < nyl) nyl = c.low;
    }
  }
  if (i < 0) return NONE; // dữ liệu bắt đầu giữa phiên trước => phiên đó có thể thiếu nến, không báo
  return { pdh: round(pdh), pdl: round(pdl), nyh: round(nyh), nyl: round(nyl) }; // không có nến giờ NY => round(±Infinity) = null
}

// Từ cao xuống thấp: phiên NY nằm trong phiên D1 nên luôn có PDH ≥ NYH ≥ NYL ≥ PDL
export const LIQ_LEVELS = [
  ['PDH', 'pdh'],
  ['NYH', 'nyh'],
  ['NYL', 'nyl'],
  ['PDL', 'pdl'],
];

/**
 * Các mức mà High–Low của nến vừa đóng chạm tới (low ≤ mức ≤ high), từ cao xuống thấp. r: kết quả analyzeClosedCandle.
 * Mức trùng giá (vd đỉnh ngày nằm trong phiên NY) gộp làm một: names = ['PDH', 'NYH'].
 * Trả [{ names, level, side }], side: 'above' (đóng trên mức) | 'below' (đóng dưới) | 'at' (đóng đúng mức).
 */
export function touchedLevels(r) {
  const out = [];
  for (const [name, key] of LIQ_LEVELS) {
    const level = r[key];
    if (level === null || level === undefined || level < r.low || level > r.high) continue;
    const last = out.at(-1);
    if (last?.level === level) {
      last.names.push(name);
      continue;
    }
    out.push({ names: [name], level, side: r.close > level ? 'above' : r.close < level ? 'below' : 'at' });
  }
  return out;
}
