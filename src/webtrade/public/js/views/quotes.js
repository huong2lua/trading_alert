// Tab Báo giá: Bid/Ask (xanh khi tăng, đỏ khi giảm), giờ tick, chênh lệch, Thấp/Cao trong ngày; thêm/xoá/sắp xếp mã
import { S, on, emit, tickOf, infoOf } from '../store.js';
import { getJson, postJson } from '../api.js';
import { esc, el, priceHtml, fmtTime, fmtPrice } from '../format.js';
import { sessionOpen, pointOf } from '../calc.js';
import { ICONS } from '../icons.js';
import { actionSheet, openSheet } from '../ui/sheet.js';
import { toast } from '../ui/toast.js';
import { openOrderSheet } from '../ui/order-sheet.js';
import { openSpecSheet } from '../ui/spec-sheet.js';

let root = null;
let editing = false;
let allNames = null;

const dirCls = (t) => (!t ? 'flat' : t.dir > 0 ? 'up' : t.dir < 0 ? 'down' : 'flat');

function meta(i) {
  const t = tickOf(i);
  const info = infoOf(i);
  if (info && sessionOpen(info) === false) return '<span class="q-closed">Đóng cửa</span>';
  if (!t || !info) return 'Chưa có giá';
  const spread = Math.round((t.ask - t.bid) / pointOf(info));
  return `${fmtTime(t.time)} · ${spread}`;
}

function rowHtml(i) {
  const t = tickOf(i);
  const d = infoOf(i)?.digits ?? 5;
  const right = editing
    ? `<div class="q-edit" style="grid-column:span 2;justify-self:end">
        <button type="button" class="icon-btn" data-move="-1" aria-label="Lên">${ICONS.up}</button>
        <button type="button" class="icon-btn" data-move="1" aria-label="Xuống">${ICONS.down}</button>
        <button type="button" class="icon-btn" data-del aria-label="Xoá" style="color:var(--sell)">${ICONS.trash}</button>
      </div>`
    : `<div class="q-px"><div class="px ${dirCls(t)}" data-bid>${priceHtml(t?.bid, d)}</div><div class="q-hl" data-low>Thấp: ${fmtPrice(t?.low, d)}</div></div>
       <div class="q-px"><div class="px ${dirCls(t)}" data-ask>${priceHtml(t?.ask, d)}</div><div class="q-hl" data-high>Cao: ${fmtPrice(t?.high, d)}</div></div>`;
  return `<div class="q-row" data-i="${esc(i)}" role="button" tabindex="0">
    <div style="min-width:0"><div class="q-sym">${esc(i)}</div><div class="q-meta" data-meta>${meta(i)}</div></div>
    ${right}
  </div>`;
}

function render() {
  if (!root) return;
  if (!S.watchlist.length) {
    root.innerHTML = '<div class="empty">Chưa có mã nào. Bấm + để thêm.</div>';
    return;
  }
  root.innerHTML = `<div class="list">${S.watchlist.map(rowHtml).join('')}</div>`;
}

function updateTicks(list) {
  if (!root || editing) return;
  for (const i of list) {
    const row = root.querySelector(`.q-row[data-i="${CSS.escape(i)}"]`);
    if (!row) continue;
    const t = tickOf(i);
    const d = infoOf(i)?.digits ?? 5;
    const cls = `px ${dirCls(t)}`;
    const bid = row.querySelector('[data-bid]');
    const ask = row.querySelector('[data-ask]');
    bid.className = cls;
    ask.className = cls;
    bid.innerHTML = priceHtml(t.bid, d);
    ask.innerHTML = priceHtml(t.ask, d);
    row.querySelector('[data-low]').textContent = `Thấp: ${fmtPrice(t.low, d)}`;
    row.querySelector('[data-high]').textContent = `Cao: ${fmtPrice(t.high, d)}`;
    row.querySelector('[data-meta]').innerHTML = meta(i);
  }
}

async function saveWatchlist(list) {
  try {
    const r = await postJson('/api/watchlist', { list });
    S.watchlist = r.watchlist;
    emit('watchlist');
    return true;
  } catch (err) {
    toast(err.message, 'error');
    return false;
  }
}

function rowMenu(i) {
  const info = infoOf(i);
  actionSheet({
    title: i,
    sub: info?.description ?? '',
    items: [
      { label: 'Lệnh mới', icon: 'order', onClick: () => openOrderSheet({ instrument: i }) },
      { label: 'Biểu đồ', icon: 'chart', onClick: () => emit('navigate', { tab: 'chart', symbol: i }) },
      { label: 'Thông số mã', icon: 'info', onClick: () => openSpecSheet(i) },
      { label: 'Xoá khỏi danh sách', icon: 'trash', danger: true, onClick: () => saveWatchlist(S.watchlist.filter((x) => x !== i)) },
    ],
  });
}

async function openAddSheet() {
  const body = el(`<div>
    <div class="search"><input class="input" type="search" placeholder="Tìm mã, vd XAU, EUR" autocomplete="off" autocapitalize="characters" enterkeyhint="search"></div>
    <div data-list><div class="empty">Đang tải danh sách mã…</div></div>
  </div>`);
  const sheet = openSheet({ title: 'Thêm mã', body, full: true, flush: true });
  const input = body.querySelector('input');
  const listEl = body.querySelector('[data-list]');
  try {
    allNames ??= (await getJson('/api/instruments')).instruments;
  } catch (err) {
    listEl.innerHTML = `<div class="empty">${esc(err.message)}</div>`;
    return;
  }
  const draw = () => {
    const q = input.value.trim().toUpperCase();
    const names = allNames.filter((n) => !q || n.toUpperCase().includes(q)).slice(0, 200);
    // mã đã có vẫn hiện (đánh dấu ✓), để vừa thêm xong không bị báo "không có mã phù hợp"
    listEl.innerHTML = names.length
      ? names.map((n) => (S.watchlist.includes(n)
        ? `<div class="menu-item added">${ICONS.check}<span>${esc(n)}</span><span class="muted small" style="margin-left:auto">Đã có</span></div>`
        : `<button type="button" class="menu-item" data-add="${esc(n)}">${ICONS.plus}<span>${esc(n)}</span></button>`)).join('')
      : '<div class="empty">Không có mã phù hợp</div>';
  };
  input.addEventListener('input', draw);
  listEl.addEventListener('click', async (e) => {
    const n = e.target.closest('[data-add]')?.dataset.add;
    if (!n) return;
    if (await saveWatchlist([...S.watchlist, n])) {
      toast(`Đã thêm ${n}`, 'ok', 2000);
      draw();
    }
  });
  draw();
  setTimeout(() => input.focus(), 250);
  return sheet;
}

export function mount(el0) {
  root = el0;
  render();
  on('hello', render);
  on('watchlist', render);
  on('info', render);
  on('ticks', updateTicks);
  setInterval(() => !editing && render(), 60_000); // trạng thái phiên đổi theo giờ
  root.addEventListener('click', (e) => {
    const row = e.target.closest('.q-row');
    if (!row) return;
    const i = row.dataset.i;
    if (editing) {
      const idx = S.watchlist.indexOf(i);
      if (e.target.closest('[data-del]')) saveWatchlist(S.watchlist.filter((x) => x !== i));
      const mv = e.target.closest('[data-move]');
      if (mv) {
        const j = idx + Number(mv.dataset.move);
        if (j < 0 || j >= S.watchlist.length) return;
        const list = [...S.watchlist];
        [list[idx], list[j]] = [list[j], list[idx]];
        saveWatchlist(list);
      }
      return;
    }
    rowMenu(i);
  });
}

export function appbar() {
  const edit = el(`<button type="button" class="icon-btn${editing ? ' text' : ''}" aria-label="${editing ? 'Xong' : 'Sửa danh sách'}">${editing ? 'Xong' : ICONS.edit}</button>`);
  edit.addEventListener('click', () => {
    editing = !editing;
    render();
    emit('appbar');
  });
  const add = el(`<button type="button" class="icon-btn" aria-label="Thêm mã">${ICONS.plus}</button>`);
  add.addEventListener('click', openAddSheet);
  return { title: 'Báo giá', left: [edit], right: [add] };
}

export function hide() {
  if (editing) {
    editing = false;
    render();
  }
}
