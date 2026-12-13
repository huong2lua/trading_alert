// Ô lệnh mới: thị trường / Limit / Stop, khối lượng theo lot hoặc rủi ro $, SL/TP có ước tính lãi/lỗ, chart tick nhỏ.
// Kiểm tra bằng calc.js (server kiểm lại y hệt)
import { createChart, LineSeries, ColorType, LineStyle } from '/vendor/lightweight-charts.mjs';
import { S, on, tickOf, infoOf, rateOf, prefs, setPref, canTrade, isDry, tickHistory } from '../store.js';
import { trade } from '../api.js';
import { openSheet, confirmSheet, actionSheet } from './sheet.js';
import { stepper } from './stepper.js';
import { toast } from './toast.js';
import { showTradeResult } from './result.js';
import { esc, el, money, signed, fmtPrice, SideVi } from '../format.js';
import {
  volumeError, lotForRisk, stopsError, pendingPriceError, openPriceOf, closePriceOf, profit, pointOf, fmtVolume, sessionOpen,
} from '../calc.js';

const KINDS = {
  market: { label: 'Khớp lệnh thị trường' },
  'buy-limit': { label: 'Mua Limit', side: 'buy', type: 'limit' },
  'sell-limit': { label: 'Bán Limit', side: 'sell', type: 'limit' },
  'buy-stop': { label: 'Mua Stop', side: 'buy', type: 'stop' },
  'sell-stop': { label: 'Bán Stop', side: 'sell', type: 'stop' },
};

// Ô SL/TP mỗi ô 1 hàng (2 cột thì giá bị cắt cụt trên màn hẹp); ước tính lãi/lỗ nằm trên dòng nhãn
export const SLTP_FIELDS = `<div class="field"><div class="field-head"><span>Cắt lỗ (SL)</span><span class="est loss" data-slest></span></div><div data-sl></div></div>
    <div class="field"><div class="field-head"><span>Chốt lời (TP)</span><span class="est profit" data-tpest></span></div><div data-tp></div></div>`;

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// Bước giá cho nút −/+: khoảng 0.005% giá, làm tròn 1/2/5 × 10^k, không nhỏ hơn 10 point
export function priceStep(info, price) {
  const minStep = pointOf(info) * 10;
  if (!(price > 0)) return minStep;
  const raw = price * 0.00005;
  const p = 10 ** Math.floor(Math.log10(raw));
  const nice = [1, 2, 5, 10].map((m) => m * p).find((x) => x >= raw) ?? raw;
  return Math.max(minStep, Number(nice.toPrecision(6)));
}

// Chart tick (Bid/Ask) khoảng 2 phút gần nhất
function tickChart(host) {
  const chart = createChart(host, {
    autoSize: true,
    layout: { background: { type: ColorType.Solid, color: css('--surface-2') }, textColor: css('--muted'), fontSize: 10, attributionLogo: true },
    grid: { vertLines: { visible: false }, horzLines: { color: css('--line') } },
    rightPriceScale: { borderVisible: false },
    timeScale: { visible: false, rightOffset: 2 },
    handleScroll: false,
    handleScale: false,
    crosshair: { vertLine: { visible: false }, horzLine: { visible: false } },
  });
  const bid = chart.addSeries(LineSeries, { color: css('--buy'), lineWidth: 2, priceLineVisible: false, lastValueVisible: true });
  const ask = chart.addSeries(LineSeries, { color: css('--sell'), lineWidth: 1, priceLineVisible: false, lastValueVisible: true, lineStyle: LineStyle.Solid });
  let digits = 2;
  const shift = -new Date().getTimezoneOffset() * 60;
  return {
    load(inst, d) {
      digits = d;
      const fmt = { type: 'price', precision: d, minMove: 10 ** -d };
      bid.applyOptions({ priceFormat: fmt });
      ask.applyOptions({ priceFormat: fmt });
      const bySec = new Map();
      for (const t of tickHistory(inst)) bySec.set(Math.floor(t.t / 1000), t);
      const pts = [...bySec.entries()].sort((a, b) => a[0] - b[0]);
      bid.setData(pts.map(([s, t]) => ({ time: s + shift, value: t.bid })));
      ask.setData(pts.map(([s, t]) => ({ time: s + shift, value: t.ask })));
      chart.timeScale().fitContent();
    },
    push(t) {
      const time = Math.floor(t.time / 1000) + shift;
      try {
        bid.update({ time, value: t.bid });
        ask.update({ time, value: t.ask });
        chart.timeScale().fitContent();
      } catch {
        // tick cũ hơn điểm cuối: bỏ qua
      }
    },
    remove() {
      chart.remove();
    },
    get digits() {
      return digits;
    },
  };
}

// opts: { instrument, side, kind, volume, sl, tp, price }
export function openOrderSheet(opts = {}) {
  let inst = opts.instrument || prefs.chartSymbol || S.watchlist[0];
  if (!inst || !infoOf(inst)) {
    toast('Chưa có thông số mã, thử lại sau giây lát', 'warn');
    return null;
  }
  let kind = opts.kind && KINDS[opts.kind] ? opts.kind : 'market';
  let volMode = prefs.volMode === 'risk' ? 'risk' : 'lot';
  let busy = false;

  const body = el(`<div style="display:flex;flex-direction:column;gap:12px">
    <div class="order-head">
      <button type="button" class="chip sym" data-sym></button>
      <span class="muted small" data-desc style="text-align:right"></span>
    </div>
    <div class="tickchart" data-tc></div>
    <div class="field"><span>Loại lệnh</span><select data-kind>${Object.entries(KINDS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('')}</select></div>
    <div>
      <div class="seg" style="margin:0 0 8px" data-volmode><button type="button" data-m="lot">Lot</button><button type="button" data-m="risk">Rủi ro $</button></div>
      <div data-volbox></div>
      <div class="form-hint" data-volhint></div>
    </div>
    <div class="field" data-pricebox><span>Giá đặt</span><div data-price></div></div>
    ${SLTP_FIELDS}
    <details data-adv><summary>Nâng cao</summary><div class="field" style="margin-top:8px"><span>Độ trượt giá tối đa (point), chỉ dùng với mã khớp tức thì</span><div data-dev></div></div></details>
    <div class="form-error" data-err></div>
    <div data-actions></div>
  </div>`);
  const $ = (s) => body.querySelector(s);
  const sheet = openSheet({ title: 'Lệnh mới', body, full: true });
  const tc = tickChart($('[data-tc]'));
  sheet.onCleanup(() => tc.remove());

  let lotS;
  let riskS;
  let priceS;
  let slS;
  let tpS;
  let devS;

  const info = () => infoOf(inst);
  const k = () => KINDS[kind];
  // Giá bắt đầu cho SL/TP khi ô đang trống mà bấm −/+: lệnh chờ dùng giá đặt, thị trường dùng giá giữa Bid/Ask
  function refPrice() {
    const t = tickOf(inst);
    if (kind !== 'market') return priceS?.get() || (t ? openPriceOf(k().side, t) : null);
    return t ? Number(((t.bid + t.ask) / 2).toFixed(info().digits)) : null;
  }

  function buildInputs() {
    const inf = info();
    const t = tickOf(inst);
    const ref = t ? t.bid : null;
    const step = priceStep(inf, ref);
    const oldSl = slS?.get();
    const oldTp = tpS?.get();
    lotS = stepper({
      value: opts.volume ?? prefs.defLot ?? inf.volMin, step: inf.volStep, digits: inf.volDecimals, min: inf.volMin, label: 'khối lượng', onChange: update,
    });
    riskS = stepper({ value: prefs.defRisk ?? 25, step: 5, digits: 2, min: 0, label: 'rủi ro', onChange: update });
    priceS = stepper({
      value: opts.price ?? null, step, digits: inf.digits, label: 'giá đặt', placeholder: 'Giá', onChange: update,
      base: () => (tickOf(inst) ? openPriceOf(k().side ?? 'buy', tickOf(inst)) : null),
    });
    slS = stepper({ value: opts.sl ?? (Number.isFinite(oldSl) ? oldSl : null), step, digits: inf.digits, label: 'SL', placeholder: 'Không đặt', clearable: true, base: refPrice, onChange: update });
    tpS = stepper({ value: opts.tp ?? (Number.isFinite(oldTp) ? oldTp : null), step, digits: inf.digits, label: 'TP', placeholder: 'Không đặt', clearable: true, base: refPrice, onChange: update });
    devS = stepper({ value: S.deviation ?? 300, step: 10, digits: 0, min: 0, label: 'độ trượt', onChange: update });
    $('[data-price]').replaceChildren(priceS.el);
    $('[data-sl]').replaceChildren(slS.el);
    $('[data-tp]').replaceChildren(tpS.el);
    $('[data-dev]').replaceChildren(devS.el);
    opts.volume = opts.sl = opts.tp = opts.price = undefined; // chỉ dùng lần đầu
  }

  function renderStatic() {
    const inf = info();
    $('[data-sym]').innerHTML = `${esc(inst)} <span class="muted">▾</span>`;
    $('[data-desc]').textContent = inf.description || '';
    const sel = $('[data-kind]');
    for (const o of sel.options) {
      const kk = KINDS[o.value];
      o.disabled = Boolean(kk.type && !inf.orderTypes.includes(kk.type)) || (o.value === 'market' && !inf.orderTypes.includes('market'));
    }
    sel.value = kind;
    $('[data-pricebox]').hidden = kind === 'market';
    $('[data-adv]').hidden = !(kind === 'market' && inf.instant);
    for (const b of $('[data-volmode]').children) b.classList.toggle('active', b.dataset.m === volMode);
    $('[data-volbox]').replaceChildren(volMode === 'risk' ? riskS.el : lotS.el);
    const actions = $('[data-actions]');
    if (kind === 'market') {
      actions.innerHTML = `<div class="btn-row"><button type="button" class="btn btn-sell btn-col" data-side="sell">BÁN<span class="sub" data-px="sell"></span></button><button type="button" class="btn btn-buy btn-col" data-side="buy">MUA<span class="sub" data-px="buy"></span></button></div>`;
    } else {
      actions.innerHTML = `<button type="button" class="btn btn-primary btn-block" data-side="${k().side}">ĐẶT LỆNH ${esc(k().label.toUpperCase())}</button>`;
    }
    tc.load(inst, inf.digits);
  }

  // Tính cho từng chiều có thể đặt: lỗi, lot, ước tính lãi/lỗ tại SL/TP
  function compute() {
    const inf = info();
    const t = tickOf(inst);
    const sl = slS.get();
    const tp = tpS.get();
    const rate = rateOf(inst);
    const sides = kind === 'market' ? ['sell', 'buy'] : [k().side];
    const out = {};
    for (const side of sides) {
      let err = null;
      if (Number.isNaN(sl)) err = 'SL không hợp lệ';
      else if (Number.isNaN(tp)) err = 'TP không hợp lệ';
      let entry = null;
      if (kind === 'market') {
        if (!t) err ??= 'Chưa có giá';
        else entry = openPriceOf(side, t);
      } else {
        entry = priceS.get();
        if (entry == null || Number.isNaN(entry)) err ??= 'Nhập giá đặt';
        else err ??= pendingPriceError(k().type, side, entry, t, inf.digits);
      }
      if (!err && entry != null) {
        const ref = kind === 'market' ? closePriceOf(side, t) : entry;
        err = stopsError(side, ref, sl, tp, inf.digits);
      }
      let volume = null;
      let hint = '';
      if (volMode === 'risk') {
        const risk = riskS.get();
        const dist = sl != null && !Number.isNaN(sl) && entry != null ? Math.abs(entry - sl) : 0;
        const r = lotForRisk(Number.isNaN(risk) ? 0 : risk ?? 0, dist, inf, rate, S.maxVolume);
        if (r.error) err ??= r.error;
        else {
          volume = r.lot;
          hint = `≈ ${fmtVolume(r.lot, inf)} lot · mất ${money(r.actual)} ${S.acct?.currency ?? ''} nếu chạm SL`;
        }
      } else {
        volume = lotS.get();
        const ve = volumeError(volume, inf, S.maxVolume);
        if (ve) err ??= ve;
      }
      const ok = volume != null && entry != null && !Number.isNaN(volume);
      out[side] = {
        err,
        volume,
        hint,
        entry,
        slEst: ok && sl != null && !Number.isNaN(sl) ? profit(side, volume, entry, sl, inf, rate) : null,
        tpEst: ok && tp != null && !Number.isNaN(tp) ? profit(side, volume, entry, tp, inf, rate) : null,
      };
    }
    return out;
  }

  // Thị trường: đoán chiều từ vị trí SL/TP so với giá (SL dưới giá => mua)
  function impliedSide() {
    if (kind !== 'market') return k().side;
    const t = tickOf(inst);
    const sl = slS.get();
    const tp = tpS.get();
    if (!t) return null;
    if (Number.isFinite(sl)) return sl < t.bid ? 'buy' : 'sell';
    if (Number.isFinite(tp)) return tp > t.ask ? 'buy' : 'sell';
    return null;
  }

  function update() {
    const inf = info();
    const t = tickOf(inst);
    const res = compute();
    const side = impliedSide();
    const main = side ? res[side] : null;
    const ccy = S.acct?.currency ?? '';
    $('[data-slest]').textContent = main?.slEst != null ? `≈ ${signed(main.slEst)} ${ccy}` : '';
    $('[data-tpest]').textContent = main?.tpEst != null ? `≈ ${signed(main.tpEst)} ${ccy}` : '';
    $('[data-volhint]').textContent = volMode === 'risk' ? (main ?? res.buy ?? res.sell)?.hint ?? '' : `Tối thiểu ${fmtVolume(inf.volMin, inf)} · bước ${fmtVolume(inf.volStep, inf)}${S.maxVolume ? ` · trần ${S.maxVolume}` : ''}`;
    // lỗi hiện ra: chiều đoán được, không đoán được thì lỗi chung của cả 2 chiều
    let err = main?.err ?? null;
    if (!side && res.buy?.err && res.sell?.err && res.buy.err === res.sell.err) err = res.buy.err;
    const closed = sessionOpen(inf) === false;
    if (!err && closed) err = 'Ngoài phiên giao dịch: lệnh có thể bị từ chối';
    if (!canTrade()) err = 'Mất kết nối, chưa đặt lệnh được';
    $('[data-err]').textContent = err ?? '';
    slS.setInvalid(Boolean(main?.err && /SL/.test(main.err)));
    tpS.setInvalid(Boolean(main?.err && /TP/.test(main.err)));
    for (const b of body.querySelectorAll('[data-side]')) {
      const r = res[b.dataset.side];
      b.disabled = busy || !canTrade() || !r || Boolean(r.err);
    }
    if (t) {
      const pxSell = body.querySelector('[data-px="sell"]');
      const pxBuy = body.querySelector('[data-px="buy"]');
      if (pxSell) pxSell.textContent = fmtPrice(t.bid, inf.digits);
      if (pxBuy) pxBuy.textContent = fmtPrice(t.ask, inf.digits);
    }
  }

  async function send(side) {
    const inf = info();
    const r = compute()[side];
    if (!r || r.err || busy) return;
    const sl = slS.get();
    const tp = tpS.get();
    const params = { instrument: inst, side, sl: sl ?? null, tp: tp ?? null };
    if (volMode === 'risk') params.risk = riskS.get();
    else params.volume = r.volume;
    let action = 'open';
    if (kind !== 'market') {
      action = 'pending';
      params.type = k().type;
      params.price = priceS.get();
    } else if (inf.instant) params.deviation = devS.get() ?? S.deviation;
    const ccy = S.acct?.currency ?? '';
    const what = kind === 'market' ? `${SideVi(side)} ${fmtVolume(r.volume, inf)} ${inst}` : `${k().label} ${fmtVolume(r.volume, inf)} ${inst}`;
    if (!prefs.oneClick) {
      const okClass = side === 'buy' ? 'btn-buy' : 'btn-sell';
      const html = `<div class="confirm-box">
        <div class="big ${side}">${esc(what)}</div>
        <div>${kind === 'market' ? `Giá thị trường ≈ ${fmtPrice(r.entry, inf.digits)}` : `Giá đặt ${fmtPrice(r.entry, inf.digits)}`}</div>
        <div>SL ${sl != null ? `${fmtPrice(sl, inf.digits)} <span class="loss">(≈ ${signed(r.slEst)} ${ccy})</span>` : 'không đặt'}</div>
        <div>TP ${tp != null ? `${fmtPrice(tp, inf.digits)} <span class="profit">(≈ ${signed(r.tpEst)} ${ccy})</span>` : 'không đặt'}</div>
        ${volMode === 'risk' ? `<div class="muted small">Theo rủi ro ${money(params.risk)} ${ccy}; server tính lại lot theo giá lúc gửi</div>` : ''}
        ${params.deviation != null ? `<div class="muted small">Độ trượt tối đa ${params.deviation} point</div>` : ''}
        ${isDry() ? '<div class="small" style="color:var(--warn)">CHẠY THỬ: lệnh sẽ không được gửi</div>' : ''}
      </div>`;
      if (!(await confirmSheet({ title: 'Xác nhận lệnh', body: html, okText: kind === 'market' ? (side === 'buy' ? 'MUA' : 'BÁN') : 'ĐẶT LỆNH', okClass }))) return;
    }
    busy = true;
    update();
    try {
      const res = await trade(action, params);
      if (showTradeResult(res) && !res.dryRun) sheet.close();
    } catch (err) {
      toast(err.message, 'error', 8000);
    } finally {
      busy = false;
      update();
    }
  }

  // ===== Sự kiện =====
  $('[data-kind]').addEventListener('change', (e) => {
    kind = e.target.value;
    if (kind !== 'market' && priceS.get() == null) {
      const t = tickOf(inst);
      const inf = info();
      if (t) {
        // gợi ý giá cách thị trường vài bước theo đúng phía của loại lệnh
        const kk = KINDS[kind];
        const base = openPriceOf(kk.side, t);
        const step = priceStep(inf, base) * 10;
        const below = (kk.type === 'limit') === (kk.side === 'buy');
        priceS.set(Number((below ? base - step : base + step).toFixed(inf.digits)), false);
      }
    }
    renderStatic();
    update();
  });
  $('[data-volmode]').addEventListener('click', (e) => {
    const m = e.target.closest('button')?.dataset.m;
    if (!m || m === volMode) return;
    volMode = m;
    setPref('volMode', m);
    renderStatic();
    update();
  });
  $('[data-sym]').addEventListener('click', () => {
    actionSheet({
      title: 'Chọn mã',
      items: S.watchlist.filter((i) => infoOf(i)).map((i) => ({
        label: `${i}${infoOf(i)?.description ? ` · ${infoOf(i).description}` : ''}`,
        onClick: () => {
          if (i === inst) return;
          inst = i;
          slS.set(null, false);
          tpS.set(null, false);
          priceS.set(null, false);
          buildInputs();
          if (kind !== 'market' && !info().orderTypes.includes(k().type)) kind = 'market';
          renderStatic();
          update();
        },
      })),
    });
  });
  $('[data-actions]').addEventListener('click', (e) => {
    const b = e.target.closest('[data-side]');
    if (b && !b.disabled) send(b.dataset.side);
  });

  sheet.onCleanup(
    on('ticks', (list) => {
      if (!list.includes(inst)) return;
      tc.push(tickOf(inst));
      update();
    }),
  );
  sheet.onCleanup(on('sse', update));
  sheet.onCleanup(on('hello', update));

  buildInputs();
  if (opts.kind && kind !== 'market' && priceS.get() == null) $('[data-kind]').dispatchEvent(new Event('change'));
  renderStatic();
  update();
  return sheet;
}
