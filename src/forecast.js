import { FORECAST_SHARES, FORECAST_SPREAD } from './config.js';
import { OPTIONS, orderPlans } from './orders.js';

// =====================
// Dự đoán từ mỗi entry (Close / Good / Deep) giá còn đi thêm bao xa theo chiều kèo: trong FORECAST_HOURS giờ sau khi lệnh khớp
// và trước khi chạm SL gốc (không tính BE hay SL dời tay).
// Chỉ đoán quãng đường, KHÔNG đoán kèo thắng hay thua: chưa chỉ báo nào trong bot đoán được điều đó (số đo ở src/CLAUDE.md).
// Coi giá đi ngẫu nhiên, không thiên về chiều nào, biến động lấy từ cùng khung giờ các phiên trước (indicators/volahead.js).
// Hàm thuần, không giữ trạng thái.
// =====================

/**
 * Xác suất giá đi được +up trước khi đi −down, trong khoảng thời gian có phương sai giá là v.
 * down / (up + down) là xác suất khi không giới hạn thời gian, chuỗi sin trừ đi phần chưa kịp tới lúc hết giờ.
 */
export function reachOdds(up, down, v) {
  const width = up + down;
  let p = down / width;
  for (let k = 1; k <= 200; k++) {
    const decay = Math.exp((-((k * Math.PI) ** 2) * v) / (2 * width ** 2));
    if (decay < 1e-9) break;
    p += ((k % 2 ? -2 : 2) / (k * Math.PI)) * Math.sin((k * Math.PI * down) / width) * decay;
  }
  return p;
}

// Quãng đường x xa nhất mà odds(x) còn trên share (odds giảm dần theo x). max: x chắc chắn không vượt quá
function farthest(odds, share, max) {
  let lo = 0;
  let hi = max;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    if (odds(mid) > share) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * Giá đi thêm từ entry đầu của từng lệnh Close / Good / Deep theo chiều side, tính từ lúc lệnh khớp.
 * r: kết quả analyzeClosedCandle. Trả { C: [a, b], G: [a, b], D: [a, b] } theo đơn vị giá, chưa làm tròn:
 * tỉ lệ FORECAST_SHARES số kèo đi được ít nhất a và b (1/2 và 1/4). Thiếu volAhead => null.
 */
export function priceRun(r, side) {
  if (!r.volAhead) return null;
  const plans = orderPlans(r, 1)[side]; // TP không dùng tới
  const vars = r.volAhead.map((v) => v * r.atr ** 2); // mỗi ngày trước cho 1 ước lượng, lấy trung bình xác suất của chúng
  const run = ({ entries, sl }) => {
    const stop = Math.abs(entries[0] - sl);
    // Nến TradingView là giá bid: tới mốc phải đi dư 1 spread, tới SL thì gần hơn 1 spread
    const odds = (x) => vars.reduce((sum, v) => sum + reachOdds(x + FORECAST_SPREAD, stop - FORECAST_SPREAD, v), 0) / vars.length;
    return FORECAST_SHARES.map((share) => farthest(odds, share, stop / share - stop)); // max = khi không giới hạn thời gian
  };
  return Object.fromEntries(OPTIONS.map((o) => [o, run(plans[o])]));
}
