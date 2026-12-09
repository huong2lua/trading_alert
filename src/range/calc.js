/**
 * calc.js — Tính biên độ ngày dự kiến (expected daily range) cho vàng XAUUSD.
 * Hàm thuần, không gọi mạng, không cần thư viện.
 *
 * Nến: { time: giây UNIX, open, high, low, close } — đúng định dạng getCandles/watchCandles
 * của @mathieuc/tradingview v4. Nến D1 OANDA mở lúc 17:00 giờ New York hôm trước
 * (time = lúc mở), nên ngày giao dịch của 1 nến = ngày NY của (time + 7h).
 *
 * Mô hình chính — HAR (Corsi, 2009) trên y = ln(biên độ ngày / giá đóng cửa hôm trước):
 *   y[mai] = b0 + b1·y[hôm qua] + b2·TB5(y) + b3·TB22(y) + hệ số theo thứ trong tuần + sai số
 * - Tính theo % giá nên không bị lệch khi giá vàng tăng/giảm mạnh.
 * - Phân phối biên độ lấy từ sai số THỰC TẾ của ~500 ngày gần nhất (không giả định phân phối chuẩn)
 *   → P25 / P50 (dự kiến) / P75 / P90.
 */
import { calcATR } from '../indicators/atr.js';

const NY_TZ = 'America/New_York';
const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;
const LAG_W = 5; // ~1 tuần
const LAG_M = 22; // ~1 tháng
const MIN_DAYS = 30; // tối thiểu để tính (dưới mức này báo lỗi)
const MIN_HAR_SAMPLES = 120; // ít hơn thì dùng ước lượng đơn giản theo ADR10

/* ============================ Giờ / ngày ============================ */

const fmtCache = new Map();
const WEEKDAY = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const pad2 = (n) => String(n).padStart(2, '0');
const dateKey = (d) => `${d.year}-${pad2(d.month)}-${pad2(d.day)}`;

/** Ngày giờ của mốc thời gian `ms` theo múi giờ `timeZone` (weekday: 0 = CN … 6 = T7) */
function zonedParts(ms, timeZone) {
  let fmt = fmtCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      weekday: 'short',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    fmtCache.set(timeZone, fmt);
  }
  const o = {};
  for (const { type, value } of fmt.formatToParts(new Date(ms))) o[type] = value;
  return {
    year: +o.year,
    month: +o.month,
    day: +o.day,
    hour: +o.hour % 24,
    minute: +o.minute,
    second: +o.second,
    weekday: WEEKDAY[o.weekday],
  };
}

/** Độ lệch (ms) giữa giờ địa phương và UTC tại thời điểm `ms` */
function tzOffsetMs(ms, timeZone) {
  const p = zonedParts(ms, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

/** Mốc 17:00 New York gần nhất (≤ now) = lúc chốt nến ngày của vàng (tự xử lý giờ mùa hè) */
function lastSessionCloseMs(nowMs) {
  const p = zonedParts(nowMs, NY_TZ);
  let dayUtc = Date.UTC(p.year, p.month - 1, p.day);
  if (p.hour < 17) dayUtc -= DAY_MS;
  const local17 = dayUtc + 17 * HOUR_MS;
  return local17 - tzOffsetMs(local17, NY_TZ);
}

const tradeDateCache = new Map();
/**
 * Ngày giao dịch của 1 nến ngày = ngày (giờ NY) của time + 7h.
 * Đúng cho cả 2 kiểu đánh dấu nến: lúc mở phiên 17:00/18:00 NY hôm trước, hoặc 00:00 UTC.
 */
function tradeDateOf(timeSec) {
  let td = tradeDateCache.get(timeSec);
  if (!td) {
    if (tradeDateCache.size > 20000) tradeDateCache.clear();
    const p = zonedParts(timeSec * 1000 + 7 * HOUR_MS, NY_TZ);
    td = { year: p.year, month: p.month, day: p.day, weekday: p.weekday };
    td.key = dateKey(td);
    tradeDateCache.set(timeSec, td);
  }
  return td;
}

/** Ngày giao dịch kế tiếp (bỏ qua T7, CN; không biết ngày lễ) */
function nextTradeDate(td) {
  let ms = Date.UTC(td.year, td.month - 1, td.day);
  let wd;
  do {
    ms += DAY_MS;
    wd = new Date(ms).getUTCDay();
  } while (wd === 0 || wd === 6);
  const d = new Date(ms);
  const next = { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), weekday: wd };
  next.key = dateKey(next);
  return next;
}

/** Vàng đang trong giờ giao dịch? (CN 18:00 → T6 17:00 giờ NY, nghỉ 17:00–18:00 mỗi ngày; không tính lễ) */
function isMarketHours(nowMs) {
  const p = zonedParts(nowMs, NY_TZ);
  const h = p.hour + p.minute / 60;
  if (p.weekday === 6) return false;
  if (p.weekday === 0) return h >= 18;
  if (p.weekday === 5) return h < 17;
  return h < 17 || h >= 18;
}

/* ============================ Nến ============================ */

/** Làm sạch: bỏ nến lỗi, gộp trùng, sắp xếp cũ → mới. */
function normalizeBars(bars) {
  const byTime = new Map();
  for (const b of bars || []) {
    if (!b) continue;
    const bar = {
      time: Number(b.time),
      open: Number(b.open),
      high: Number(b.high),
      low: Number(b.low),
      close: Number(b.close),
    };
    if (!Object.values(bar).every(Number.isFinite) || bar.high < bar.low || bar.low <= 0) continue;
    byTime.set(bar.time, bar);
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

/**
 * Tách các nến ngày đã đóng (days) và nến ngày đang chạy (forming, null nếu thị trường nghỉ).
 * Bỏ nến rơi vào T7/CN (một số broker giờ server GMT+0 có nến Chủ nhật rất nhỏ).
 */
function splitBars(bars, nowMs = Date.now()) {
  const days = normalizeBars(bars).filter((b) => {
    const wd = tradeDateOf(b.time).weekday;
    return wd >= 1 && wd <= 5;
  });
  let forming = null;
  const last = days[days.length - 1];
  if (last && Math.abs(last.time * 1000 - lastSessionCloseMs(nowMs)) < 12 * HOUR_MS) forming = days.pop();
  return { days, forming };
}

/* ============================ Thống kê ============================ */

const avg = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);

/** ADR(n): trung bình (High − Low) của n ngày gần nhất */
function adr(days, n) {
  if (days.length < n) return null;
  return avg(days.slice(-n).map((d) => d.high - d.low));
}

/** Phân vị (nội suy tuyến tính) của mảng đã sắp xếp tăng dần */
function quantileSorted(sorted, p) {
  if (!sorted.length) return NaN;
  const h = (sorted.length - 1) * p;
  const lo = Math.floor(h);
  const hi = Math.ceil(h);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (h - lo);
}

/** Tỉ lệ phần tử ≥ t trong mảng đã sắp xếp tăng dần */
function fracAtLeast(sorted, t) {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  return (sorted.length - lo) / sorted.length;
}

/* ============================ Mô hình HAR ============================ */

/** y[i] = ln(biên độ ngày i / giá đóng cửa ngày i−1). Ngày gần như không chạy (lễ) bị chặn dưới. */
function logRelRanges(days) {
  const z = days.map((d, i) => (i === 0 ? NaN : (d.high - d.low) / days[i - 1].close));
  const valid = z.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  const floor = valid.length ? 0.15 * quantileSorted(valid, 0.5) : 1e-6;
  return z.map((v, i) => (i === 0 ? NaN : Math.log(Math.max(v, floor))));
}

/** Biến giải thích tại ngày j: [y hôm đó, TB 5 ngày, TB 22 ngày] (cần j ≥ 22) */
function harFeatures(y, j) {
  let sumW = 0;
  let sumM = 0;
  for (let k = 0; k < LAG_M; k++) {
    sumM += y[j - k];
    if (k < LAG_W) sumW += y[j - k];
  }
  return [y[j], sumW / LAG_W, sumM / LAG_M];
}

/** Biến giả thứ trong tuần (Thứ 2 là gốc) */
const weekdayDummies = (wd) => [wd === 2 ? 1 : 0, wd === 3 ? 1 : 0, wd === 4 ? 1 : 0, wd === 5 ? 1 : 0];

/** Giải hệ A·x = b (khử Gauss, chọn phần tử chốt) */
function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      if (f !== 0) for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

/** Hồi quy bình phương nhỏ nhất (thêm ridge rất nhỏ cho ổn định số) */
function ols(X, Y, ridge = 1e-8) {
  const k = X[0].length;
  const A = Array.from({ length: k }, () => new Array(k).fill(0));
  const b = new Array(k).fill(0);
  for (let i = 0; i < X.length; i++) {
    const x = X[i];
    for (let r = 0; r < k; r++) {
      b[r] += x[r] * Y[i];
      for (let c = r; c < k; c++) A[r][c] += x[r] * x[c];
    }
  }
  for (let r = 0; r < k; r++) for (let c = 0; c < r; c++) A[r][c] = A[c][r];
  for (let r = 1; r < k; r++) A[r][r] += ridge * X.length;
  return solve(A, b);
}

/** Ước lượng HAR trên `fitWindow` ngày gần nhất. Trả null nếu thiếu dữ liệu. */
function fitHAR(days, { fitWindow = 500 } = {}) {
  const n = days.length;
  const y = logRelRanges(days);
  const X = [];
  const Y = [];
  for (let j = Math.max(LAG_M, n - 1 - fitWindow); j <= n - 2; j++) {
    X.push([1, ...harFeatures(y, j), ...weekdayDummies(tradeDateOf(days[j + 1].time).weekday)]);
    Y.push(y[j + 1]);
  }
  if (X.length < MIN_HAR_SAMPLES) return null;
  const beta = ols(X, Y);
  if (!beta || !beta.every(Number.isFinite)) return null;
  const resid = Y.map((v, i) => v - dot(X[i], beta)).sort((a, b) => a - b);
  return { beta, resid, y };
}

/** Dự phòng khi ít dữ liệu: dự kiến = ADR10, phân phối theo tỉ lệ biên độ / ADR10 trong quá khứ */
function simpleModel(days, n = 10) {
  if (days.length < n + 20) return null;
  const r = days.map((d) => Math.max(d.high - d.low, 1e-9));
  const resid = [];
  for (let i = n; i < r.length; i++) resid.push(Math.log(r[i] / avg(r.slice(i - n, i))));
  resid.sort((a, b) => a - b);
  return { base: Math.log(avg(r.slice(-n))), resid };
}

/**
 * Dự báo biên độ (đơn vị giá, vd 45.2 = 45.2$) cho ngày giao dịch NGAY SAU nến cuối của `days`.
 * targetWeekday: thứ của ngày cần dự báo (1 = T2 … 5 = T6).
 */
function forecast(days, targetWeekday, { fitWindow = 500 } = {}) {
  const n = days.length;
  if (n < 2) return null;
  const refClose = days[n - 1].close;
  let base;
  let resid;
  let method;
  const fit = fitHAR(days, { fitWindow });
  if (fit) {
    const x = [1, ...harFeatures(fit.y, n - 1), ...weekdayDummies(targetWeekday)];
    base = dot(x, fit.beta) + Math.log(refClose);
    resid = fit.resid;
    method = 'HAR';
  } else {
    const s = simpleModel(days);
    if (!s) return null;
    ({ base, resid } = s);
    method = 'ADR10';
  }
  const quantile = (p) => Math.exp(base + quantileSorted(resid, p));
  return {
    method,
    samples: resid.length,
    refClose,
    p25: quantile(0.25),
    p50: quantile(0.5),
    p75: quantile(0.75),
    p90: quantile(0.9),
    quantile,
    /** Tỉ lệ số ngày (theo phân phối dự báo) có biên độ ≥ R */
    probAtLeast: (R) => (R <= 0 ? 1 : fracAtLeast(resid, Math.log(R) - base)),
  };
}

/* ============================ Kết quả tổng hợp ============================ */

/**
 * Tính toàn bộ thông số tại thời điểm nowMs.
 * bars: nến ngày (cả nến đang chạy nếu có), thứ tự bất kỳ.
 */
function buildState(bars, nowMs = Date.now(), { fitWindow = 500 } = {}) {
  const { days, forming } = splitBars(bars, nowMs);
  if (days.length < MIN_DAYS) throw new Error(`Chưa đủ dữ liệu nến ngày (${days.length}/${MIN_DAYS})`);
  const last = days[days.length - 1];
  const target = forming ? tradeDateOf(forming.time) : nextTradeDate(tradeDateOf(last.time));
  const fc = forecast(days, target.weekday, { fitWindow });
  if (!fc) throw new Error('Không tính được dự báo biên độ');

  let today = null;
  if (forming) {
    const used = forming.high - forming.low;
    const level = (R) => ({ range: R, up: forming.low + R, down: forming.high - R, passed: used >= R });
    today = {
      open: forming.open,
      high: forming.high,
      low: forming.low,
      last: forming.close,
      used,
      pct: used / fc.p50,
      remaining: Math.max(0, fc.p50 - used),
      levels: { p50: level(fc.p50), p75: level(fc.p75), p90: level(fc.p90) },
    };
  }

  return {
    asOf: nowMs,
    target,
    isOpen: !!forming,
    forecast: fc,
    refs: { adr5: adr(days, 5), adr10: adr(days, 10), adr20: adr(days, 20), atr14: calcATR(days, 14) },
    prev: { date: tradeDateOf(last.time), range: last.high - last.low, high: last.high, low: last.low, close: last.close },
    today,
    daysUsed: days.length,
  };
}

/**
 * Đánh giá các TP của 1 lệnh so với biên độ ngày.
 * sig: { side: 'BUY' | 'SELL', entry, tps: [tp1, tp2, ...] }
 * Với mỗi TP: need = biên độ ngày cần có để chạm TP (giả sử Low/High hiện tại giữ nguyên),
 * prob = tỉ lệ số ngày có biên độ ≥ need. touched = giá đã từng chạm mức đó trong hôm nay.
 */
function checkTargets(state, sig) {
  const { side, entry, tps } = sig || {};
  const isSell = /^s/i.test(String(side || ''));
  const t = state.today;
  const e = Number(entry);
  const hasEntry = entry !== undefined && entry !== null && entry !== '' && Number.isFinite(e);
  if (!t && !hasEntry) return [];
  const hi = t ? (hasEntry ? Math.max(t.high, e) : t.high) : e;
  const lo = t ? (hasEntry ? Math.min(t.low, e) : t.low) : e;
  const out = [];
  (tps || []).forEach((raw, i) => {
    if (raw === undefined || raw === null || raw === '') return;
    const tp = Number(raw);
    if (!Number.isFinite(tp)) return;
    if (hasEntry && (isSell ? tp >= e : tp <= e)) return; // TP nằm sai phía so với entry
    if (isSell ? tp >= lo : tp <= hi) {
      out.push({ index: i + 1, tp, touched: true, need: 0, prob: 1 });
      return;
    }
    const need = isSell ? hi - tp : tp - lo;
    out.push({ index: i + 1, tp, touched: false, need, prob: state.forecast.probAtLeast(need) });
  });
  return out;
}

/**
 * Kiểm tra độ chính xác kiểu walk-forward: mỗi ngày chỉ dùng dữ liệu trước ngày đó để dự báo.
 * So sánh mô hình (P50) với ADR5/10/20, ATR14 và kiểm tra độ phủ P25–P75, P90.
 */
function backtest(bars, { test = 250, fitWindow = 500, nowMs = Date.now() } = {}) {
  const { days } = splitBars(bars, nowMs);
  const n = days.length;
  const first = Math.max(MIN_DAYS + 30, n - test);
  if (n - first < 20) throw new Error(`Chưa đủ dữ liệu để kiểm tra (${days.length} ngày)`);
  const rows = [];
  for (let k = first; k < n; k++) {
    const hist = days.slice(0, k);
    const fc = forecast(hist, tradeDateOf(days[k].time).weekday, { fitWindow });
    if (!fc) continue;
    rows.push({
      actual: days[k].high - days[k].low,
      model: fc.p50,
      p25: fc.p25,
      p75: fc.p75,
      p90: fc.p90,
      method: fc.method,
      ADR5: adr(hist, 5),
      ADR10: adr(hist, 10),
      ADR20: adr(hist, 20),
      ATR14: calcATR(hist, 14),
    });
  }
  // Sai số điển hình = trung vị của |ln(dự báo / thực tế)|, đổi ra %
  const typicalError = (key) => {
    const errs = rows
      .filter((r) => r.actual > 0 && r[key] > 0)
      .map((r) => Math.abs(Math.log(r[key] / r.actual)))
      .sort((a, b) => a - b);
    return errs.length ? Math.exp(quantileSorted(errs, 0.5)) - 1 : NaN;
  };
  const share = (fn) => rows.filter(fn).length / rows.length;
  return {
    days: rows.length,
    from: tradeDateOf(days[first].time),
    to: tradeDateOf(days[n - 1].time),
    method: rows.length ? rows[rows.length - 1].method : null,
    error: {
      model: typicalError('model'),
      ADR5: typicalError('ADR5'),
      ADR10: typicalError('ADR10'),
      ADR20: typicalError('ADR20'),
      ATR14: typicalError('ATR14'),
    },
    inside50: share((r) => r.actual >= r.p25 && r.actual <= r.p75),
    below90: share((r) => r.actual <= r.p90),
  };
}

export { MIN_DAYS, zonedParts, dateKey, isMarketHours, buildState, checkTargets, backtest };
