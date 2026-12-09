import { MARKET_CLOSE_HOUR_NY, MARKET_OPEN_HOUR_NY } from './config.js';
import { NY_TZ, zonedParts } from './time.js';

// Giờ giao dịch vàng (giờ New York, tự theo DST): mở CN 18:00 → T6 17:00, nghỉ hằng ngày 17:00–18:00. Không tính ngày lễ.
// 'open' | 'break' (nghỉ 17–18h giữa tuần) | 'weekend' (T6 17:00 → CN 18:00)
export function goldMarketState(ms = Date.now()) {
  const { weekday: wd, hour: h } = zonedParts(ms, NY_TZ);
  if (wd === 6 || (wd === 0 && h < MARKET_OPEN_HOUR_NY) || (wd === 5 && h >= MARKET_CLOSE_HOUR_NY)) return 'weekend';
  return h >= MARKET_CLOSE_HOUR_NY && h < MARKET_OPEN_HOUR_NY ? 'break' : 'open';
}

/** Thị trường vàng có đang mở không (ms: Unix ms hoặc Date) */
export const isGoldMarketOpen = (ms = Date.now()) => goldMarketState(ms) === 'open';
