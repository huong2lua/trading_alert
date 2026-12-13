// Tab Lịch sử: Vị thế (ghép deal mở + đóng theo position_id) · Lệnh · Giao dịch, chọn kỳ, tổng kết
import { S, on, infoOf } from '../store.js';
import { getJson } from '../api.js';
import { esc, el, money, signed, plClass, fmtPrice, fmtDateTime, sideVi, typeVi } from '../format.js';

const PERIODS = [
  ['today', 'Hôm nay'],
  ['week', 'Tuần này'],
  ['month', 'Tháng này'],
  ['3m', '3 tháng'],
  ['custom', 'Tuỳ chọn'],
];
const MODES = [
  ['positions', 'Vị thế'],
  ['orders', 'Lệnh'],
  ['deals', 'Giao dịch'],
];
const DAY = 86_400_000;
const LOOKBACK_MS = 30 * DAY; // vị thế đóng trong kỳ có thể mở từ trước kỳ: lấy lùi thêm để tìm deal mở
const DEAL_VI = { balance: 'Số dư', swap_fee: 'Phí swap', admin_fee: 'Phí quản lý', dividend: 'Cổ tức', null_compensation: 'Bù số dư âm', exness_dollar: 'Điểm thưởng' };
const STATE_VI = { filled: 'Đã khớp', cancelled: 'Đã huỷ', rejected: 'Bị từ chối' };

let root = null;
let period = 'today';
let mode = 'positions';
let custom = null; // { from, to } (ms)
let seq = 0;
let loaded = false;

const pad = (n) => String(n).padStart(2, '0');
const dateInput = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const ccy = () => S.acct?.currency ?? S.account?.currency ?? '';
const decimals = (i) => infoOf(i)?.digits ?? 5;

function range() {
  const now = new Date();
  const sod = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (period === 'today') return [sod, Date.now()];
  if (period === 'week') return [sod - ((now.getDay() + 6) % 7) * DAY, Date.now()];
  if (period === 'month') return [new Date(now.getFullYear(), now.getMonth(), 1).getTime(), Date.now()];
  if (period === '3m') return [sod - 90 * DAY, Date.now()];
  return [custom?.from ?? sod - 7 * DAY, custom?.to ?? Date.now()];
}

function controls() {
  const [from, to] = range();
  return `<div class="seg" data-modes>${MODES.map(([k, v]) => `<button type="button" data-mode="${k}" class="${k === mode ? 'active' : ''}">${v}</button>`).join('')}</div>
    <div class="chips" data-periods>${PERIODS.map(([k, v]) => `<button type="button" class="chip${k === period ? ' active' : ''}" data-period="${k}">${v}</button>`).join('')}</div>
    ${period === 'custom' ? `<div class="range"><input type="date" data-from value="${dateInput(from)}"><span class="muted">→</span><input type="date" data-to value="${dateInput(to - 1)}"></div>` : ''}`;
}

// Ghép deal theo vị thế; chỉ lấy vị thế có deal đóng nằm trong kỳ
function buildPositions(deals, from, to) {
  const by = new Map();
  for (const d of deals) {
    if (!d.positionId || (d.type !== 'open' && d.type !== 'close')) continue;
    if (!by.has(d.positionId)) by.set(d.positionId, { open: null, closes: [] });
    const g = by.get(d.positionId);
    if (d.type === 'open') g.open = d;
    else if (d.time >= from && d.time < to) g.closes.push(d);
  }
  const out = [];
  for (const [id, g] of by) {
    if (!g.closes.length) continue;
    const vol = g.closes.reduce((s, d) => s + (d.volume ?? 0), 0);
    const closePrice = g.closes.reduce((s, d) => s + (d.price ?? 0) * (d.volume ?? 0), 0) / (vol || 1);
    const last = g.closes.reduce((a, b) => (b.time > a.time ? b : a));
    out.push({
      id,
      instrument: g.open?.instrument ?? last.instrument,
      side: g.open?.side ?? (last.side === 'buy' ? 'sell' : 'buy'),
      volume: vol,
      openPrice: g.open?.price ?? null,
      openTime: g.open?.time ?? null,
      closePrice,
      closeTime: last.time,
      profit: g.closes.reduce((s, d) => s + (d.profit ?? 0), 0),
      commission: g.closes.reduce((s, d) => s + (d.commission ?? 0), 0) + (g.open?.commission ?? 0),
    });
  }
  return out.sort((a, b) => b.closeTime - a.closeTime);
}

function summary(deals, from, to) {
  const inRange = deals.filter((d) => d.time >= from && d.time < to);
  const sum = (f) => inRange.filter(f).reduce((s, d) => s + (d.profit ?? 0), 0);
  const profit = sum((d) => d.type === 'close');
  const deposit = sum((d) => d.type === 'balance' && d.profit > 0);
  const withdraw = sum((d) => d.type === 'balance' && d.profit < 0);
  const swap = sum((d) => d.type === 'swap_fee');
  const fees = inRange.reduce((s, d) => s + (d.commission ?? 0), 0) + sum((d) => d.type === 'admin_fee');
  return `<div class="summary">
    <div class="kv"><span>Lợi nhuận</span><span class="${plClass(profit)}">${money(profit)}</span></div>
    <div class="kv"><span>Nạp tiền</span><span>${money(deposit)}</span></div>
    <div class="kv"><span>Rút tiền</span><span>${money(withdraw)}</span></div>
    <div class="kv"><span>Swap</span><span>${money(swap)}</span></div>
    <div class="kv"><span>Phí</span><span>${money(fees)}</span></div>
    <div class="kv"><span>Số dư hiện tại</span><span>${money(S.acct?.balance)} ${esc(ccy())}</span></div>
  </div>`;
}

function positionsHtml(list) {
  if (!list.length) return '<div class="empty">Không có vị thế nào đóng trong kỳ</div>';
  return `<div class="list">${list.map((p) => {
    const d = decimals(p.instrument);
    return `<div class="h-row">
      <div class="grow"><div class="pos-title">${esc(p.instrument)}, <span class="side ${p.side}">${sideVi(p.side)} ${p.volume.toFixed(2)}</span></div>
      <div class="pos-sub">${p.openPrice != null ? fmtPrice(p.openPrice, d) : '…'} → ${fmtPrice(p.closePrice, d)}</div>
      <div class="pos-sub small">${p.openTime ? fmtDateTime(p.openTime) : '…'} → ${fmtDateTime(p.closeTime)}</div></div>
      <div class="pos-pl ${plClass(p.profit)}">${money(p.profit)}</div>
    </div>`;
  }).join('')}</div>`;
}

function ordersHtml(list) {
  if (!list.length) return '<div class="empty">Không có lệnh nào trong kỳ</div>';
  return `<div class="list">${[...list].sort((a, b) => (b.doneTime ?? 0) - (a.doneTime ?? 0)).map((o) => {
    const d = decimals(o.instrument);
    const kind = o.type === 'sltp' ? `SL/TP${o.reason === 'sl' ? ' (chạm SL)' : o.reason === 'tp' ? ' (chạm TP)' : ''}` : o.type === 'market' ? sideVi(o.side) : typeVi(o.type, o.side);
    return `<div class="h-row">
      <div class="grow"><div class="pos-title">${esc(o.instrument ?? '—')}, <span class="side ${o.side ?? ''}">${esc(kind)} ${o.volume != null ? o.volume.toFixed(2) : ''}</span></div>
      <div class="pos-sub">${o.price != null ? `@ ${fmtPrice(o.price, d)}` : ''}${o.sl != null ? ` · SL ${fmtPrice(o.sl, d)}` : ''}${o.tp != null ? ` · TP ${fmtPrice(o.tp, d)}` : ''}</div>
      <div class="pos-sub small">${fmtDateTime(o.doneTime ?? o.time)}</div></div>
      <div class="pos-sub" style="align-self:center">${STATE_VI[o.state] ?? esc(o.state)}</div>
    </div>`;
  }).join('')}</div>`;
}

function dealsHtml(list) {
  if (!list.length) return '<div class="empty">Không có giao dịch nào trong kỳ</div>';
  return `<div class="list">${[...list].sort((a, b) => b.time - a.time).map((x) => {
    const trading = x.type === 'open' || x.type === 'close';
    const title = trading
      ? `${esc(x.instrument)}, <span class="side ${x.side}">${sideVi(x.side)} ${x.volume?.toFixed(2) ?? ''}</span> <span class="muted small">${x.type === 'open' ? 'mở' : 'đóng'}</span>`
      : esc(x.type === 'balance' ? (x.profit >= 0 ? 'Nạp tiền' : 'Rút tiền') : DEAL_VI[x.type] ?? x.type);
    return `<div class="h-row">
      <div class="grow"><div class="pos-title">${title}</div>
      <div class="pos-sub small">${trading ? `@ ${fmtPrice(x.price, decimals(x.instrument))} · ` : ''}${fmtDateTime(x.time)}</div></div>
      <div class="pos-pl ${plClass(x.profit)}">${x.type === 'open' ? '' : signed(x.profit)}</div>
    </div>`;
  }).join('')}</div>`;
}

async function load() {
  if (!root) return;
  loaded = true;
  const my = ++seq;
  const [from, to] = range();
  root.innerHTML = `${controls()}<div data-out><div class="empty">Đang tải…</div></div>`;
  const out = root.querySelector('[data-out]');
  try {
    const dealsFrom = mode === 'positions' ? from - LOOKBACK_MS : from;
    const dealsP = getJson(`/api/history?kind=deals&from=${dealsFrom}&to=${to}`);
    const ordersP = mode === 'orders' ? getJson(`/api/history?kind=orders&from=${from}&to=${to}`) : null;
    const deals = (await dealsP).items;
    const orders = ordersP ? (await ordersP).items : null;
    if (my !== seq) return;
    const inRange = deals.filter((d) => d.time >= from && d.time < to);
    const listHtml = mode === 'positions' ? positionsHtml(buildPositions(deals, from, to)) : mode === 'orders' ? ordersHtml(orders) : dealsHtml(inRange);
    out.innerHTML = `${summary(deals, from, to)}<div style="height:10px"></div>${listHtml}<div style="height:24px"></div>`;
  } catch (err) {
    if (my === seq) out.innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  }
}

export function mount(el0) {
  root = el0;
  root.addEventListener('click', (e) => {
    const m = e.target.closest('[data-mode]')?.dataset.mode;
    if (m && m !== mode) {
      mode = m;
      return load();
    }
    const p = e.target.closest('[data-period]')?.dataset.period;
    if (p && p !== period) {
      period = p;
      load();
    }
  });
  root.addEventListener('change', (e) => {
    if (!e.target.matches('[data-from], [data-to]')) return;
    const f = root.querySelector('[data-from]').value;
    const t = root.querySelector('[data-to]').value;
    if (!f || !t) return;
    const from = new Date(`${f}T00:00:00`).getTime();
    const to = new Date(`${t}T00:00:00`).getTime() + DAY;
    if (!(from < to)) return;
    custom = { from, to };
    load();
  });
  // có giao dịch mới thì lần mở tab sau tải lại
  on('state', () => {
    loaded = false;
  });
}

export function show() {
  if (!loaded) load();
}

export function appbar() {
  const reload = el(`<button type="button" class="icon-btn" aria-label="Tải lại"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg></button>`);
  reload.addEventListener('click', load);
  return { title: 'Lịch sử', left: [], right: [reload] };
}
