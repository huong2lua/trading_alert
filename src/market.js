import { MARKET_CLOSE_HOUR_NY, MARKET_OPEN_HOUR_NY } from './config.js';
import { NY_TZ, zonedParts } from './time.js';

/**
 * Thị trường vàng có đang mở không (ms: Unix ms hoặc Date). Giờ New York, tự theo DST:
 * mở CN 18:00 → T6 17:00, nghỉ hằng ngày 17:00–18:00. Không tính ngày lễ.
 */
export function isGoldMarketOpen(ms = Date.now()) {
  const { weekday: wd, hour: h } = zonedParts(ms, NY_TZ);
  if (wd === 6) return false;
  if (wd === 0) return h >= MARKET_OPEN_HOUR_NY;
  if (wd === 5) return h < MARKET_CLOSE_HOUR_NY;
  return h < MARKET_CLOSE_HOUR_NY || h >= MARKET_OPEN_HOUR_NY; // nghỉ hằng ngày 17:00–18:00
}
