// Tab Biểu đồ: nến Bid bằng Lightweight Charts v5. Đổi mã/khung, kéo lùi tải thêm nến cũ, nến chạy theo tick,
// vẽ vị thế + SL/TP + lệnh chờ, bảng một chạm BÁN | lot | MUA. Giờ hiển thị theo giờ máy với khung trong ngày
import { createChart, CandlestickSeries, LineStyle, CrosshairMode, ColorType } from '/vendor/lightweight-charts.mjs';
import { S, on, emit, tickOf, infoOf, prefs, setPref, positionProfit, canTrade } from '../store.js';
import { getJson, trade, serverNow } from '../api.js';
import { esc, el, fmtPrice, signed, sideVi, typeVi, parseNum } from '../format.js';
import { volumeError, fmtVolume, pendingPriceError, sessionOpen } from '../calc.js';
import { ICONS } from '../icons.js';
import { actionSheet, openSheet } from '../ui/sheet.js';
import { toast } from '../ui/toast.js';
import { openOrderSheet } from '../ui/order-sheet.js';
import { showTradeResult } from '../ui/result.js';

const TFS = ['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1', 'MN'];
const TF_MS = { M1: 60e3, M5: 300e3, M15: 900e3, M30: 1800e3, H1: 3.6e6, H4: 14.4e6 }; // khung trong ngày
const DAY = 86_400_000;
const VIEW_BARS = 90; // khung nhìn mặc định: ~90 nến mới nhất
const VIEW_RIGHT = 4; // + chừa vài nến trống bên phải
// lệnh chờ đặt từ chart: [loại trong ô lệnh, type, side, nhãn]
const PENDING_KINDS = [
  ['buy-limit', 'limit', 'buy', 'Mua Limit'],
  ['sell-limit', 'limit', 'sell', 'Bán Limit'],
  ['buy-stop', 'stop', 'buy', 'Mua Stop'],
  ['sell-stop', 'stop', 'sell', 'Bán Stop'],
];
const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const tzShift = () => -new Date().getTimezoneOffset() * 60;

let root = null;
let host = null;
let chart = null;
let series = null;
let legendEl = null;
let statusEl = null;
let ocEl = null;
let sym = null;
let tf = TFS.includes(prefs.chartTf) ? prefs.chartTf : 'M15';
let bars = []; // dữ liệu đang vẽ: time = giây UTC (+ múi giờ máy với khung trong ngày)
let firstMs = null; // giờ mở (ms UTC) của nến cũ nhất đã tải
let shift = 0;
let reqSeq = 0;
let loadingOlder = false;
let exhausted = false;
let visible = false;
let askLine = null;
let levelLines = [];
let tailTimer = null;
let tailBusy = false;
let levelTimer = null;
let loadedKey = null; // `${mã}|${khung}` đang vẽ
let resetBtn = null;
let viewRef = null; // { spacing, offset } của khung nhìn mặc định, để biết người dùng đã kéo/zoom chưa
let viewCheck = 0;
let refFrame = 0; // đang chờ đo mốc khung nhìn mặc định
let wrapEl = null;
let countdownEl = null;
let countdownTimer = null;
let pickEl = null;
let pick = null; // đang chọn giá đặt lệnh chờ: { price: số | null, line, kinds: 'chuỗi các loại đang hiện' }
let fitRoom = 0; // bề rộng vùng nến lần xếp bảng Mua/Bán gần nhất
let ocLen = ''; // độ dài chuỗi giá Bid|Ask trên bảng

function setStatus(text) {
  statusEl.textContent = text;
  statusEl.hidden = !text;
}

function chartOptions() {
  return {
    layout: { background: { type: ColorType.Solid, color: css('--chart-bg') }, textColor: css('--muted'), fontSize: 11, attributionLogo: true },
    grid: { vertLines: { color: css('--chart-grid') }, horzLines: { color: css('--chart-grid') } },
    rightPriceScale: { borderColor: css('--line'), scaleMargins: { top: 0.14, bottom: 0.08 } },
    timeScale: { borderColor: css('--line'), timeVisible: true, secondsVisible: false, rightOffset: 5, minBarSpacing: 1.5 },
    crosshair: { mode: CrosshairMode.Normal },
    localization: { locale: 'vi-VN', dateFormat: 'dd/MM/yyyy' },
  };
}
function seriesOptions() {
  const up = css('--bull');
  const down = css('--bear');
  return {
    upColor: up, downColor: down, borderUpColor: up, borderDownColor: down, wickUpColor: up, wickDownColor: down,
    priceLineColor: css('--muted'), priceLineStyle: LineStyle.Solid, priceLineWidth: 1,
  };
}

function ensureChart() {
  if (chart) return;
  chart = createChart(host, { autoSize: true, ...chartOptions() });
  series = chart.addSeries(CandlestickSeries, seriesOptions());
  chart.timeScale().subscribeVisibleLogicalRangeChange((r) => {
    if (r && r.from < 25 && !loadingOlder && !exhausted && firstMs != null) loadOlder();
    scheduleViewCheck();
  });
  chart.subscribeCrosshairMove((p) => legend(p?.seriesData?.get(series)));
  // đang chọn giá lệnh chờ: chạm vào chart = chọn giá tại chỗ chạm
  chart.subscribeClick((p) => {
    if (pick && p.point) pickAt(p.point.y);
  });
  // tab ẩn rồi hiện lại (rộng 0 → rộng thật), xoay màn hình: kiểm lại khi chart có kích thước mới
  chart.timeScale().subscribeSizeChange(scheduleViewCheck);
  // kéo trục giá không đổi vùng thời gian: kiểm lại khi buông tay
  for (const ev of ['pointerup', 'pointercancel', 'wheel']) host.addEventListener(ev, scheduleViewCheck, { capture: true, passive: true });
}

// ===== Khung nhìn: đặt lại (nút "Đặt lại", đổi mã/khung) =====
// Về ~90 nến mới nhất và bật lại tự co giãn thang giá (kéo trục giá sẽ tắt nó)
function resetView() {
  if (!chart) return;
  chart.priceScale('right').setAutoScale(true);
  const n = bars.length;
  if (n) chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - VIEW_BARS), to: n + VIEW_RIGHT });
  if (resetBtn) resetBtn.hidden = true;
  // chart áp vùng mới ở khung hình sau, và trục giá có thể giãn ra (giá nhiều chữ số hơn) làm hẹp vùng nến:
  // đo mốc từ trạng thái thật sau 2 khung hình, không tự tính trước
  viewRef = null;
  cancelAnimationFrame(refFrame);
  refFrame = requestAnimationFrame(() => {
    refFrame = requestAnimationFrame(() => {
      refFrame = 0;
      viewRef = measureView();
    });
  });
}

// độ rộng 1 nến (px) và khoảng trống bên phải nến cuối (số nến)
function measureView() {
  const ts = chart.timeScale();
  const r = ts.getVisibleLogicalRange();
  const w = ts.width();
  return r && w > 0 ? { spacing: w / (r.to - r.from + 1), offset: ts.scrollPosition() } : null;
}

// Mặc định = thang giá tự co giãn, cạnh phải vẫn ở nến mới nhất, độ zoom không đổi.
// So độ rộng 1 nến (không so số nến) nên xoay ngang màn hình không bị tính là đã kéo
function viewIsDefault() {
  if (!chart || !bars.length) return true;
  if (!chart.priceScale('right').options().autoScale) return false;
  if (refFrame || !viewRef) return true; // chưa đo xong mốc
  const now = measureView();
  if (!now) return true;
  return Math.abs(now.offset - viewRef.offset) < 1 && Math.abs(now.spacing / viewRef.spacing - 1) < 0.02;
}

function scheduleViewCheck() {
  if (viewCheck) return;
  viewCheck = requestAnimationFrame(() => {
    viewCheck = 0;
    if (!resetBtn) return;
    fitPanel(false); // vùng nến đổi bề rộng: xếp lại bảng Mua/Bán
    updateCountdown(); // thang giá/vùng nhìn đổi: nhãn đếm ngược đi theo giá
    const show = !viewIsDefault();
    if (show) {
      // góc dưới phải vùng nến, sát trục giá và trục thời gian
      resetBtn.style.right = `${chart.priceScale('right').width() + 8}px`;
      resetBtn.style.bottom = `${chart.timeScale().height() + 8}px`;
    }
    resetBtn.hidden = !show;
  });
}

const toBar = ([t, o, h, l, c]) => ({ time: t / 1000 + shift, open: o, high: h, low: l, close: c });

function applyFormat() {
  const d = infoOf(sym)?.digits;
  if (d != null) series.applyOptions({ priceFormat: { type: 'price', precision: d, minMove: 10 ** -d } });
}

async function load() {
  if (!sym || !chart) return;
  const seq = ++reqSeq;
  loadedKey = `${sym}|${tf}`;
  shift = TF_MS[tf] ? tzShift() : 0;
  bars = [];
  firstMs = null;
  exhausted = false;
  loadingOlder = false;
  clearTimeout(tailTimer);
  tailTimer = null;
  endPick(); // đổi mã/khung: bỏ giá lệnh chờ đang chọn
  series.setData([]);
  if (resetBtn) resetBtn.hidden = true;
  clearLevels();
  applyFormat();
  renderToolbar();
  setStatus('Đang tải nến…');
  try {
    const { candles } = await getJson(`/api/candles?i=${encodeURIComponent(sym)}&tf=${tf}`);
    if (seq !== reqSeq) return;
    bars = candles.map(toBar);
    firstMs = candles[0]?.[0] ?? null;
    exhausted = !candles.length;
    series.setData(bars);
    const t = tickOf(sym);
    if (t) applyTick(t); // có thể thêm nến mới: làm trước khi đặt khung nhìn để mốc tính đúng số nến
    resetView(); // đổi mã/khung: về khung nhìn mặc định, kể cả thang giá
    setStatus(bars.length ? '' : 'Không có dữ liệu');
    drawLevels();
    drawAsk();
    legend();
  } catch (err) {
    if (seq === reqSeq) setStatus(err.message);
  }
}

// Kéo tới gần mép trái: tải thêm nến cũ, giữ nguyên vùng đang xem
async function loadOlder() {
  loadingOlder = true;
  const seq = reqSeq;
  try {
    const { candles } = await getJson(`/api/candles?i=${encodeURIComponent(sym)}&tf=${tf}&before=${firstMs}`);
    if (seq !== reqSeq) return;
    const older = candles.filter((c) => c[0] < firstMs).map(toBar);
    if (!older.length) {
      exhausted = true;
      return;
    }
    const range = chart.timeScale().getVisibleLogicalRange();
    bars = older.concat(bars);
    firstMs = candles[0][0];
    series.setData(bars);
    if (range) chart.timeScale().setVisibleLogicalRange({ from: range.from + older.length, to: range.to + older.length });
  } catch (err) {
    console.warn('Tải nến cũ lỗi', err);
  } finally {
    if (seq === reqSeq) loadingOlder = false;
  }
}

// D1/W1/MN: giờ mở kỳ kế tiếp (ms UTC)
function nextPeriod(sec) {
  const ms = sec * 1000;
  if (tf === 'D1') return ms + DAY;
  if (tf === 'W1') return ms + 7 * DAY;
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
}

function applyTick(t) {
  if (!bars.length || !t) return;
  const last = bars[bars.length - 1];
  const bid = t.bid;
  if (TF_MS[tf]) {
    const start = (Math.floor(t.time / TF_MS[tf]) * TF_MS[tf]) / 1000 + shift;
    if (start < last.time) return;
    if (start > last.time) {
      const bar = { time: start, open: bid, high: bid, low: bid, close: bid };
      bars.push(bar);
      series.update(bar);
      scheduleTail(); // chỉnh lại OHLC nến vừa đóng theo dữ liệu server
      return;
    }
  } else if (t.time >= nextPeriod(last.time)) {
    scheduleTail(); // sang ngày/tuần/tháng mới: lấy nến mới từ server
    return;
  }
  last.high = Math.max(last.high, bid);
  last.low = Math.min(last.low, bid);
  last.close = bid;
  series.update({ ...last });
}

function scheduleTail() {
  if (tailTimer || tailBusy) return;
  tailTimer = setTimeout(refreshTail, 1500);
}
async function refreshTail() {
  tailTimer = null;
  tailBusy = true;
  const seq = reqSeq;
  try {
    const { candles } = await getJson(`/api/candles?i=${encodeURIComponent(sym)}&tf=${tf}&n=3`);
    if (seq !== reqSeq || !bars.length) return;
    for (const c of candles) {
      const b = toBar(c);
      let idx = bars.length - 1;
      while (idx >= 0 && bars[idx].time > b.time) idx--;
      if (idx >= 0 && bars[idx].time === b.time) {
        const isLast = idx === bars.length - 1;
        if (isLast) {
          b.high = Math.max(b.high, bars[idx].high);
          b.low = Math.min(b.low, bars[idx].low);
          b.close = bars[idx].close; // tick mới hơn dữ liệu nến
        }
        bars[idx] = b;
        series.update(b, !isLast);
      } else if (b.time > bars[bars.length - 1].time) {
        bars.push(b);
        series.update(b);
      }
    }
    legend();
  } catch (err) {
    console.warn('Cập nhật nến cuối lỗi', err);
  } finally {
    tailBusy = false;
  }
}

function legend(bar) {
  if (!legendEl) return;
  const b = bar ?? bars[bars.length - 1];
  const d = infoOf(sym)?.digits ?? 5;
  if (!b || b.open == null) {
    legendEl.innerHTML = '';
    return;
  }
  const f = (x) => fmtPrice(x, d);
  // 2 cụm không ngắt giữa chừng: vùng nến hẹp thì cụm OHLC xuống dòng thay vì tràn sang trục giá
  legendEl.innerHTML = `<b class="lg-sym">${esc(sym)}, ${tf}</b> <span class="lg-ohlc">O <b>${f(b.open)}</b> H <b>${f(b.high)}</b> L <b>${f(b.low)}</b> C <b>${f(b.close)}</b></span>`;
}

// ===== Đường Ask + mức giao dịch =====
function drawAsk() {
  if (!series) return;
  const t = tickOf(sym);
  if (!prefs.showAsk || !t) {
    if (askLine) series.removePriceLine(askLine);
    askLine = null;
    return;
  }
  if (!askLine) {
    askLine = series.createPriceLine({ price: t.ask, color: css('--sell'), lineWidth: 1, lineStyle: LineStyle.Solid, axisLabelVisible: true, title: '' });
  } else askLine.applyOptions({ price: t.ask });
}

function clearLevels() {
  for (const l of levelLines) series.removePriceLine(l.line);
  levelLines = [];
}

function drawLevels() {
  if (!series) return;
  clearLevels();
  if (!prefs.showLevels) return;
  const info = infoOf(sym);
  const entry = css('--entry');
  const stop = css('--stop');
  const add = (price, color, title, posId = null) => {
    const line = series.createPriceLine({ price, color, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title });
    levelLines.push({ line, posId });
  };
  for (const p of S.positions.filter((x) => x.instrument === sym)) {
    add(p.openPrice, entry, posTitle(p, info), p.id);
    if (p.sl != null) add(p.sl, stop, 'SL');
    if (p.tp != null) add(p.tp, stop, 'TP');
  }
  for (const o of S.orders.filter((x) => x.instrument === sym)) {
    add(o.price, css('--muted'), `${typeVi(o.type, o.side)} ${fmtVolume(o.volume, info ?? { volDecimals: 2 })}`);
    if (o.sl != null) add(o.sl, stop, 'SL');
    if (o.tp != null) add(o.tp, stop, 'TP');
  }
}
function posTitle(p, info) {
  const pl = positionProfit(p);
  return `${sideVi(p.side)} ${fmtVolume(p.volume, info ?? { volDecimals: 2 })}${pl == null ? '' : ` ${signed(pl)}`}`;
}
// Cập nhật lãi/lỗ trên nhãn vị thế (tối đa 1 lần/giây)
function refreshLevelTitles() {
  if (levelTimer) return;
  levelTimer = setTimeout(() => {
    levelTimer = null;
    const info = infoOf(sym);
    for (const l of levelLines) {
      if (!l.posId) continue;
      const p = S.positions.find((x) => x.id === l.posId);
      if (p) l.line.applyOptions({ title: posTitle(p, info) });
    }
  }, 1000);
}

// ===== Bảng một chạm =====
function ocVolume() {
  const v = parseNum(ocEl.querySelector('input').value);
  return v;
}
function renderOneClick() {
  const info = infoOf(sym);
  const t = tickOf(sym);
  if (!info) return;
  const input = ocEl.querySelector('input');
  if (!input.value || input.dataset.sym !== sym) {
    input.value = fmtVolume(prefs.defLot ?? info.volMin, info);
    input.dataset.sym = sym;
  }
  const bid = t ? fmtPrice(t.bid, info.digits) : '—';
  const ask = t ? fmtPrice(t.ask, info.digits) : '—';
  ocEl.querySelector('[data-oc="sell"] span').textContent = bid;
  ocEl.querySelector('[data-oc="buy"] span').textContent = ask;
  // giá dài/ngắn đi (đổi mã, 999.99 → 1000.00): bảng đổi bề rộng, xếp lại
  const len = `${bid.length}|${ask.length}`;
  if (len !== ocLen) {
    ocLen = len;
    fitPanel(true);
  }
}
async function oneClick(side) {
  const info = infoOf(sym);
  if (!info) return;
  const v = ocVolume();
  // chưa bật giao dịch một chạm: chỉ mở ô lệnh điền sẵn
  if (!prefs.oneClick) {
    openOrderSheet({ instrument: sym, volume: Number.isFinite(v) ? v : undefined });
    return;
  }
  const err = volumeError(v, info, S.maxVolume) ?? (canTrade() ? null : 'Mất kết nối, chưa đặt lệnh được');
  if (err) {
    toast(err, 'error');
    return;
  }
  const params = { instrument: sym, side, volume: v };
  if (info.instant) params.deviation = S.deviation;
  try {
    showTradeResult(await trade('open', params));
  } catch (e) {
    toast(e.message, 'error', 8000);
  }
}

// ===== Đếm ngược đóng nến (nhãn ngay dưới giá Bid trên trục giá) =====
// Giờ đóng nến đang chạy (ms UTC). Khung trong ngày và D1 chia theo giờ UTC (giờ server Exness = GMT+0);
// W1 theo giờ mở nến cuối (tuỳ sàn mở tuần chủ nhật hay thứ hai), MN là ngày 1 tháng sau
function candleEnd(now) {
  const step = TF_MS[tf] ?? (tf === 'D1' ? DAY : null);
  if (step) return Math.floor(now / step) * step + step;
  if (tf === 'W1') {
    const last = bars[bars.length - 1];
    if (!last) return null;
    let end = last.time * 1000 + 7 * DAY;
    while (end <= now) end += 7 * DAY;
    return end;
  }
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
}

// 04:12 · 3:04:12 · 5d 04:12
function fmtLeft(ms) {
  let s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400);
  s %= 86400;
  const h = Math.floor(s / 3600);
  s %= 3600;
  const m = Math.floor(s / 60);
  s %= 60;
  const p = (x) => String(x).padStart(2, '0');
  if (d) return `${d}d ${p(h)}:${p(m)}`;
  if (h) return `${h}:${p(m)}:${p(s)}`;
  return `${p(m)}:${p(s)}`;
}

function updateCountdown() {
  if (!countdownEl) return;
  const last = bars[bars.length - 1];
  const now = serverNow();
  // ngoài phiên (cuối tuần…) thì không đếm
  const end = visible && chart && last && prefs.showCountdown !== false && sessionOpen(infoOf(sym), now) !== false ? candleEnd(now) : null;
  const y = end ? series.priceToCoordinate(last.close) : null;
  const paneH = chart ? host.clientHeight - chart.timeScale().height() : 0;
  if (end == null || y == null || y < 0 || y > paneH - 12) {
    countdownEl.hidden = true;
    return;
  }
  countdownEl.textContent = fmtLeft(end - now);
  countdownEl.style.top = `${Math.round(y + 10)}px`;
  countdownEl.style.width = `${chart.priceScale('right').width()}px`;
  countdownEl.hidden = false;
}

function startCountdown() {
  clearInterval(countdownTimer);
  countdownTimer = setInterval(updateCountdown, 500);
  updateCountdown();
}

// ===== Bảng Mua/Bán: ẩn/hiện; lúc chọn giá lệnh chờ thì thay bằng thanh chọn giá =====
function applyPanelPrefs() {
  if (!ocEl) return;
  ocEl.hidden = !(prefs.showTradePanel !== false && !pick);
  fitPanel(true);
}

// Bảng nằm gọn trong vùng nến, không đè trục giá: thiếu chỗ thì nút LIMIT xuống dòng, vẫn thiếu thì thu nhỏ bảng.
// force=false: chỉ làm lại khi bề rộng vùng nến đổi (xoay màn hình, trục giá giãn ra khi đổi mã)
function fitPanel(force) {
  if (!chart || !ocEl) return;
  const room = chart.timeScale().width() - 12;
  if (room <= 0 || (!force && room === fitRoom)) return; // tab ẩn: chart rộng 0
  fitRoom = room;
  wrapEl.style.setProperty('--plot-w', `${room}px`);
  if (ocEl.hidden) return;
  const main = ocEl.querySelector('.oc-main');
  const pend = ocEl.querySelector('.oc-pend');
  wrapEl.classList.remove('oc-stack', 'oc-compact');
  if (main.offsetWidth + 6 + pend.offsetWidth <= room) return;
  wrapEl.classList.add('oc-stack');
  if (main.offsetWidth > room) wrapEl.classList.add('oc-compact');
}

// ===== Đặt lệnh chờ từ chart: bấm LIMIT → chạm vào chart tại giá muốn đặt → chọn loại → ô lệnh điền sẵn =====
function startPick() {
  const inf = infoOf(sym);
  if (!inf || !bars.length) return;
  if (!inf.orderTypes.some((x) => x === 'limit' || x === 'stop')) {
    toast(`${sym} không cho đặt lệnh chờ`, 'warn');
    return;
  }
  if (pick) return;
  pick = { price: null, line: null, kinds: '' };
  renderPick(true);
  applyPanelPrefs();
}

function endPick() {
  if (!pick) return;
  if (pick.line) series.removePriceLine(pick.line);
  pick = null;
  pickEl.hidden = true;
  applyPanelPrefs();
}

// Loại lệnh chờ hợp lệ tại giá này (dưới giá: Mua Limit / Bán Stop, trên giá: Bán Limit / Mua Stop)
function pickKinds(price) {
  const inf = infoOf(sym);
  const t = tickOf(sym);
  if (!inf || !t) return [];
  return PENDING_KINDS.filter(([, type, side]) => inf.orderTypes.includes(type) && !pendingPriceError(type, side, price, t, inf.digits));
}

function pickAt(y) {
  const raw = series.coordinateToPrice(y);
  const d = infoOf(sym)?.digits;
  if (raw == null || d == null || !(raw > 0)) return;
  pick.price = Number(raw.toFixed(d));
  const opts = { price: pick.price, color: css('--accent'), lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: 'Lệnh chờ' };
  if (pick.line) pick.line.applyOptions(opts);
  else pick.line = series.createPriceLine(opts);
  renderPick(true);
}

// force=false (tick mới): chỉ vẽ lại khi loại lệnh hợp lệ đổi, để không thay nút ngay lúc đang bấm
function renderPick(force) {
  if (!pick) return;
  if (pick.price == null) {
    if (force) pickEl.innerHTML = `<span class="pk-hint">Chạm vào biểu đồ tại giá muốn đặt lệnh chờ</span><button type="button" class="pk-cancel" data-pk-cancel>Huỷ</button>`;
  } else {
    const kinds = pickKinds(pick.price);
    const key = kinds.map((k) => k[0]).join();
    if (!force && key === pick.kinds) return;
    pick.kinds = key;
    pickEl.innerHTML = `<span class="pk-price">${fmtPrice(pick.price, infoOf(sym).digits)}</span>
      ${kinds.length ? kinds.map(([kind, , side, label]) => `<button type="button" class="pk-btn ${side}" data-kind="${kind}">${label}</button>`).join('') : '<span class="pk-hint">Giá đang ở trong spread, chọn giá khác</span>'}
      <button type="button" class="pk-cancel" data-pk-cancel aria-label="Huỷ đặt lệnh chờ">${ICONS.close}</button>`;
  }
  pickEl.hidden = false;
}

// ===== Tuỳ chọn biểu đồ (nút ⋯ trên thanh công cụ) =====
function openChartOptions() {
  const toggle = (key, label, hint = '') => `<div class="row"><div class="grow"><div>${esc(label)}</div>${hint ? `<div class="muted small">${esc(hint)}</div>` : ''}</div>
    <label class="toggle"><input type="checkbox" data-pref="${key}" ${prefs[key] !== false ? 'checked' : ''} aria-label="${esc(label)}"><span></span></label></div>`;
  const body = el(`<div>
    <button type="button" class="menu-item" data-act="pick">${ICONS.order}<span>Đặt lệnh chờ trên biểu đồ</span></button>
    <button type="button" class="menu-item" data-act="reset">${ICONS.reset}<span>Đặt lại khung nhìn</span></button>
    <div class="section-title">Hiển thị</div>
    <div class="list">
      ${toggle('showTradePanel', 'Nút Mua/Bán trên biểu đồ', 'Bảng BÁN | lot | MUA và nút LIMIT')}
      ${toggle('showCountdown', 'Đếm ngược đóng nến', 'Dưới nhãn giá Bid trên trục giá')}
      ${toggle('showAsk', 'Đường giá Ask')}
      ${toggle('showLevels', 'Mức giao dịch', 'Giá mở, SL/TP, lệnh chờ')}
    </div>
  </div>`);
  const sheet = openSheet({ title: 'Tuỳ chọn biểu đồ', body, flush: true });
  body.addEventListener('change', (e) => {
    const k = e.target.dataset.pref;
    if (k) setPref(k, e.target.checked);
  });
  body.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    await new Promise((r) => {
      sheet.onClose = r;
      sheet.close();
    });
    if (act === 'pick') startPick();
    else resetView();
  });
}

// ===== Thanh công cụ =====
function renderToolbar() {
  const bar = root.querySelector('.chart-toolbar');
  // dãy mã + khung cuộn ngang; nút Lệnh mới / Tuỳ chọn đứng yên bên phải (màn dọc không bị đẩy khuất)
  bar.innerHTML = `<div class="tb-scroll"><button type="button" class="chip sym" data-sym>${esc(sym ?? '—')} ${ICONS.caret.replace('<svg', '<svg width="14" height="14"')}</button>
    ${TFS.map((x) => `<button type="button" class="chip${x === tf ? ' active' : ''}" data-tf="${x}">${x}</button>`).join('')}</div>
    <div class="tb-actions">
      <button type="button" class="chip" data-new aria-label="Lệnh mới">${ICONS.plus.replace('<svg', '<svg width="20" height="20"')}</button>
      <button type="button" class="chip" data-opts aria-label="Tuỳ chọn biểu đồ">${ICONS.more.replace('<svg', '<svg width="20" height="20"')}</button>
    </div>`;
  // giữ khung đang chọn trong tầm nhìn khi dãy bị cuộn
  bar.querySelector('.chip.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

export function setSymbol(i) {
  if (!i || i === sym) return;
  sym = i;
  setPref('chartSymbol', i);
  if (ocEl) ocEl.querySelector('input').value = '';
  if (visible) {
    load();
    renderOneClick();
  }
}

export function mount(el0) {
  root = el0;
  root.innerHTML = `<div class="chart-toolbar"></div>
    <div class="chart-wrap">
      <div class="chart-host"></div>
      <div class="chart-tl">
        <div class="chart-pick" hidden></div>
        <div class="oneclick">
          <div class="oc-main">
            <button type="button" class="oc-sell" data-oc="sell"><small>BÁN</small><span>—</span></button>
            <div class="oc-vol"><button type="button" data-ocd="-1" aria-label="Giảm lot">−</button><input inputmode="decimal" aria-label="Khối lượng"><button type="button" data-ocd="1" aria-label="Tăng lot">+</button></div>
            <button type="button" class="oc-buy" data-oc="buy"><small>MUA</small><span>—</span></button>
          </div>
          <button type="button" class="oc-pend" data-oc-pend aria-label="Đặt lệnh chờ: chạm vào biểu đồ để chọn giá"><small>LỆNH CHỜ</small><span>LIMIT</span></button>
        </div>
        <div class="chart-legend"></div>
      </div>
      <div class="chart-countdown" hidden></div>
      <div class="chart-status" hidden></div>
      <button type="button" class="chart-reset" hidden aria-label="Đặt lại khung nhìn" title="Về nến mới nhất, thang giá tự co giãn">${ICONS.reset}<span>Đặt lại</span></button>
    </div>`;
  host = root.querySelector('.chart-host');
  wrapEl = root.querySelector('.chart-wrap');
  legendEl = root.querySelector('.chart-legend');
  statusEl = root.querySelector('.chart-status');
  ocEl = root.querySelector('.oneclick');
  pickEl = root.querySelector('.chart-pick');
  countdownEl = root.querySelector('.chart-countdown');
  resetBtn = root.querySelector('.chart-reset');
  resetBtn.addEventListener('click', resetView);
  pickEl.addEventListener('click', (e) => {
    if (e.target.closest('[data-pk-cancel]')) return endPick();
    const kind = e.target.closest('[data-kind]')?.dataset.kind;
    if (!kind || !pick?.price) return;
    const price = pick.price;
    const v = ocVolume();
    endPick();
    openOrderSheet({ instrument: sym, kind, price, volume: Number.isFinite(v) ? v : undefined });
  });
  applyPanelPrefs();
  sym = prefs.chartSymbol;
  renderToolbar();

  root.querySelector('.chart-toolbar').addEventListener('click', (e) => {
    const tfBtn = e.target.closest('[data-tf]');
    if (tfBtn) {
      if (tfBtn.dataset.tf === tf) return;
      tf = tfBtn.dataset.tf;
      setPref('chartTf', tf);
      load();
      return;
    }
    if (e.target.closest('[data-new]')) return openOrderSheet({ instrument: sym });
    if (e.target.closest('[data-opts]')) return openChartOptions();
    if (e.target.closest('[data-sym]')) {
      actionSheet({
        title: 'Chọn mã',
        items: S.watchlist.map((i) => ({ label: `${i}${infoOf(i)?.description ? ` · ${infoOf(i).description}` : ''}`, onClick: () => setSymbol(i) })),
      });
    }
  });
  ocEl.addEventListener('click', (e) => {
    if (e.target.closest('[data-oc-pend]')) return startPick();
    const side = e.target.closest('[data-oc]')?.dataset.oc;
    if (side) return oneClick(side);
    const d = e.target.closest('[data-ocd]')?.dataset.ocd;
    const info = infoOf(sym);
    if (d && info) {
      const input = ocEl.querySelector('input');
      const v = parseNum(input.value);
      const next = Math.max(info.volMin, Number(((Number.isFinite(v) ? v : info.volMin) + Number(d) * info.volStep).toFixed(info.volDecimals)));
      input.value = fmtVolume(next, info);
    }
  });
  ocEl.querySelector('input').addEventListener('input', (e) => {
    if (e.target.value.includes(',')) e.target.value = e.target.value.replace(/,/g, '.');
  });

  on('ticks', (list) => {
    if (!chart || !sym) return;
    if (!list.includes(sym)) {
      if (visible && S.positions.some((p) => list.includes(p.instrument))) refreshLevelTitles();
      return;
    }
    applyTick(tickOf(sym)); // cả lúc tab ẩn, để nến không bị hụt
    if (!visible) return;
    drawAsk();
    renderOneClick();
    refreshLevelTitles();
    legend();
    renderPick(false); // giá chạy qua mức đã chọn thì đổi loại lệnh chờ hợp lệ
    updateCountdown(); // nhãn đếm ngược đi theo giá Bid
  });
  on('state', () => visible && drawLevels());
  on('info', (list) => {
    if (visible && list.includes(sym)) {
      applyFormat();
      renderOneClick();
    }
  });
  // hello mới (kết nối lại): tải lại nến để lấp khoảng hụt
  on('hello', () => {
    if (!sym || !S.watchlist.includes(sym)) sym = sym && infoOf(sym) ? sym : S.watchlist[0] ?? null;
    loadedKey = null;
    if (visible) load();
  });
  on('prefs', (k) => {
    if (k === 'showTradePanel') applyPanelPrefs();
    if (k === 'showCountdown') updateCountdown();
    if (!chart) return;
    if (k === 'theme') {
      chart.applyOptions(chartOptions());
      series.applyOptions(seriesOptions());
      if (askLine) {
        series.removePriceLine(askLine);
        askLine = null;
      }
      drawAsk();
      drawLevels();
    }
    if (k === 'showAsk') drawAsk();
    if (k === 'showLevels') drawLevels();
  });
  on('navigate', ({ tab, symbol }) => tab === 'chart' && symbol && setSymbol(symbol));
}

export function show() {
  visible = true;
  if (!sym) sym = S.watchlist[0] ?? null;
  ensureChart();
  if (loadedKey !== `${sym}|${tf}`) load();
  else {
    // lần tải trước xong lúc tab đang ẩn (chart rộng 0, chưa đo được mốc): đặt lại khung nhìn
    if (!viewRef && !refFrame && bars.length) resetView();
    drawLevels();
    drawAsk();
  }
  renderOneClick();
  startCountdown();
}

export function hide() {
  visible = false;
  endPick();
  clearInterval(countdownTimer);
  countdownTimer = null;
  if (countdownEl) countdownEl.hidden = true;
}

export function appbar() {
  return { title: 'Biểu đồ', left: [], right: [] };
}
