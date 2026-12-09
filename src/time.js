// Giờ theo múi giờ, dùng chung. Không import config.js để range/calc.js vẫn là hàm thuần.
// Tạo Intl.DateTimeFormat rất tốn => mỗi múi giờ chỉ tạo 1 lần rồi dùng lại.
export const NY_TZ = 'America/New_York';
export const VN_TZ = 'Asia/Ho_Chi_Minh';

const WEEKDAY = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const formatters = new Map();

export const pad2 = (n) => String(n).padStart(2, '0');

/** Ngày giờ của mốc `ms` (Unix ms hoặc Date) theo múi giờ `timeZone` (weekday: 0 = CN … 6 = T7) */
export function zonedParts(ms, timeZone) {
  let fmt = formatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      weekday: 'short',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(timeZone, fmt);
  }
  const o = {};
  for (const { type, value } of fmt.formatToParts(ms)) o[type] = value;
  return {
    year: +o.year,
    month: +o.month,
    day: +o.day,
    hour: +o.hour % 24,
    minute: +o.minute,
    second: +o.second,
    weekday: WEEKDAY[o.weekday],
  };
}

/** Khoá ngày dạng 2026-11-25 từ kết quả zonedParts */
export const dateKey = (d) => `${d.year}-${pad2(d.month)}-${pad2(d.day)}`;
