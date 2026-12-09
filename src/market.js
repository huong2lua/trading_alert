import { MARKET_CLOSE_HOUR_NY, MARKET_OPEN_HOUR_NY } from './config.js';

const NY_FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  weekday: 'short',
  hour: 'numeric',
  hourCycle: 'h23',
});

// Thị trường vàng có đang mở không (theo giờ New York)
export function isGoldMarketOpen(date = new Date()) {
  const o = {};
  for (const { type, value } of NY_FMT.formatToParts(date)) o[type] = value;
  const h = Number(o.hour);

  if (o.weekday === 'Sat') return false;
  if (o.weekday === 'Sun') return h >= MARKET_OPEN_HOUR_NY;
  if (o.weekday === 'Fri') return h < MARKET_CLOSE_HOUR_NY;
  return h < MARKET_CLOSE_HOUR_NY || h >= MARKET_OPEN_HOUR_NY; // nghỉ hằng ngày 17:00–18:00
}
