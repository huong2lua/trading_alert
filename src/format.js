import { VN_TZ } from './time.js';

// Định dạng chữ dùng chung cho tin Telegram: thoát ký tự HTML, giờ và ngày Việt Nam

export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// ===== Giờ theo múi giờ Việt Nam (formatter tạo 1 lần, dùng lại) =====
// d: Date hoặc Unix ms (số). Chuỗi ISO phải đổi sang Date trước (new Date(e.time))
const vnFormat = (locale, options) => {
  const fmt = new Intl.DateTimeFormat(locale, { timeZone: VN_TZ, ...options });
  return (d) => fmt.format(d);
};
export const vnDateKey = vnFormat('en-CA', {}); // 2026-11-25
export const hhmm = vnFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); // 07:30
export const ddmm = vnFormat('en-GB', { day: '2-digit', month: '2-digit' }); // 25/11
export const weekday = vnFormat('vi-VN', { weekday: 'long' }); // Thứ Tư
