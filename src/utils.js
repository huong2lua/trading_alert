export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const round = (v, d = 3) =>
  v === null || v === undefined || !Number.isFinite(v) ? null : Number(v.toFixed(d));

// Escape text động trước khi gửi Telegram ở parse_mode HTML
export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
