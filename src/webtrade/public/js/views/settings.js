// Tab Cài đặt: thông tin tài khoản, chế độ chạy, tuỳ chọn giao dịch/biểu đồ/giao diện, kết nối, đăng xuất
import { S, on, emit, prefs, setPref } from '../store.js';
import { postJson, clockSkew, closeStream } from '../api.js';
import { esc, leverageText } from '../format.js';
import { confirmSheet } from '../ui/sheet.js';
import { stepper } from '../ui/stepper.js';
import { toast } from '../ui/toast.js';

let root = null;

const MODE_VI = {
  live: ['GIAO DỊCH THẬT', 'Lệnh được gửi thẳng tới Exness'],
  dry: ['CHẠY THỬ', 'Server chỉ trả về request dự định, không gửi lệnh (EXNESS_TRADING_ENABLED chưa bật)'],
  mock: ['GIẢ LẬP', 'Giá, nến và lệnh đều giả lập trong bộ nhớ server (WEBTRADE_MOCK=1)'],
  'mock-dry': ['GIẢ LẬP + CHẠY THỬ', 'Dữ liệu giả lập, lệnh chỉ trả về request dự định'],
};
const STATUS_VI = { active: 'Đang hoạt động', close_only: 'Chỉ được đóng lệnh' };
const EXEC_VI = { instant: 'Khớp tức thì', market: 'Khớp theo thị trường', undefined: '—' };
const CONN_VI = { on: 'Đang kết nối', off: 'Mất kết nối', poll: 'Dự phòng (hỏi định kỳ)', open: 'Đang kết nối', connecting: 'Đang kết nối lại…', closed: 'Mất kết nối' };

function toggleRow(key, label, hint = '') {
  return `<div class="row"><div class="grow"><div>${esc(label)}</div>${hint ? `<div class="muted small">${esc(hint)}</div>` : ''}</div>
    <label class="toggle"><input type="checkbox" data-pref="${key}" ${prefs[key] ? 'checked' : ''} aria-label="${esc(label)}"><span></span></label></div>`;
}

function render() {
  if (!root) return;
  const a = S.account;
  const [modeLabel, modeHint] = MODE_VI[S.mode] ?? ['—', ''];
  const kv = (k, v) => `<div class="kv"><span>${esc(k)}</span><span class="right">${v}</span></div>`;
  root.innerHTML = `
    <div class="section-title">Tài khoản</div>
    <div class="list" style="padding:6px 0">
      ${a ? [
        kv('Số tài khoản', esc(a.id)),
        kv('Tên', esc(a.name || '—')),
        kv('Tiền tệ', esc(a.currency)),
        kv('Đòn bẩy', esc(leverageText(a.leverage))),
        kv('Kiểu khớp', esc(EXEC_VI[a.execMode] ?? a.execMode ?? '—')),
        kv('Trạng thái', esc(a.tradeMode === 'trading_disabled' ? 'Tắt giao dịch' : STATUS_VI[a.status] ?? a.status ?? '—')),
        kv('Margin call / Stop out', `${a.marginCall ?? '—'}% / ${a.stopOut ?? '—'}%`),
      ].join('') : kv('Chưa có thông tin', '')}
    </div>

    <div class="section-title">Chế độ</div>
    <div class="list" style="padding:6px 0">
      ${kv('Chế độ', `<b style="color:${S.mode === 'live' ? 'var(--sell)' : 'var(--warn)'}">${esc(modeLabel)}</b>`)}
      <div class="kv"><span class="small">${esc(modeHint)}</span></div>
      ${kv('Trần lot mỗi lệnh', S.maxVolume ?? '—')}
      ${kv('Độ trượt mặc định', `${S.deviation ?? '—'} point`)}
    </div>

    <div class="section-title">Giao dịch</div>
    <div class="list">
      ${toggleRow('oneClick', 'Giao dịch một chạm', 'Bấm BÁN/MUA trên biểu đồ là gửi lệnh ngay, không hỏi lại')}
      <div class="row"><div class="grow">Lot mặc định<div class="muted small">Để trống = lot tối thiểu của mã</div></div><div data-deflot style="width:170px"></div></div>
      <div class="row"><div class="grow">Rủi ro mặc định ($)</div><div data-defrisk style="width:170px"></div></div>
    </div>

    <div class="section-title">Biểu đồ</div>
    <div class="list">
      ${toggleRow('showTradePanel', 'Hiện nút Mua/Bán trên biểu đồ', 'Bảng BÁN | lot | MUA và nút LIMIT đặt lệnh chờ')}
      ${toggleRow('showCountdown', 'Đếm ngược đóng nến', 'Dưới nhãn giá Bid trên trục giá')}
      ${toggleRow('showAsk', 'Hiện đường giá Ask')}
      ${toggleRow('showLevels', 'Hiện mức giao dịch', 'Giá mở, SL/TP, lệnh chờ')}
    </div>

    <div class="section-title">Giao diện</div>
    <div class="list">
      <div class="row"><div class="grow">Giao diện</div>
        <div class="seg" style="margin:0;width:170px"><button type="button" data-theme="dark" class="${prefs.theme === 'dark' ? 'active' : ''}">Tối</button><button type="button" data-theme="light" class="${prefs.theme === 'light' ? 'active' : ''}">Sáng</button></div>
      </div>
    </div>

    <div class="section-title">Kết nối</div>
    <div class="list" style="padding:6px 0" data-conn>${connHtml()}</div>

    <div style="padding:16px 14px"><button type="button" class="btn btn-block btn-danger" data-logout>Đăng xuất</button></div>
    <div class="muted small" style="padding:0 14px 28px;text-align:center">Biểu đồ dùng TradingView Lightweight Charts™ (Apache-2.0)</div>`;

  const lotS = stepper({ value: prefs.defLot, step: 0.01, digits: 2, min: 0.01, placeholder: 'Tối thiểu', clearable: true, label: 'lot mặc định', onChange: (v) => setPref('defLot', Number.isFinite(v) && v > 0 ? v : null) });
  const riskS = stepper({ value: prefs.defRisk, step: 5, digits: 2, min: 0, label: 'rủi ro mặc định', onChange: (v) => Number.isFinite(v) && v > 0 && setPref('defRisk', v) });
  root.querySelector('[data-deflot]').append(lotS.el);
  root.querySelector('[data-defrisk]').append(riskS.el);
}

function connHtml() {
  const kv = (k, v) => `<div class="kv"><span>${esc(k)}</span><span>${esc(v)}</span></div>`;
  return [
    kv('Server web', CONN_VI[S.sse] ?? S.sse),
    kv('Exness: sự kiện', S.ready ? CONN_VI[S.conn.events] ?? S.conn.events : 'Đang khởi động'),
    kv('Exness: giá', S.ready ? CONN_VI[S.conn.ticks] ?? S.conn.ticks : 'Đang khởi động'),
    kv('Lệch giờ máy / server', `${(clockSkew() / 1000).toFixed(1)} giây`),
  ].join('');
}

function updateConn() {
  const box = root?.querySelector('[data-conn]');
  if (box) box.innerHTML = connHtml();
}

export function mount(el0) {
  root = el0;
  render();
  on('hello', render);
  // đổi ở nơi khác (tuỳ chọn biểu đồ): cập nhật công tắc tương ứng
  on('prefs', (k) => {
    const box = root.querySelector(`[data-pref="${k}"]`);
    if (box) box.checked = Boolean(prefs[k]);
  });
  on('conn', updateConn);
  on('sse', updateConn);
  root.addEventListener('change', async (e) => {
    const key = e.target.dataset.pref;
    if (!key) return;
    if (key === 'oneClick' && e.target.checked) {
      const ok = await confirmSheet({
        title: 'Bật giao dịch một chạm?',
        body: '<div class="confirm-box"><div>Bấm BÁN/MUA trên biểu đồ sẽ gửi lệnh thị trường <b>ngay</b>, không có bước xác nhận.</div><div class="muted small">Ô lệnh mới cũng bỏ bước xác nhận.</div></div>',
        okText: 'Bật',
        okClass: 'btn-sell',
      });
      if (!ok) {
        e.target.checked = false;
        return;
      }
    }
    setPref(key, e.target.checked);
  });
  root.addEventListener('click', async (e) => {
    const theme = e.target.closest('[data-theme]')?.dataset.theme;
    if (theme && theme !== prefs.theme) {
      setPref('theme', theme);
      emit('theme');
      render();
      return;
    }
    if (e.target.closest('[data-logout]')) {
      if (!(await confirmSheet({ title: 'Đăng xuất?', body: '<div class="muted">Thiết bị này sẽ phải nhập lại mật khẩu.</div>', okText: 'Đăng xuất', okClass: 'btn-sell' }))) return;
      try {
        await postJson('/api/logout', {});
      } catch (err) {
        toast(err.message, 'error');
      }
      closeStream();
      emit('logout');
    }
  });
}

export function show() {
  updateConn();
}

export function appbar() {
  return { title: 'Cài đặt', left: [], right: [] };
}
