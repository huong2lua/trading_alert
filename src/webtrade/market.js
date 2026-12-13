// Dữ liệu thị trường cho web giao dịch: thông số mã (cache), danh sách mã, nến, lịch sử lệnh/deal.
// Mọi request đọc đi qua pace(): giãn đều theo rate_limit trong GET /limits để không dính 429
import { INFO_TTL_MS, TIMEFRAMES, candlesPerRequest, CANDLE_EMPTY_RETRIES, HISTORY_MAX_ITEMS } from './config.js';

let up = null; // upstream.js (Exness thật) hoặc mock.js
let account = null; // AccountDetailsResponse

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const roundTo = (x, d) => Number(Number(x).toFixed(d));

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function initMarket(upstream) {
  up = upstream;
}

// ===== Giới hạn tần suất: mỗi loại request giãn đều theo rate_limit (chừa 10%) =====
class Pacer {
  constructor(perSec) {
    this.gap = 1000 / Math.max(0.1, perSec);
    this.next = 0;
  }
  async take() {
    const now = Date.now();
    const at = Math.max(now, this.next);
    this.next = at + this.gap;
    if (at > now) await sleep(at - now);
  }
}

const DEFAULT_RATE = { getOperationStatus: 9 }; // còn lại mặc định 1.8 req/s (limits đọc ngày 2026-11-30: 2 req/s)
const pacers = new Map();
const methodLimits = {}; // api_operation_id -> { max_candles_per_request, history_range_days, history_age_days }

export function pace(opId) {
  if (!pacers.has(opId)) pacers.set(opId, new Pacer(DEFAULT_RATE[opId] ?? 1.8));
  return pacers.get(opId).take();
}

export async function loadLimits() {
  const res = await up.getLimits();
  for (const m of res?.limits?.rest?.methods ?? []) {
    const r = m.rate_limit;
    if (r?.limit > 0 && r?.window_seconds > 0) pacers.set(m.api_operation_id, new Pacer((r.limit / r.window_seconds) * 0.9));
    if (m.limits) methodLimits[m.api_operation_id] = m.limits;
  }
  const ws = res?.limits?.websocket?.global_account_limits;
  if (ws) console.log(`[WEBTRADE] Giới hạn WebSocket: tối đa ${ws.max_active_connections} kết nối mỗi tài khoản`);
  return res;
}

// ===== Tài khoản =====
export async function loadAccount() {
  account = await up.getAccount();
  return account;
}
export const getAccount = () => account;
export const accountCurrency = () => account?.settings?.currency ?? 'USD';

// ===== Danh sách mã (cache 1 giờ) =====
let names = null;
let namesAt = 0;
let namesInflight = null;

export function instrumentNames() {
  if (names && Date.now() - namesAt < INFO_TTL_MS) return Promise.resolve(names);
  namesInflight ??= (async () => {
    try {
      const res = await up.getInstruments();
      const list = Array.isArray(res) ? res : res?.instruments ?? [];
      names = list.map((x) => (typeof x === 'string' ? x : x?.instrument)).filter(Boolean).sort();
      namesAt = Date.now();
      return names;
    } finally {
      namesInflight = null;
    }
  })();
  return namesInflight;
}

// ===== Thông số mã (cache 1 giờ) =====
const decimalsOf = (s) => (String(s).includes('.') ? String(s).split('.')[1].length : 0);

// Chuẩn hoá giống getInfo() trong src/exness/trader.js, thêm các trường giao diện cần
function normalizeInfo(cond, instrument) {
  const need = (k) => {
    const v = Number(cond?.[k]);
    if (!(v > 0)) throw new Error(`Thông số ${instrument} thiếu ${k}`);
    return v;
  };
  if (!Number.isInteger(cond?.point_digits)) console.warn(`[WEBTRADE] ${instrument} thiếu point_digits, tạm dùng 5`);
  return {
    instrument: cond.instrument ?? instrument,
    description: cond.description ?? '',
    category: cond.category ?? '',
    digits: Number.isInteger(cond.point_digits) ? cond.point_digits : 5,
    execMode: cond.exec_mode ?? 'market',
    instant: cond.exec_mode === 'instant', // instant => lệnh market / đóng lệnh phải kèm giá
    contractSize: need('contract_size'),
    volMin: need('volume_min'),
    volMax: need('volume_max'),
    volStep: need('volume_step'),
    volDecimals: Math.max(decimalsOf(cond.volume_step), decimalsOf(cond.volume_min)),
    base: cond.base_currency ?? null,
    quote: cond.quote_currency ?? null,
    marginCurrency: cond.margin_currency ?? null,
    calcMode: cond.calc_mode ?? null,
    marginPercent: cond.margin_percent ?? null,
    orderTypes: Array.isArray(cond.order_types) ? cond.order_types : ['market', 'limit', 'stop'],
    tradeMode: cond.trade_mode ?? 'enabled',
    sessions: Array.isArray(cond.trade_sessions) ? cond.trade_sessions : [],
    swapLong: cond.swap_long ?? null,
    swapShort: cond.swap_short ?? null,
    commission: cond.commission_settings ?? null,
    conv: null, // cách quy đổi lãi/lỗ về tiền tài khoản, điền ở resolveConv
  };
}

// Lãi/lỗ tính bằng tiền định giá (quote). Cùng tiền tài khoản => { rate: 1 }; khác thì tìm cặp QUOTE+ACC hoặc
// ACC+QUOTE (giữ hậu tố của mã, vd EURGBPm -> GBPUSDm) => { pair, invert }; không có => null
async function resolveConv(info) {
  const acc = accountCurrency();
  const q = info.quote;
  if (!q) return null;
  if (q === acc) return { rate: 1 };
  let list = [];
  try {
    list = await instrumentNames();
  } catch {}
  const core = `${info.base ?? ''}${q}`;
  const suffix = info.instrument.startsWith(core) ? info.instrument.slice(core.length) : '';
  const candidates = [
    [`${q}${acc}${suffix}`, false],
    [`${acc}${q}${suffix}`, true],
    [`${q}${acc}`, false],
    [`${acc}${q}`, true],
  ];
  for (const [pair, invert] of candidates) if (list.includes(pair)) return { pair, invert };
  return null;
}

const infos = new Map(); // instrument -> { at, info }
const infoInflight = new Map();

export function getInfo(instrument) {
  const hit = infos.get(instrument);
  if (hit && Date.now() - hit.at < INFO_TTL_MS) return Promise.resolve(hit.info);
  if (!infoInflight.has(instrument)) {
    infoInflight.set(
      instrument,
      (async () => {
        try {
          await pace('getInstrumentCondition');
          const info = normalizeInfo(await up.getConditions(instrument), instrument);
          info.conv = await resolveConv(info);
          infos.set(instrument, { at: Date.now(), info });
          return info;
        } finally {
          infoInflight.delete(instrument);
        }
      })(),
    );
  }
  return infoInflight.get(instrument);
}

export const cachedInfo = (instrument) => infos.get(instrument)?.info ?? null;

// ===== Nến (bid) =====
// Mảng [giờ mở ms, open, high, low, close, volume], cũ -> mới. before = lấy các nến mở trước mốc này (cuộn lùi chart);
// không có before thì lấy tới nến đang chạy. n = số nến tối đa (mặc định theo candlesPerRequest)
export async function candles(instrument, tf, { before = null, n = null } = {}) {
  const tfMs = TIMEFRAMES[tf];
  if (!tfMs) throw new HttpError(400, 'Khung thời gian không hợp lệ');
  const info = await getInfo(instrument);
  const count = Math.min(candlesPerRequest(tf), Math.max(1, n ?? Infinity));
  const span = count * tfMs;
  let to = Number.isFinite(before) ? before : Date.now() + tfMs; // API trả cả nến đang chạy
  for (let i = 0; i <= CANDLE_EMPTY_RETRIES; i++) {
    const from = to - span;
    if (from < 0) return [];
    await pace('getCandleHistory');
    let data;
    try {
      data = await up.getCandles({ instrument, timeframe: tf, from, to, priceType: 'bid' });
    } catch (err) {
      // cuộn lùi quá giới hạn lịch sử của khung này => hết dữ liệu
      if (before != null && err.code === 3004) return [];
      throw err;
    }
    const r = (x) => roundTo(x, info.digits);
    const list = (data?.candles ?? [])
      .map((c) => [Date.parse(c.time), r(c.open), r(c.high), r(c.low), r(c.close), Number(c.volume) || 0])
      .filter((c) => Number.isFinite(c[0]) && c[0] >= from && c[0] < to);
    if (list.length) {
      list.sort((a, b) => a[0] - b[0]);
      return list.filter((c, k) => k === 0 || c[0] !== list[k - 1][0]);
    }
    if (n != null) return []; // chỉ cần vài nến cuối: không lùi tìm
    to = from; // khoảng trống (cuối tuần, nghỉ lễ) => lùi thêm 1 khoảng
  }
  return [];
}

// ===== Lịch sử =====
const num = (x) => (x == null || x === '' ? null : Number(x));
const ms = (s) => (s ? Date.parse(s) : null);

export function normDeal(item) {
  const d = item.deal ?? item;
  return {
    id: String(d.deal_id),
    orderId: d.order_id ? String(d.order_id) : null,
    positionId: d.position_id ? String(d.position_id) : null,
    type: d.type,
    side: d.direction ?? null,
    instrument: d.instrument ?? null,
    volume: num(d.volume),
    price: num(d.price),
    profit: num(d.profit?.amount),
    currency: d.profit?.currency ?? null,
    commission: num(d.commission) ?? 0,
    time: ms(d.create_time) ?? ms(item.event_time),
  };
}

export function normHistOrder(item) {
  const o = item.order ?? item;
  return {
    id: String(o.order_id),
    positionId: o.position_id ? String(o.position_id) : null,
    type: o.order_type,
    state: o.state,
    side: o.direction ?? null,
    instrument: o.instrument ?? null,
    price: num(o.price),
    sl: num(o.stop_loss_price),
    tp: num(o.take_profit_price),
    volume: num(o.volume),
    reason: o.reason ?? null,
    time: ms(o.create_time),
    doneTime: ms(item.event_time) ?? ms(o.update_time),
  };
}

// Chia [from, to) theo history_range_days, gom các trang cursor. kind = 'deals' | 'orders'
export async function history(kind, from, to) {
  const opId = kind === 'deals' ? 'getDealsHistory' : 'getOrdersHistory';
  const lim = methodLimits[opId] ?? {};
  const rangeMs = (lim.history_range_days ?? 30) * 86_400_000;
  const ageMs = (lim.history_age_days ?? 365) * 86_400_000;
  const now = Date.now();
  from = Math.max(from, now - ageMs + 60_000);
  to = Math.min(to, now);
  if (!(from < to)) return [];
  const page = (q) => (kind === 'deals' ? up.getDealsHistory(q) : up.getOrdersHistory(q));
  const items = [];
  for (let a = from; a < to && items.length < HISTORY_MAX_ITEMS; a += rangeMs) {
    const b = Math.min(to, a + rangeMs);
    let cursor = null;
    do {
      await pace(opId);
      const res = await page(cursor ? { cursor, limit: 200 } : { from: a, to: b, limit: 200 });
      items.push(...(res?.items ?? []));
      cursor = res?.has_more && res.next_cursor ? res.next_cursor : null;
    } while (cursor && items.length < HISTORY_MAX_ITEMS);
  }
  return kind === 'deals' ? items.map(normDeal) : items.map(normHistOrder);
}
