// Xu hướng D1 cho mục đề xuất: giá so với EMA của các nến D1 đã đóng, đo bằng ATR14 D1. Hàm thuần.
import { ema } from '../indicators/macd4c.js';
import { atrSeries } from '../indicators/atr.js';

const D1_SEC = 86400; // nến D1 OANDA mở 17:00 NY, dài 24 giờ: đã đóng khi time + 24h ≤ bây giờ
const ATR_LEN = 14;

/**
 * Tính sẵn EMA(len) và ATR14 theo từng nến D1 (cũ -> mới).
 * asOfSec: lúc tải nến (giây). Nến kết thúc sau mốc này lúc tải còn đang chạy, giá trong mảng không phải
 * giá đóng cửa => trendAt không dùng, kể cả khi nến đó đã đóng ngoài thực tế (chờ lần tải sau).
 */
export function prepareDaily(d1Bars, len, asOfSec = Infinity) {
  return {
    bars: d1Bars,
    ema: ema(d1Bars.map((c) => c.close), len),
    atr: atrSeries(d1Bars, ATR_LEN),
    asOf: asOfSec,
  };
}

/**
 * Xu hướng D1 cho giá `price` lúc `nowSec`, chỉ dùng nến D1 đã đóng.
 * gap = (giá − EMA) / ATR D1. |gap| ≤ neutral => đi ngang (dir = null).
 * Trả { dir: 'BUY' | 'SELL' | null }, hoặc null nếu chưa đủ dữ liệu D1.
 */
export function trendAt(ctx, price, nowSec, neutral) {
  const { bars } = ctx;
  const limit = Math.min(nowSec, ctx.asOf);
  let lo = 0;
  let hi = bars.length - 1;
  let i = -1; // nến D1 đã đóng gần nhất
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (bars[m].time + D1_SEC <= limit) {
      i = m;
      lo = m + 1;
    } else hi = m - 1;
  }
  if (i < 0) return null;
  const e = ctx.ema[i];
  const a = ctx.atr[i];
  if (e === null || !(a > 0) || !Number.isFinite(price)) return null;
  const gap = (price - e) / a;
  return { dir: gap > neutral ? 'BUY' : gap < -neutral ? 'SELL' : null };
}
