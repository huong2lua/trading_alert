import { MIN_SERIES_LEN } from '../config.js';
import { round } from '../utils.js';
// =====================
// CISD (Change in State of Delivery, ICT) – bản thuần, không cần quét thanh khoản
// CISD tăng: nến vừa đóng là nến ĐẦU TIÊN đóng TRÊN giá mở của nến đầu chuỗi nến giảm liên tiếp gần nhất.
// CISD giảm: ngược lại, nến ĐẦU TIÊN đóng DƯỚI giá mở của nến đầu chuỗi nến tăng liên tiếp gần nhất.
// Chuỗi ít hơn MIN_SERIES_LEN nến bị bỏ qua (coi như không có), lấy chuỗi đủ dài gần nhất trước đó.
// Nến doji (close = open) không thuộc chuỗi nào. Tính lại từ lịch sử nến nên reconnect không mất/lặp tín hiệu.
// =====================
const isUp = (c) => c.close > c.open;
const isDown = (c) => c.close < c.open;

// cs: cũ -> mới, phần tử cuối là nến vừa đóng. side: 'BUY' = CISD tăng, 'SELL' = CISD giảm
function detect(cs, side, minLen) {
  const buy = side === 'BUY';
  const against = buy ? isDown : isUp; // chuỗi nến ngược chiều mà CISD phá qua
  const t = cs.length - 1;

  // Lùi từ nến trước nến vừa đóng: tìm chuỗi ngược chiều gần nhất có ít nhất minLen nến
  let end = t - 1;
  let start;
  for (;;) {
    while (end >= 0 && !against(cs[end])) end--;
    if (end < 0) return null;
    start = end;
    while (start > 0 && against(cs[start - 1])) start--;
    if (end - start + 1 >= minLen) break;
    end = start - 1; // chuỗi quá ngắn => bỏ, tìm chuỗi trước đó
  }

  const level = cs[start].open;
  const beyond = (c) => (buy ? c.close > level : c.close < level);
  if (!beyond(cs[t])) return null;
  // Đã có nến đóng vượt mức này sau chuỗi => CISD đã báo ở nến đó, không báo lặp
  for (let i = end + 1; i < t; i++) if (beyond(cs[i])) return null;

  // Đáy/đỉnh tham khảo SL: từ nến đầu chuỗi tới nến vừa đóng
  let extreme = buy ? Infinity : -Infinity;
  for (let i = start; i <= t; i++) extreme = buy ? Math.min(extreme, cs[i].low) : Math.max(extreme, cs[i].high);
  return {
    cisd: side,
    cisdLevel: round(level),
    cisdExtreme: round(extreme),
    cisdFromTime: cs[start].time, // giờ mở nến đầu chuỗi (Unix giây)
  };
}

const NONE = { cisd: null, cisdLevel: null, cisdExtreme: null, cisdFromTime: null };

// CISD tại nến vừa đóng. 2 chiều chỉ có thể cùng xảy ra khi có gap giá, khi đó lấy CISD tăng
export function calcCisd(closedCandles, minLen = MIN_SERIES_LEN) {
  return detect(closedCandles, 'BUY', minLen) ?? detect(closedCandles, 'SELL', minLen) ?? NONE;
}
