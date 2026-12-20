import { ATR_LEN } from './config.js';
import { round } from './utils.js';
import { calcATR, calcLevels } from './indicators/atr.js';
import { calcCisd } from './indicators/cisd.js';
import { calcHourRange } from './indicators/hourrange.js';

// closedCandles: cũ -> mới, phần tử cuối là nến vừa đóng. Đủ cho hẹn /cisd: CISD + các mức ATR mà orderPlans đọc + hourRange cho cảnh báo SL ngắn
export function analyzeClosedCandle(closedCandles) {
  const closed = closedCandles[closedCandles.length - 1];
  const atr = calcATR(closedCandles, ATR_LEN);
  if (atr === null) return null;

  return {
    time: closed.time, // giờ mở nến vừa đóng (Unix giây), src/autotrade.js dùng để bỏ nến báo trễ
    open: closed.open,
    high: closed.high,
    low: closed.low,
    close: closed.close,
    atr: round(atr),
    ...calcCisd(closedCandles),
    ...calcHourRange(closedCandles), // biên độ nến thường có trong 1 giờ tới (cảnh báo SL ngắn)
    ...calcLevels(closed.close, atr),
  };
}
