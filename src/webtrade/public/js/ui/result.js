// Hiện kết quả POST /api/trade: toast từng bước; CHẠY THỬ thì mở sheet có request JSON dự định gửi
import { openSheet } from './sheet.js';
import { toast } from './toast.js';
import { esc, el } from '../format.js';

function toneOf(text) {
  if (/^Đã khớp: Mua/.test(text)) return 'buy';
  if (/^Đã khớp: Bán/.test(text)) return 'sell';
  if (/^Đã đóng/.test(text)) return /, -|, −/.test(text) ? 'loss' : 'profit';
  return 'ok';
}

// Trả true khi mọi bước thành công (hoặc là chạy thử)
export function showTradeResult(res) {
  if (res.dryRun) {
    const body = el(`<div style="display:flex;flex-direction:column;gap:12px">
      <div class="confirm-box"><div class="big">Chưa gửi lệnh nào</div>
      <div class="muted small">Đang ở chế độ CHẠY THỬ. Đây là request sẽ gửi tới Exness khi bật giao dịch thật.</div></div>
      ${res.steps.map((s) => `<div><div style="font-weight:600;margin-bottom:6px">${esc(s.desc)}</div><pre class="json">${esc(JSON.stringify(s.request, null, 2))}</pre></div>`).join('')}
    </div>`);
    openSheet({ title: 'Chạy thử', body });
    return true;
  }
  let allOk = true;
  for (const s of res.steps) {
    if (s.status === 'ok') {
      const text = s.notes?.[0] ?? `Xong: ${s.desc}`;
      toast(text, toneOf(text));
    } else if (s.status === 'pending') {
      allOk = false;
      toast(`${s.desc}: ${s.message}`, 'warn', 8000);
    } else {
      allOk = false;
      toast(`${s.desc}: ${s.message || 'không thành công'}`, 'error', 8000);
    }
  }
  return allOk;
}
