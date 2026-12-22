import { ATR_LEN, FORECAST_HOURS, MARKET_CLOSE_HOUR_NY, TIMEFRAME } from '../config.js';
import { NY_TZ, zonedParts } from '../time.js';
import { calcATR } from './atr.js';

const HOUR_SEC = 3600;
const DAY_SEC = 24 * HOUR_SEC;
const SPAN_SEC = FORECAST_HOURS * HOUR_SEC;
const MAX_GAP_SEC = HOUR_SEC; // giờ nghỉ 17:00–18:00 NY. Nến đầu tiên cách quá mức này => ngày đó nghỉ (cuối tuần, lễ)
const MIN_DAYS = 3;
const PARKINSON = 4 * Math.LN2; // phương sai giá trong 1 nến ≈ (High − Low)² / (4 ln 2)
const NONE = { volAhead: null };

/**
 * Giá thường biến động bao nhiêu trong FORECAST_HOURS giờ NGAY SAU nến vừa đóng: lấy đúng khung giờ đó ở từng ngày trước
 * có trong candles (500 nến M15 ≈ 5 phiên). Mỗi ngày 1 số = phương sai giá / ATR² lúc đó; nhân lại với ATR² hiện tại
 * là ra biến động sắp tới (src/forecast.js). Hàm thuần, tính lại từ lịch sử nến.
 * Khung không phải số phút, 1 nến dài hơn FORECAST_HOURS, hoặc nến không đủ MIN_DAYS ngày (M5 trở xuống) => null.
 */
export function calcVolAhead(candles, timeframe = TIMEFRAME) {
  const barSec = Number(timeframe) * 60; // D, W => NaN
  if (!(barSec <= SPAN_SEC) || !candles.length) return NONE;
  const next = candles.at(-1).time + barSec; // giờ mở nến kế tiếp

  // Chiều T6 thị trường nghỉ cuối tuần trước khi đủ FORECAST_HOURS => chỉ tính tới 17:00 NY
  const ny = zonedParts(next * 1000, NY_TZ);
  const left = ny.weekday === 5 && ny.hour < MARKET_CLOSE_HOUR_NY ? (MARKET_CLOSE_HOUR_NY - ny.hour) * HOUR_SEC - ny.minute * 60 : Infinity;
  const span = Math.min(SPAN_SEC, left);

  const volAhead = [];
  for (let start = next - DAY_SEC; start > candles[0].time; start -= DAY_SEC) {
    const first = candles.findIndex((c) => c.time >= start);
    const from = candles[first].time;
    if (from - start > MAX_GAP_SEC) continue;
    const atr = calcATR(candles.slice(0, first), ATR_LEN);
    if (!atr) break; // sát đầu cửa sổ, chưa đủ nến
    let sum = 0;
    for (let i = first; i < candles.length && candles[i].time < from + span; i++) sum += (candles[i].high - candles[i].low) ** 2;
    volAhead.push(sum / PARKINSON / atr ** 2);
  }
  return volAhead.length >= MIN_DAYS ? { volAhead } : NONE;
}
