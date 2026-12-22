import { ATR_LEN } from './config.js';
import { round } from './utils.js';
import { calcATR, calcLevels } from './indicators/atr.js';
import { calcMacd4C } from './indicators/macd4c.js';
import { calcCisd } from './indicators/cisd.js';
import { calcRsiFan } from './indicators/rsi.js';
import { calcDayLevels } from './indicators/levels.js';
import { calcHourRange } from './indicators/hourrange.js';
import { calcVolAhead } from './indicators/volahead.js';

// closedCandles: cũ -> mới, phần tử cuối là nến vừa đóng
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
    rangeATR2: atr > 0 ? round((closed.high - closed.low) / atr, 2) : null, // độ lớn nến so với ATR (Pine: na khi ATR = 0)
    ...calcMacd4C(closedCandles),
    ...calcCisd(closedCandles),
    ...calcRsiFan(closedCandles), // RSI/EMA/WMA và tín hiệu quạt mở
    ...calcDayLevels(closedCandles), // PDH/PDL/NYH/NYL của phiên D1 trước
    ...calcHourRange(closedCandles), // biên độ nến thường có trong 1 giờ tới (cảnh báo SL ngắn)
    ...calcVolAhead(closedCandles), // biến động các phiên trước trong mấy giờ tới (dự đoán giá đi thêm)
    ...calcLevels(closed.close, atr),
  };
}
