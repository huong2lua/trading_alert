import { VN_TZ } from './time.js';

export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// ===== Giờ theo múi giờ Việt Nam (formatter tạo 1 lần, dùng lại) =====
const vnFormat = (locale, options) => {
  const fmt = new Intl.DateTimeFormat(locale, { timeZone: VN_TZ, ...options });
  return (d) => fmt.format(d);
};
export const hhmm = vnFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); // 07:30
export const ddmm = vnFormat('en-GB', { day: '2-digit', month: '2-digit' }); // 25/11
