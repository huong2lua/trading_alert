import { TIMEFRAME } from '../config.js';
import { round } from '../utils.js';

const DAY_SEC = 86_400;
const BAR_SEC = 900; // chỉ dùng cho M15: ngưỡng SL_WARN và LOW_ATR_RATIO mới kiểm trên khung này
const MIN_SAMPLES = 8; // 4 nến/phiên => cần ít nhất 2 phiên trước

/**
 * Biên độ (High − Low) trung bình của các nến M15 trong 1 giờ NGAY SAU nến vừa đóng, lấy cùng giờ ở các phiên trước
 * có trong candles (500 nến ≈ 5 phiên). ATR chỉ nhìn lại, nên thấp hơn hẳn số này ngay trước giờ giá hay chạy mạnh.
 * Hàm thuần, tính lại từ lịch sử nến. Khung khác M15 hoặc thiếu mẫu => null.
 */
export function calcHourRange(candles, timeframe = TIMEFRAME) {
  if (timeframe !== '15' || !candles.length) return { hourRange: null };
  const t = candles[candles.length - 1].time;
  let sum = 0;
  let n = 0;
  for (const c of candles) {
    const ahead = (((c.time - t) % DAY_SEC) + DAY_SEC) % DAY_SEC; // cách nến vừa đóng bao lâu, tính theo giờ trong ngày
    if (ahead < BAR_SEC || ahead > 4 * BAR_SEC) continue;
    sum += c.high - c.low;
    n++;
  }
  return { hourRange: n >= MIN_SAMPLES ? round(sum / n) : null };
}
