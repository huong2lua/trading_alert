// Chi tiết vị thế (đóng / sửa SL/TP / biểu đồ) và lệnh chờ (sửa / huỷ). Cập nhật lãi/lỗ theo tick
import { S, on, emit, tickOf, infoOf, rateOf, positionProfit, canTrade } from '../store.js';
import { trade } from '../api.js';
import { openSheet, confirmSheet } from './sheet.js';
import { stepper } from './stepper.js';
import { toast } from './toast.js';
import { showTradeResult } from './result.js';
import { priceStep, openOrderSheet, SLTP_FIELDS } from './order-sheet.js';
import { esc, el, money, signed, plClass, fmtPrice, fmtDateTime, sideVi, typeVi } from '../format.js';
import { volumeError, stopsError, pendingPriceError, closePriceOf, profit, fmtVolume, roundTo } from '../calc.js';

const findPos = (id) => S.positions.find((p) => p.id === id) ?? null;
const findOrder = (id) => S.orders.find((o) => o.id === id) ?? null;
const ccy = () => S.acct?.currency ?? '';

async function run(action, params, sheet) {
  try {
    const res = await trade(action, params);
    if (showTradeResult(res) && !res.dryRun) sheet?.close();
    return res;
  } catch (err) {
    toast(err.message, 'error', 8000);
    return null;
  }
}

// ===== Chi tiết vị thế =====
export function openPositionSheet(id) {
  const p0 = findPos(id);
  if (!p0) return;
  const inf = infoOf(p0.instrument);
  const d = inf?.digits ?? 5;
  const body = el(`<div style="display:flex;flex-direction:column;gap:12px">
    <div class="order-head"><div><div class="pos-title">${esc(p0.instrument)}, <span class="side ${p0.side}">${sideVi(p0.side)} ${fmtVolume(p0.volume, inf)}</span></div><div class="muted small" data-px></div></div><div class="appbar-pl" data-pl></div></div>
    <div class="list" style="border-radius:10px;overflow:hidden;padding:6px 0">
      <div class="kv"><span>Giá mở</span><span>${fmtPrice(p0.openPrice, d)}</span></div>
      <div class="kv"><span>Thời gian mở</span><span>${fmtDateTime(p0.time)}</span></div>
      <div class="kv"><span>Cắt lỗ (SL)</span><span data-sl></span></div>
      <div class="kv"><span>Chốt lời (TP)</span><span data-tp></span></div>
      <div class="kv"><span>Swap</span><span data-swap></span></div>
      <div class="kv"><span>Phí</span><span data-comm></span></div>
      <div class="kv"><span>Mã vị thế</span><span>#${esc(p0.id)}</span></div>
    </div>
    <div class="grid2">
      <button type="button" class="btn" data-act="close">Đóng vị thế</button>
      <button type="button" class="btn" data-act="modify">Sửa SL/TP</button>
      <button type="button" class="btn" data-act="chart">Biểu đồ</button>
      <button type="button" class="btn" data-act="new">Lệnh mới</button>
    </div>
  </div>`);
  const sheet = openSheet({ title: 'Vị thế', sub: `${p0.instrument} #${p0.id}`, body });
  const $ = (s) => body.querySelector(s);
  function update() {
    const p = findPos(id);
    if (!p) {
      sheet.close();
      return;
    }
    const t = tickOf(p.instrument);
    const pl = positionProfit(p);
    $('[data-pl]').className = `appbar-pl ${plClass(pl)}`;
    $('[data-pl]').textContent = pl == null ? '—' : `${signed(pl)} ${ccy()}`;
    $('[data-px]').textContent = t ? `${fmtPrice(p.openPrice, d)} → ${fmtPrice(closePriceOf(p.side, t), d)}` : '';
    $('[data-sl]').textContent = p.sl != null ? fmtPrice(p.sl, d) : '—';
    $('[data-tp]').textContent = p.tp != null ? fmtPrice(p.tp, d) : '—';
    $('[data-swap]').textContent = money(p.swap);
    $('[data-comm]').textContent = money(p.commission);
  }
  body.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    const p = findPos(id);
    if (!act || !p) return;
    if (act === 'close') openCloseSheet(id);
    else if (act === 'modify') openModifySheet(id);
    else if (act === 'new') openOrderSheet({ instrument: p.instrument });
    else if (act === 'chart') emit('navigate', { tab: 'chart', symbol: p.instrument });
  });
  sheet.onCleanup(on('ticks', (list) => list.includes(p0.instrument) && update()));
  sheet.onCleanup(on('state', update));
  update();
}

// ===== Đóng vị thế (hết hoặc một phần) =====
export function openCloseSheet(id) {
  const p0 = findPos(id);
  if (!p0) return;
  const inf = infoOf(p0.instrument);
  const body = el(`<div style="display:flex;flex-direction:column;gap:12px">
    <div class="field"><span>Khối lượng đóng</span><div data-vol></div><div class="form-hint" data-hint></div></div>
    <details data-adv ${inf.instant ? '' : 'hidden'}><summary>Nâng cao</summary><div class="field" style="margin-top:8px"><span>Độ trượt giá tối đa (point)</span><div data-dev></div></div></details>
    <div class="form-error" data-err></div>
    <button type="button" class="btn btn-block" data-close style="min-height:54px"></button>
  </div>`);
  const sheet = openSheet({ title: 'Đóng vị thế', sub: `${p0.instrument}, ${sideVi(p0.side)} ${fmtVolume(p0.volume, inf)} #${p0.id}`, body });
  const $ = (s) => body.querySelector(s);
  let busy = false;
  const volS = stepper({ value: p0.volume, step: inf.volStep, digits: inf.volDecimals, min: inf.volMin, label: 'khối lượng đóng', onChange: update });
  const devS = stepper({ value: S.deviation ?? 300, step: 10, digits: 0, min: 0, label: 'độ trượt' });
  $('[data-vol]').append(volS.el);
  $('[data-dev]').append(devS.el);

  function check(p) {
    const v = volS.get();
    if (v == null || Number.isNaN(v)) return 'Nhập khối lượng';
    if (v > p.volume + 1e-9) return `Tối đa ${fmtVolume(p.volume, inf)}`;
    const e = volumeError(v, inf);
    if (e) return e;
    const rest = roundTo(p.volume - v, inf.volDecimals);
    if (rest > 1e-9 && rest < inf.volMin - 1e-9) return `Phần còn lại ${fmtVolume(rest, inf)} nhỏ hơn lot tối thiểu ${fmtVolume(inf.volMin, inf)}`;
    return null;
  }
  function update() {
    const p = findPos(id);
    if (!p) {
      sheet.close();
      return;
    }
    const v = volS.get();
    const err = check(p) ?? (canTrade() ? null : 'Mất kết nối, chưa đóng được');
    const t = tickOf(p.instrument);
    const pl = t && Number.isFinite(v) ? profit(p.side, v, p.openPrice, closePriceOf(p.side, t), inf, rateOf(p.instrument)) : null;
    const rest = Number.isFinite(v) ? roundTo(p.volume - v, inf.volDecimals) : null;
    $('[data-hint]').textContent = rest > 1e-9 ? `Còn lại ${fmtVolume(rest, inf)} lot` : 'Đóng toàn bộ';
    $('[data-err]').textContent = err ?? '';
    const b = $('[data-close]');
    b.className = `btn btn-block ${pl == null ? 'btn-primary' : pl >= 0 ? 'btn-buy' : 'btn-sell'}`;
    b.textContent = pl == null ? 'Đóng vị thế' : `Đóng với lãi/lỗ ${signed(pl)} ${ccy()}`;
    b.disabled = busy || Boolean(err);
  }
  $('[data-close]').addEventListener('click', async () => {
    const p = findPos(id);
    if (!p || check(p) || busy) return;
    busy = true;
    update();
    const v = volS.get();
    const params = { positionId: id };
    if (Math.abs(v - p.volume) > 1e-9) params.volume = v;
    if (inf.instant) params.deviation = devS.get() ?? S.deviation;
    await run('close', params, sheet);
    busy = false;
    update();
  });
  sheet.onCleanup(on('ticks', (list) => list.includes(p0.instrument) && update()));
  sheet.onCleanup(on('state', update));
  sheet.onCleanup(on('sse', update));
  update();
}

// ===== Sửa SL/TP vị thế =====
export function openModifySheet(id) {
  const p0 = findPos(id);
  if (!p0) return;
  const inf = infoOf(p0.instrument);
  const t0 = tickOf(p0.instrument);
  const step = priceStep(inf, t0?.bid ?? p0.openPrice);
  const body = el(`<div style="display:flex;flex-direction:column;gap:12px">
    <div class="muted small" data-px></div>
    ${SLTP_FIELDS}
    <div class="form-error" data-err></div>
    <button type="button" class="btn btn-primary btn-block" data-save>Sửa</button>
  </div>`);
  const sheet = openSheet({ title: 'Sửa SL/TP', sub: `${p0.instrument}, ${sideVi(p0.side)} ${fmtVolume(p0.volume, inf)} #${p0.id}`, body });
  const $ = (s) => body.querySelector(s);
  let busy = false;
  const base = () => {
    const t = tickOf(p0.instrument);
    return t ? closePriceOf(p0.side, t) : p0.openPrice;
  };
  const slS = stepper({ value: p0.sl, step, digits: inf.digits, clearable: true, placeholder: 'Không đặt', label: 'SL', base, onChange: update });
  const tpS = stepper({ value: p0.tp, step, digits: inf.digits, clearable: true, placeholder: 'Không đặt', label: 'TP', base, onChange: update });
  $('[data-sl]').append(slS.el);
  $('[data-tp]').append(tpS.el);

  function update() {
    const p = findPos(id);
    if (!p) {
      sheet.close();
      return;
    }
    const t = tickOf(p.instrument);
    const sl = slS.get();
    const tp = tpS.get();
    const rate = rateOf(p.instrument);
    let err = Number.isNaN(sl) ? 'SL không hợp lệ' : Number.isNaN(tp) ? 'TP không hợp lệ' : null;
    if (!err && t) err = stopsError(p.side, closePriceOf(p.side, t), sl, tp, inf.digits);
    const same = (a, b) => (a == null && b == null) || (a != null && b != null && Math.abs(a - b) < 1e-9);
    if (!err && same(sl, p.sl) && same(tp, p.tp)) err = 'Chưa thay đổi gì';
    if (!err && !canTrade()) err = 'Mất kết nối, chưa sửa được';
    $('[data-px]').textContent = t ? `Giá hiện tại ${fmtPrice(closePriceOf(p.side, t), inf.digits)} · giá mở ${fmtPrice(p.openPrice, inf.digits)}` : '';
    const slEst = Number.isFinite(sl) ? profit(p.side, p.volume, p.openPrice, sl, inf, rate) : null;
    const tpEst = Number.isFinite(tp) ? profit(p.side, p.volume, p.openPrice, tp, inf, rate) : null;
    $('[data-slest]').textContent = slEst != null ? `≈ ${signed(slEst)} ${ccy()}` : '';
    $('[data-tpest]').textContent = tpEst != null ? `≈ ${signed(tpEst)} ${ccy()}` : '';
    $('[data-err]').textContent = err === 'Chưa thay đổi gì' ? '' : err ?? '';
    slS.setInvalid(err && /SL/.test(err));
    tpS.setInvalid(err && /TP/.test(err));
    $('[data-save]').disabled = busy || Boolean(err);
  }
  $('[data-save]').addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    update();
    await run('sltp', { positionId: id, sl: slS.get() ?? null, tp: tpS.get() ?? null }, sheet);
    busy = false;
    update();
  });
  sheet.onCleanup(on('ticks', (list) => list.includes(p0.instrument) && update()));
  sheet.onCleanup(on('state', update));
  update();
}

// ===== Lệnh chờ: sửa giá/SL/TP hoặc huỷ =====
export function openPendingSheet(id) {
  const o0 = findOrder(id);
  if (!o0) return;
  const inf = infoOf(o0.instrument);
  const step = priceStep(inf, o0.price);
  const body = el(`<div style="display:flex;flex-direction:column;gap:12px">
    <div class="muted small" data-px></div>
    <div class="field"><span>Giá đặt</span><div data-price></div></div>
    ${SLTP_FIELDS}
    <div class="form-error" data-err></div>
    <button type="button" class="btn btn-primary btn-block" data-save>Lưu thay đổi</button>
    <button type="button" class="btn btn-ghost btn-danger btn-block" data-cancel>Huỷ lệnh</button>
  </div>`);
  const sheet = openSheet({ title: 'Lệnh chờ', sub: `${o0.instrument}, ${typeVi(o0.type, o0.side)} ${fmtVolume(o0.volume, inf)} #${o0.id}`, body });
  const $ = (s) => body.querySelector(s);
  let busy = false;
  const priceS = stepper({ value: o0.price, step, digits: inf.digits, label: 'giá đặt', onChange: update });
  const base = () => priceS.get() || o0.price;
  const slS = stepper({ value: o0.sl, step, digits: inf.digits, clearable: true, placeholder: 'Không đặt', label: 'SL', base, onChange: update });
  const tpS = stepper({ value: o0.tp, step, digits: inf.digits, clearable: true, placeholder: 'Không đặt', label: 'TP', base, onChange: update });
  $('[data-price]').append(priceS.el);
  $('[data-sl]').append(slS.el);
  $('[data-tp]').append(tpS.el);
  const same = (a, b) => (a == null && b == null) || (a != null && b != null && Math.abs(a - b) < 1e-9);

  function changes(o) {
    const price = priceS.get();
    const sl = slS.get();
    const tp = tpS.get();
    const out = {};
    if (!same(price, o.price)) out.price = price;
    if (!same(sl, o.sl)) out.sl = sl ?? null;
    if (!same(tp, o.tp)) out.tp = tp ?? null;
    return out;
  }
  function update() {
    const o = findOrder(id);
    if (!o) {
      sheet.close();
      return;
    }
    const t = tickOf(o.instrument);
    const price = priceS.get();
    const sl = slS.get();
    const tp = tpS.get();
    let err = [price, sl, tp].some(Number.isNaN) ? 'Giá không hợp lệ' : price == null ? 'Nhập giá đặt' : null;
    if (!err && !same(price, o.price)) err = pendingPriceError(o.type, o.side, price, t, inf.digits);
    if (!err) err = stopsError(o.side, price, sl, tp, inf.digits);
    const ch = changes(o);
    if (!err && !Object.keys(ch).length) err = 'Chưa thay đổi gì';
    if (!err && !canTrade()) err = 'Mất kết nối, chưa sửa được';
    const rate = rateOf(o.instrument);
    $('[data-px]').textContent = t ? `Bid ${fmtPrice(t.bid, inf.digits)} · Ask ${fmtPrice(t.ask, inf.digits)}` : '';
    const slEst = Number.isFinite(sl) && Number.isFinite(price) ? profit(o.side, o.volume, price, sl, inf, rate) : null;
    const tpEst = Number.isFinite(tp) && Number.isFinite(price) ? profit(o.side, o.volume, price, tp, inf, rate) : null;
    $('[data-slest]').textContent = slEst != null ? `≈ ${signed(slEst)} ${ccy()}` : '';
    $('[data-tpest]').textContent = tpEst != null ? `≈ ${signed(tpEst)} ${ccy()}` : '';
    $('[data-err]').textContent = err === 'Chưa thay đổi gì' ? '' : err ?? '';
    $('[data-save]').disabled = busy || Boolean(err);
    $('[data-cancel]').disabled = busy || !canTrade();
  }
  $('[data-save]').addEventListener('click', async () => {
    const o = findOrder(id);
    if (!o || busy) return;
    busy = true;
    update();
    await run('modify-order', { orderId: id, ...changes(o) }, sheet);
    busy = false;
    update();
  });
  $('[data-cancel]').addEventListener('click', async () => {
    const o = findOrder(id);
    if (!o || busy) return;
    const ok = await confirmSheet({
      title: 'Huỷ lệnh chờ',
      body: `<div class="confirm-box"><div class="big">${esc(o.instrument)}, ${typeVi(o.type, o.side)} ${fmtVolume(o.volume, inf)}</div><div>Giá đặt ${fmtPrice(o.price, inf.digits)}</div></div>`,
      okText: 'Huỷ lệnh',
      okClass: 'btn-sell',
      cancelText: 'Giữ lại',
    });
    if (!ok) return;
    busy = true;
    update();
    await run('cancel-order', { orderId: id }, sheet);
    busy = false;
    update();
  });
  sheet.onCleanup(on('ticks', (list) => list.includes(o0.instrument) && update()));
  sheet.onCleanup(on('state', update));
  update();
}
