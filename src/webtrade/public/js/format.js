// Định dạng hiển thị: tiền kiểu MT5 ("10 020.00"), giá có 2 chữ số to + chữ số lẻ nhỏ, ngày giờ dd/MM/yyyy

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Tạo 1 phần tử từ chuỗi HTML (chuỗi phải tự esc dữ liệu động)
export function el(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

// Số tiền: nhóm nghìn bằng dấu cách, 2 số lẻ
export function money(x, d = 2) {
  if (x == null || !Number.isFinite(x)) return '—';
  const s = Math.abs(x).toFixed(d);
  const [i, f] = s.split('.');
  const neg = x < 0 && Number(s) !== 0;
  return `${neg ? '-' : ''}${i.replace(/\B(?=(\d{3})+(?!\d))/g, ' ')}${f ? `.${f}` : ''}`;
}
export const signed = (x, d = 2) => (x == null || !Number.isFinite(x) ? '—' : `${x > 0 ? '+' : ''}${money(x, d)}`);
export const plClass = (x) => (x == null ? '' : x > 0 ? 'profit' : x < 0 ? 'loss' : '');

export const fmtPrice = (p, digits) => (p == null || !Number.isFinite(Number(p)) ? '—' : Number(p).toFixed(digits));
export const fmtVol = (v, info) => (v == null ? '—' : Number(v).toFixed(info?.volDecimals ?? 2));

// Giá kiểu MT5: 3 hoặc 5 số lẻ thì chữ số cuối (phần lẻ của pip) viết nhỏ phía trên, 2 chữ số trước đó viết to
export function priceParts(p, digits) {
  const s = Number(p).toFixed(digits);
  const frac = digits === 3 || digits === 5 ? 1 : 0;
  const sup = frac ? s.slice(-1) : '';
  const rest = frac ? s.slice(0, -1) : s;
  let i = rest.length;
  let big = '';
  while (big.replace('.', '').length < 2 && i > 0) {
    i--;
    big = rest[i] + big;
  }
  return { pre: rest.slice(0, i), big, sup };
}
export function priceHtml(p, digits) {
  if (p == null || !Number.isFinite(Number(p))) return '<span class="big">—</span>';
  const { pre, big, sup } = priceParts(p, digits);
  return `<span class="pre">${pre}</span><span class="big">${big}</span>${sup ? `<sup>${sup}</sup>` : ''}`;
}

const pad = (n) => String(n).padStart(2, '0');
export function fmtTime(ms) {
  if (!ms) return '—';
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
export function fmtDate(ms) {
  if (!ms) return '—';
  const d = new Date(ms);
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}
export const fmtDateTime = (ms) => (ms ? `${fmtDate(ms)} ${fmtTime(ms)}` : '—');

export const sideVi = (s) => (s === 'buy' ? 'mua' : s === 'sell' ? 'bán' : '');
export const SideVi = (s) => (s === 'buy' ? 'Mua' : s === 'sell' ? 'Bán' : '');
export const typeVi = (type, side) => `${sideVi(side)} ${type === 'limit' ? 'limit' : type === 'stop' ? 'stop' : ''}`.trim();
export const leverageText = (l) => (!l ? '—' : String(l).includes(':') ? String(l) : `1:${l}`);

// Ô nhập số: chấp nhận dấu phẩy. Trống => null, sai => NaN
export function parseNum(s) {
  if (s == null) return null;
  const t = String(s).trim().replace(/\s/g, '').replace(',', '.');
  if (t === '') return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : NaN;
}
