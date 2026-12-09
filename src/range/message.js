// Nội dung tin nhắn Telegram (HTML) cho biên độ ngày. Giá đặt trong <code> để bấm là copy.
import { esc } from '../calendar/format.js';
import { checkTargets } from './calc.js';

const WD_SHORT = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
const WD_LONG = ['Chủ nhật', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7'];
const pad2 = (n) => String(n).padStart(2, '0');
const r1 = (x) => (Number.isFinite(x) ? x.toFixed(1) : '–'); // biên độ
const p2 = (x) => (Number.isFinite(x) ? x.toFixed(2) : '–'); // giá
const code = (x) => `<code>${p2(x)}</code>`;
const pct = (x) => (Number.isFinite(x) ? `${Math.round(x * 100)}%` : '–');
// '<' và '>' phải viết dạng &lt; &gt; vì Telegram đọc tin nhắn như HTML
const probPct = (x) => (x > 0.99 ? '&gt;99%' : x < 0.01 ? '&lt;1%' : pct(x));
const ddmm = (d) => `${pad2(d.day)}/${pad2(d.month)}`;

/** Dòng mốc Đỉnh/Đáy dự kiến (chỉ hiện các mức chưa bị vượt) */
function levelLines(t, which = 'both') {
  const keys = [
    ['p50', 'P50'],
    ['p75', 'P75'],
    ['p90', 'P90'],
  ].filter(([k]) => !t.levels[k].passed);
  if (!keys.length) return ['🔥 Đã vượt cả P90 — ngày biến động rất mạnh.'];
  const up = `↗️ Đỉnh: ${keys.map(([k, name]) => `${code(t.levels[k].up)} (${name})`).join(' · ')}`;
  const down = `↘️ Đáy: ${keys.map(([k, name]) => `${code(t.levels[k].down)} (${name})`).join(' · ')}`;
  if (which === 'up') return [up];
  if (which === 'down') return [down];
  return [up, down];
}

const usedLine = (t) => (t.remaining > 0 ? `còn ~${r1(t.remaining)}$` : 'đã đủ biên độ');

/** Báo cáo đầy đủ: gửi buổi sáng và trả lời lệnh /range */
export function reportText(st, cfg = {}) {
  const label = esc(cfg.label || 'XAUUSD');
  const pip = cfg.pipSize || 0.1;
  const f = st.forecast;
  const R = st.refs;
  const L = [];
  L.push(`📏 <b>BIÊN ĐỘ NGÀY · ${label}</b>`);
  L.push(`${WD_LONG[st.target.weekday]} ${ddmm(st.target)}/${st.target.year}${st.isOpen ? '' : ' · phiên kế tiếp'}`);
  L.push('');
  L.push(`🎯 Dự kiến: <b>${r1(f.p50)}$</b> (~${Math.round(f.p50 / pip)} pip)${f.method === 'HAR' ? '' : ' · ước lượng đơn giản'}`);
  L.push(`• Thường gặp (P25–P75): ${r1(f.p25)} – ${r1(f.p75)}$`);
  L.push(`• Ngày mạnh (P90): ${r1(f.p90)}$`);
  L.push('');
  L.push(`📊 ADR5 ${r1(R.adr5)} · ADR10 ${r1(R.adr10)} · ADR20 ${r1(R.adr20)} · ATR14 ${r1(R.atr14)}`);
  const prevPct = R.adr20 ? ` = ${pct(st.prev.range / R.adr20)} ADR20` : '';
  L.push(`Phiên trước (${WD_SHORT[st.prev.date.weekday]} ${ddmm(st.prev.date)}): ${r1(st.prev.range)}$${prevPct}`);
  L.push('');
  if (st.today) {
    const t = st.today;
    L.push(`📍 Đã chạy: <b>${r1(t.used)}$</b> (${pct(t.pct)} dự kiến) · ${usedLine(t)}`);
    L.push(`H ${code(t.high)} · L ${code(t.low)} · Giá ${code(t.last)}`);
    L.push(...levelLines(t));
  } else {
    L.push('⏸ Thị trường đang nghỉ — mốc Đỉnh/Đáy sẽ có khi phiên mở cửa.');
  }
  L.push('');
  L.push('<i>Dự kiến = trung vị: ~50% số ngày có biên độ ≥ mức này. Đỉnh = Low ngày + biên độ, Đáy = High ngày − biên độ.</i>');
  return L.join('\n');
}

function tpLabel(c) {
  if (c.touched) return `TP${c.index} ✅ giá đã tới`;
  const icon = c.prob >= 0.5 ? '✅' : c.prob >= 0.25 ? '⚠️' : '❌';
  return `TP${c.index} ${probPct(c.prob)} ${icon}`;
}

/**
 * 2–3 dòng gắn vào tin nhắn tín hiệu. sig: { side: 'BUY'|'SELL', entry, tps: [...] }
 * % ở mỗi TP = tỉ lệ số ngày có biên độ đủ để giá chạm TP đó (tính từ Low/High hiện tại).
 */
export function signalText(st, sig) {
  sig = sig || {};
  const f = st.forecast;
  const t = st.today;
  const isSell = /^s/i.test(String(sig.side || ''));
  const L = [];
  if (t) {
    L.push(`📏 Biên độ ngày: ${r1(t.used)}/${r1(f.p50)}$ (${pct(t.pct)}) · ${usedLine(t)}`);
    L.push(...levelLines(t, sig.side ? (isSell ? 'down' : 'up') : 'both'));
  } else {
    L.push(`📏 Biên độ dự kiến: ${r1(f.p50)}$ · P75 ${r1(f.p75)}$ · P90 ${r1(f.p90)}$`);
  }
  const checks = checkTargets(st, sig);
  if (checks.length) L.push(`🎯 Ngày đủ biên độ chạm: ${checks.map(tpLabel).join(' · ')}`);
  return L.join('\n');
}

/** Cảnh báo khi biên độ phiên vượt mức phân vị p (0.5 = dự kiến, 0.9 = P90) */
export function alertText(st, p, cfg = {}) {
  const label = esc(cfg.label || 'XAUUSD');
  const f = st.forecast;
  const t = st.today;
  const title =
    p === 0.5 ? `${label} đã chạy hết biên độ dự kiến` : `${label} vượt mức P${Math.round(p * 100)} (${r1(f.quantile(p))}$)`;
  return [
    `${p >= 0.9 ? '🔥' : '⚠️'} <b>${title}</b>`,
    `Biên độ phiên: <b>${r1(t.used)}$</b> · Dự kiến ${r1(f.p50)}$ · P75 ${r1(f.p75)}$ · P90 ${r1(f.p90)}$`,
    `H ${code(t.high)} · L ${code(t.low)} · Giá ${code(t.last)}`,
    `<i>Chỉ khoảng ${probPct(f.probAtLeast(t.used))} số ngày có biên độ lớn hơn mức hiện tại.</i>`,
  ].join('\n');
}

export const errorText = (e) => `📏 Chưa có số liệu biên độ: ${esc(e && e.message ? e.message : e)}`;

/** Bỏ thẻ HTML để in ra console */
export const toPlainText = (html) =>
  String(html)
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
