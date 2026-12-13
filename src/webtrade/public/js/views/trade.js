// Tab Giao dịch: tài khoản (số dư, vốn, ký quỹ), vị thế + lệnh chờ, tổng lãi/lỗ thả nổi trên thanh trên cùng
import { S, on, tickOf, infoOf, positionProfit, totalProfit, canTrade } from '../store.js';
import { trade } from '../api.js';
import { esc, el, money, signed, plClass, fmtPrice, sideVi, typeVi } from '../format.js';
import { closePriceOf, openPriceOf, fmtVolume } from '../calc.js';
import { ICONS } from '../icons.js';
import { actionSheet, confirmSheet } from '../ui/sheet.js';
import { toast } from '../ui/toast.js';
import { showTradeResult } from '../ui/result.js';
import { openOrderSheet } from '../ui/order-sheet.js';
import { openPositionSheet, openPendingSheet } from '../ui/position-sheet.js';

let root = null;
let titleEl = null;
const ccy = () => S.acct?.currency ?? S.account?.currency ?? '';

function acctHtml() {
  const a = S.acct;
  if (!a) return '<div class="acct"><div class="kv"><span>Đang tải tài khoản…</span><span></span></div></div>';
  const free = a.equity - a.margin;
  const level = a.margin > 0 ? (a.equity / a.margin) * 100 : null;
  return `<div class="acct">
    <div class="kv"><span>Số dư</span><span>${money(a.balance)}</span></div>
    <div class="kv"><span>Vốn</span><span>${money(a.equity)}</span></div>
    <div class="kv"><span>Ký quỹ</span><span>${money(a.margin)}</span></div>
    <div class="kv"><span>Ký quỹ tự do</span><span>${money(free)}</span></div>
    <div class="kv"><span>Mức ký quỹ (%)</span><span>${level == null ? '—' : money(level)}</span></div>
  </div>`;
}

function posHtml(p) {
  const info = infoOf(p.instrument);
  const d = info?.digits ?? 5;
  const t = tickOf(p.instrument);
  const pl = positionProfit(p);
  return `<div class="pos-row" data-pos="${esc(p.id)}" role="button" tabindex="0">
    <div class="pos-title">${esc(p.instrument)}, <span class="side ${p.side}">${sideVi(p.side)} ${fmtVolume(p.volume, info ?? { volDecimals: 2 })}</span></div>
    <div class="pos-pl ${plClass(pl)}" data-pl>${pl == null ? '—' : money(pl)}</div>
    <div class="pos-sub" data-px>${fmtPrice(p.openPrice, d)} → ${t ? fmtPrice(closePriceOf(p.side, t), d) : '—'}</div>
  </div>`;
}

function orderHtml(o) {
  const info = infoOf(o.instrument);
  const d = info?.digits ?? 5;
  const t = tickOf(o.instrument);
  return `<div class="pos-row" data-order="${esc(o.id)}" role="button" tabindex="0">
    <div class="pos-title">${esc(o.instrument)}, <span class="side ${o.side}">${typeVi(o.type, o.side)} ${fmtVolume(o.volume, info ?? { volDecimals: 2 })}</span></div>
    <div class="pos-pl muted" style="font-size:13px;font-weight:500">đang chờ</div>
    <div class="pos-sub" data-px>${fmtPrice(o.price, d)} / ${t ? fmtPrice(openPriceOf(o.side, t), d) : '—'}</div>
  </div>`;
}

function render() {
  if (!root) return;
  const pos = S.positions;
  const ords = S.orders;
  root.innerHTML = `${acctHtml()}
    <div class="section-title">Vị thế <span class="muted">${pos.length || ''}</span></div>
    ${pos.length ? `<div class="list">${pos.map(posHtml).join('')}</div>` : '<div class="empty">Không có vị thế nào</div>'}
    <div class="section-title">Lệnh chờ <span class="muted">${ords.length || ''}</span></div>
    ${ords.length ? `<div class="list">${ords.map(orderHtml).join('')}</div>` : '<div class="empty">Không có lệnh chờ</div>'}
    <div style="height:24px"></div>`;
  updateTitle();
}

function updateTicks(list) {
  if (!root) return;
  for (const p of S.positions) {
    if (!list.includes(p.instrument)) continue;
    const row = root.querySelector(`[data-pos="${CSS.escape(p.id)}"]`);
    if (!row) continue;
    const d = infoOf(p.instrument)?.digits ?? 5;
    const pl = positionProfit(p);
    const plEl = row.querySelector('[data-pl]');
    plEl.className = `pos-pl ${plClass(pl)}`;
    plEl.textContent = pl == null ? '—' : money(pl);
    row.querySelector('[data-px]').textContent = `${fmtPrice(p.openPrice, d)} → ${fmtPrice(closePriceOf(p.side, tickOf(p.instrument)), d)}`;
  }
  for (const o of S.orders) {
    if (!list.includes(o.instrument)) continue;
    const row = root.querySelector(`[data-order="${CSS.escape(o.id)}"]`);
    if (!row) continue;
    const d = infoOf(o.instrument)?.digits ?? 5;
    row.querySelector('[data-px]').textContent = `${fmtPrice(o.price, d)} / ${fmtPrice(openPriceOf(o.side, tickOf(o.instrument)), d)}`;
  }
  updateTitle();
}

function updateTitle() {
  if (!titleEl) return;
  if (!S.positions.length) {
    titleEl.className = '';
    titleEl.textContent = 'Giao dịch';
    return;
  }
  const total = totalProfit();
  titleEl.className = `appbar-pl ${plClass(total)}`;
  titleEl.textContent = total == null ? 'Giao dịch' : `${signed(total)} ${ccy()}`;
}

async function bulk(action, title, text, okText) {
  const ok = await confirmSheet({ title, body: `<div class="confirm-box">${text}</div>`, okText, okClass: 'btn-sell' });
  if (!ok) return;
  try {
    const params = action === 'close-all' ? { deviation: S.deviation } : {};
    showTradeResult(await trade(action, params));
  } catch (err) {
    toast(err.message, 'error', 8000);
  }
}

function menu() {
  const nPos = S.positions.length;
  const nOrd = S.orders.length;
  actionSheet({
    title: 'Thao tác',
    items: [
      { label: 'Lệnh mới', icon: 'order', onClick: () => openOrderSheet() },
      {
        label: `Đóng tất cả vị thế (${nPos})`,
        icon: 'close',
        danger: true,
        onClick: () => (nPos ? bulk('close-all', 'Đóng tất cả vị thế', `Đóng <b>${nPos}</b> vị thế theo giá thị trường?<div class="muted small">Tổng lãi/lỗ hiện tại: ${signed(totalProfit())} ${ccy()}</div>`, 'Đóng tất cả') : toast('Không có vị thế nào', 'warn')),
      },
      {
        label: `Huỷ tất cả lệnh chờ (${nOrd})`,
        icon: 'trash',
        danger: true,
        onClick: () => (nOrd ? bulk('cancel-all', 'Huỷ tất cả lệnh chờ', `Huỷ <b>${nOrd}</b> lệnh chờ?`, 'Huỷ tất cả') : toast('Không có lệnh chờ', 'warn')),
      },
    ],
  });
}

export function mount(el0) {
  root = el0;
  render();
  on('hello', render);
  on('state', render);
  on('account', () => {
    const box = root.querySelector('.acct');
    if (box) box.outerHTML = acctHtml();
  });
  on('info', render);
  on('ticks', updateTicks);
  root.addEventListener('click', (e) => {
    const p = e.target.closest('[data-pos]');
    if (p) return openPositionSheet(p.dataset.pos);
    const o = e.target.closest('[data-order]');
    if (o) openPendingSheet(o.dataset.order);
  });
}

export function appbar() {
  titleEl = document.createElement('span');
  updateTitle();
  const add = el(`<button type="button" class="icon-btn" aria-label="Lệnh mới">${ICONS.plus}</button>`);
  add.addEventListener('click', () => (canTrade() ? openOrderSheet() : toast('Mất kết nối, chưa đặt lệnh được', 'warn')));
  const more = el(`<button type="button" class="icon-btn" aria-label="Thao tác khác">${ICONS.more}</button>`);
  more.addEventListener('click', menu);
  return { title: titleEl, left: [add], right: [more] };
}
