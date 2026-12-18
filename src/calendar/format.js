import { CAL_TZ } from '../config.js';
import { formatActual } from './actuals.js';

export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// ===== Giờ theo múi giờ Việt Nam (formatter tạo 1 lần, dùng lại) =====
// d: Date hoặc Unix ms (số). Chuỗi ISO phải đổi sang Date trước (new Date(e.time))
const vnFormat = (locale, options) => {
  const fmt = new Intl.DateTimeFormat(locale, { timeZone: CAL_TZ, ...options });
  return (d) => fmt.format(d);
};
export const vnDateKey = vnFormat('en-CA', {}); // 2026-11-25
export const hhmm = vnFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); // 07:30
export const ddmm = vnFormat('en-GB', { day: '2-digit', month: '2-digit' }); // 25/11
const weekday = vnFormat('vi-VN', { weekday: 'long' }); // Thứ Tư

// ===== Thành phần chung =====
const val = (v) => (v ? `<code>${esc(v)}</code>` : '-');
const detail = (e) => `Dự báo: ${val(e.forecast)} | Trước: ${val(e.previous)}`;

function item(e, passed = false) {
  const icon = passed ? '✔️' : '🔴'; // ✔️ = tin đã ra
  return `${icon} <b>${hhmm(new Date(e.time))}</b> — ${esc(e.title)}\n${detail(e)}`;
}

// ===== Tin nhắn =====

// Bản tin 7h sáng: 24 giờ tới
export function digestMessage(list, from, to) {
  const head = `📅 <b>USD</b> (${ddmm(from)} ${hhmm(from)} → ${ddmm(to)} ${hhmm(to)})`;
  if (!list.length) return `${head}\n\n✅ Không có tin USD.`;
  return `${head}\n\n${list.map((e) => item(e)).join('\n\n')}`;
}

// Báo trước: list là các tin cùng một giờ
export function preAlertMessage(list) {
  const t = new Date(list[0].time);
  const mins = Math.max(1, Math.ceil((t.getTime() - Date.now()) / 60000));
  const body = list.map((e) => `🔴 ${esc(e.title)}\n${detail(e)}`).join('\n\n');
  return `⏰ <b>Còn ~${mins} phút: tin USD lúc ${hhmm(t)}</b>\n\n${body}`;
}

// /today: chỉ lấy tin trong ngày hôm nay theo giờ Việt Nam (00:00 → 24:00)
export function todayMessage(events, now = new Date()) {
  const today = vnDateKey(now);
  const list = events.filter((e) => vnDateKey(new Date(e.time)) === today);
  const head = `📅 <b>Tin USD high impact hôm nay</b>\n(${weekday(now)} ${ddmm(now)})`;
  if (!list.length) return `${head}\n\n✅ Hôm nay không có tin USD.`;
  const body = list.map((e) => item(e, Date.parse(e.time) <= now.getTime())).join('\n\n');
  return `${head}\n\n${body}`;
}

// /week: gom theo ngày (giờ VN)
export function weekMessage(list, now = new Date()) {
  const head = '🗓 <b>Tin USD high impact tuần này</b>';
  if (!list.length) return `${head}\n\n✅ Tuần này không có tin USD.`;

  const days = new Map();
  for (const e of list) {
    const d = new Date(e.time);
    const k = vnDateKey(d);
    if (!days.has(k)) days.set(k, { label: `${weekday(d)} ${ddmm(d)}`, items: [] });
    days.get(k).items.push(item(e, Date.parse(e.time) <= now.getTime()));
  }

  const body = [...days.values()]
    .map((day) => `<b>${day.label}</b>\n${day.items.join('\n\n')}`)
    .join('\n\n');
  return `${head}\n\n${body}`;
}
// Kết quả tin: list là các tin cùng một giờ, mỗi tin kèm tv (tin TradingView có actual) và bias (usdBias)
export function resultMessage(list) {
  const t = new Date(list[0].time);
  const body = list
    .map(({ tv, bias, ...e }) => {
      const icon = bias?.good === true ? '🟢' : bias?.good === false ? '🔴' : '⚪';
      const nums = `Thực tế: <b>${val(formatActual(tv, e.forecast || e.previous))}</b> | ${detail(e)}`;
      let verdict = null;
      if (bias?.cmp === 0) verdict = '= Đúng dự báo';
      else if (bias) {
        verdict = `${bias.cmp > 0 ? '▲ Cao hơn' : '▼ Thấp hơn'} dự báo → ${bias.good ? 'tốt' : 'xấu'} cho USD`;
      }
      return [`${icon} ${esc(e.title)}`, nums, verdict].filter((l) => l !== null).join('\n');
    })
    .join('\n\n');
  return `📊 <b>Kết quả tin USD lúc ${hhmm(t)}</b>\n\n${body}`;
}
