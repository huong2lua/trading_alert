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

/**
 * Watchdog im lặng: gọi onStale(idleMs) khi quá staleMs không có touch() trong lúc thị trường mở.
 * Lúc đóng cửa không có giá là bình thường => đếm lại từ đầu, mở cửa lại không bị coi là treo.
 * Trả { touch(), stop() }.
 */
export function staleWatchdog(staleMs, tickMs, onStale) {
  let last = Date.now();
  const timer = setInterval(() => {
    const now = Date.now();
    if (!isGoldMarketOpen(now)) last = now;
    else if (now - last >= staleMs) {
      const idle = now - last;
      last = now;
      onStale(idle);
    }
  }, tickMs);
  return {
    touch: () => {
      last = Date.now();
    },
    stop: () => clearInterval(timer),
  };
}
