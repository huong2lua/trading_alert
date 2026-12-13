// Thông số mã (contract specification)
import { infoOf } from '../store.js';
import { getJson } from '../api.js';
import { openSheet } from './sheet.js';
import { toast } from './toast.js';
import { esc, el, fmtVol } from '../format.js';

const EXEC = { instant: 'Khớp tức thì (kèm giá + độ trượt)', market: 'Khớp theo thị trường' };
const CALC = { forex: 'Forex', forex_no_leverage: 'Forex không đòn bẩy', cfd: 'CFD', cfd_leverage: 'CFD có đòn bẩy' };
const ORDER = { market: 'Thị trường', limit: 'Limit', stop: 'Stop', stoplimit: 'Stop Limit' };
const DAY_VI = { Mon: 'Thứ 2', Tue: 'Thứ 3', Wed: 'Thứ 4', Thu: 'Thứ 5', Fri: 'Thứ 6', Sat: 'Thứ 7', Sun: 'CN' };
const dayVi = (s) => String(s ?? '').replace(/^([A-Za-z]{3}),?\s*/, (m, d) => `${DAY_VI[d] ?? d} `);

export async function openSpecSheet(instrument) {
  let info = infoOf(instrument);
  if (!info) {
    try {
      info = (await getJson(`/api/info?i=${encodeURIComponent(instrument)}`)).info;
    } catch (err) {
      toast(err.message, 'error');
      return;
    }
  }
  const rows = [
    ['Mô tả', info.description || '—'],
    ['Nhóm', info.category || '—'],
    ['Số chữ số lẻ', info.digits],
    ['Kiểu khớp', EXEC[info.execMode] ?? info.execMode],
    ['Kiểu tính', CALC[info.calcMode] ?? info.calcMode ?? '—'],
    ['Hợp đồng', `${info.contractSize} ${info.base ?? ''}`],
    ['Tiền cơ sở / định giá', `${info.base ?? '—'} / ${info.quote ?? '—'}`],
    ['Tiền ký quỹ', info.marginCurrency ?? '—'],
    ['Lot tối thiểu', fmtVol(info.volMin, info)],
    ['Lot tối đa', fmtVol(info.volMax, info)],
    ['Bước lot', fmtVol(info.volStep, info)],
    ['Swap mua / bán', `${info.swapLong ?? '—'} / ${info.swapShort ?? '—'}`],
    ['Loại lệnh', info.orderTypes.map((x) => ORDER[x] ?? x).join(', ')],
    ['Trạng thái', info.tradeMode === 'enabled' ? 'Cho phép giao dịch' : 'Tắt giao dịch'],
  ];
  const comm = info.commission?.commission_value;
  if (comm && Number(comm.amount)) rows.push(['Phí hoa hồng', `${comm.amount} ${comm.currency ?? ''} (${info.commission.commission_type})`]);
  const sessions = info.sessions.length
    ? info.sessions.map((s) => `<div class="kv"><span>${s.trade_mode === 'enabled' || !s.trade_mode ? 'Giao dịch' : 'Tạm dừng'}</span><span>${esc(dayVi(s.week_start_time) || '…')} → ${esc(dayVi(s.week_end_time) || '…')}</span></div>`).join('')
    : '<div class="kv"><span>—</span><span></span></div>';
  const body = el(`<div>
    <div class="list" style="border-radius:10px;overflow:hidden;padding:6px 0">${rows.map(([k, v]) => `<div class="kv"><span>${esc(k)}</span><span class="right">${esc(v)}</span></div>`).join('')}</div>
    <div class="section-title" style="padding-left:2px">Phiên giao dịch (giờ UTC)</div>
    <div class="list" style="border-radius:10px;overflow:hidden;padding:6px 0">${sessions}</div>
  </div>`);
  openSheet({ title: 'Thông số mã', sub: instrument, body, full: true });
}
