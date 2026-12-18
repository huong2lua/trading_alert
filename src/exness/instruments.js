import { BRIDGE_SYMBOLS } from '../config.js';
import { getClient } from './client.js';

// =====================
// Cặp giao dịch trên tài khoản Exness và các hàm thuần tính giá / lot / BE (giữ logic EA MT5 cũ):
// - tên thật dò như EA cũ và web terminal: đúng tên chuẩn trước, rồi tên ngắn nhất bắt đầu bằng tên chuẩn (XAUUSDm, XAUUSDc...);
// - thông số cặp (GET .../instruments/{i}/conditions) cache 1 giờ: point_digits, contract_size, volume_min/max/step, exec_mode...
// - lệnh và position đọc từ snapshot: chiều ở direction (hoặc side), loại lệnh ở order_type (hoặc type) như web terminal.
// =====================
const BASES = Object.keys(BRIDGE_SYMBOLS);
const COND_TTL_MS = 3_600_000;
const RELOAD_GAP_MS = 60_000; // không thấy cặp => tải lại danh sách, tối đa 1 lần/khoảng này

// Trạng thái đã xong của lệnh / position (như web terminal)
export const CLOSED = new Set(['closed', 'filled', 'cancelled', 'canceled', 'rejected', 'expired', 'deleted']);
export const sideOf = (o) => String(o?.direction || o?.side || '').toLowerCase(); // 'buy' | 'sell'
export const typeOf = (o) => String(o?.order_type || o?.type || '').toLowerCase(); // limit | stop | sltp | market
export const isActive = (o) => !CLOSED.has(String(o?.state ?? '').toLowerCase());

/** Tên chuẩn (key BRIDGE_SYMBOLS) của 1 instrument Exness: "XAUUSDm" -> "XAUUSD"; cặp ngoài danh sách -> null */
export function baseOf(instrument) {
  const s = String(instrument ?? '');
  return BASES.find((b) => s === b) ?? BASES.find((b) => s.startsWith(b)) ?? null;
}

/** Tên thật của cặp chuẩn trong danh sách (thuần): đúng tên, rồi tên ngắn nhất bắt đầu bằng tên chuẩn. Không có -> null */
export function findInstrument(list, base) {
  if (list.includes(base)) return base;
  const hits = list.filter((i) => i.startsWith(base));
  return hits.length ? hits.reduce((a, b) => (b.length < a.length ? b : a)) : null;
}

const toNum = (v, fallback) => {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const decimalsOf = (v) => {
  const s = String(v ?? '');
  const i = s.indexOf('.');
  return i < 0 ? 0 : s.length - i - 1;
};

/**
 * Gom số cần dùng từ conditions của 1 instrument (thuần). accountExec: execution_mode của tài khoản, dùng khi cặp không ghi
 * exec_mode (như web terminal). Thiếu contract_size => NaN để không tính lot sai (lossPerLot ra NaN => từ chối lệnh vào).
 */
export function specOf(c, accountExec) {
  const instrument = String(c?.instrument ?? '');
  const base = baseOf(instrument);
  const pd = toNum(c?.point_digits, NaN);
  const digits = Number.isInteger(pd) && pd >= 0 ? pd : 5;
  const volMin = toNum(c?.volume_min, 0.01) || 0.01;
  const volStep = toNum(c?.volume_step, volMin) || volMin;
  const exec = c?.exec_mode && c.exec_mode !== 'undefined' ? c.exec_mode : accountExec;
  return {
    instrument,
    base,
    digits,
    point: 10 ** -digits,
    contractSize: toNum(c?.contract_size, NaN),
    volMin,
    volMax: toNum(c?.volume_max, Infinity) || Infinity,
    volStep,
    volDigits: Math.max(decimalsOf(c?.volume_step ?? volStep), decimalsOf(c?.volume_min ?? volMin)),
    instant: String(exec ?? '').toLowerCase() === 'instant',
    // thiếu thì đoán từ tên chuẩn: XAUUSD => XAU / USD
    baseCcy: String(c?.base_currency ?? '').toUpperCase() || (base ? base.slice(0, 3) : ''),
    quoteCcy: String(c?.quote_currency ?? '').toUpperCase() || (base ? base.slice(3, 6) : ''),
    tradable: c?.trade_mode !== 'trading_disabled',
  };
}

/** Làm tròn giá theo point_digits (số) */
export const roundPrice = (spec, price) => Number(Number(price).toFixed(spec.digits));
/** Giá gửi API: chuỗi, không quá point_digits chữ số lẻ */
export const priceStr = (spec, price) => Number(price).toFixed(spec.digits);

/** Làm tròn XUỐNG khối lượng theo volume_step tính từ volume_min, không vượt volume_max (thuần). Dưới volume_min => 0 */
export function floorLot(spec, lot) {
  if (!(lot >= spec.volMin - 1e-12)) return 0;
  const steps = Math.floor((lot - spec.volMin) / spec.volStep + 1e-9); // +1e-9: 0.14/0.01 = 13.999999 không bị thành 13
  return Number(Math.min(spec.volMin + steps * spec.volStep, spec.volMax).toFixed(spec.volDigits));
}

/**
 * Lỗ (USD) của 1 lot khi giá đi từ entry tới sl (thuần). API không có OrderCalcProfit như MT5 nên tính từ contract_size:
 * cặp định giá bằng USD (XAUUSD, EURUSD, BTCUSD) => khoảng cách × contract_size; cặp USDxxx (lời/lỗ bằng xxx) => chia thêm
 * cho giá (giá thấp hơn giữa entry và SL: lot ra nhỏ hơn một chút, không vượt R). Cặp khác => NaN (không tính được).
 */
export function lossPerLot(spec, entry, sl) {
  const raw = Math.abs(entry - sl) * spec.contractSize;
  if (spec.quoteCcy === 'USD') return raw;
  if (spec.baseCcy === 'USD') return raw / Math.min(entry, sl);
  return NaN;
}

/** Lời/lỗ tạm tính (USD) của position theo giá q (thuần, như web terminal); không tính được => NaN */
export function pnlOf(spec, buy, open, volume, q) {
  const close = buy ? q.bid : q.ask;
  const raw = (buy ? close - open : open - close) * volume * spec.contractSize;
  if (spec.quoteCcy === 'USD') return raw;
  if (spec.baseCcy === 'USD') return raw / close;
  return NaN;
}

/**
 * Vào LIMIT hay MARKET (thuần, như EA cũ): giá đã đi qua entry theo hướng có lợi (BUY: ask ≤ entry, SELL: bid ≥ entry)
 * thì LIMIT không đặt được => vào MARKET ở giá hiện tại; còn lại LIMIT đúng entry. side: 'BUY' | 'SELL'; q: { bid, ask }.
 */
export function entryPlan(side, entry, q) {
  const buy = side === 'BUY';
  const market = buy ? q.ask <= entry : q.bid >= entry;
  return { market, price: market ? (buy ? q.ask : q.bid) : entry };
}

/**
 * Mức SL/TP mới của position có nằm đúng phía giá hiện tại không (thuần, như IsLevelValid của EA):
 * BUY đóng ở bid => SL < bid < TP; SELL đóng ở ask => TP < ask < SL. Sai => chuỗi lý do, đúng => null.
 */
export function levelError(kind, buy, level, q) {
  const ref = buy ? q.bid : q.ask;
  const mustBeBelow = kind === 'SL' ? buy : !buy;
  if (mustBeBelow ? level < ref : level > ref) return null;
  return `${kind} ${level} sai phía giá hiện tại ${ref} (${buy ? 'bid' : 'ask'})`;
}

/**
 * SL hòa vốn của position (thuần, như EA): giá mở ± beOffset (BUY cộng, SELL trừ), làm tròn theo point_digits.
 * keep = SL hiện tại (curSl, 0/null = chưa có) đã bằng hoặc tốt hơn => giữ nguyên, không bao giờ kéo SL lùi.
 */
export function beTarget(spec, buy, open, offset, curSl) {
  const level = roundPrice(spec, open + (buy ? offset : -offset));
  const keep = curSl > 0 && (Math.abs(curSl - level) < spec.point / 2 || (buy ? curSl > level : curSl < level));
  return { level, keep };
}

/**
 * SL/TP của position (thuần, như web terminal): position không mang SL/TP mà nằm ở lệnh sltp cùng position_id.
 * Trả { order (lệnh sltp hoặc null), sl, tp } (số, null = chưa đặt).
 */
export function sltpOf(p, orders) {
  const order =
    orders.find((o) => typeOf(o) === 'sltp' && isActive(o) && String(o.position_id) === String(p.position_id)) ?? null;
  const pick = (k) => {
    const n = Number(p[k] ?? order?.[k]);
    return n > 0 ? n : null;
  };
  return { order, sl: pick('stop_loss_price'), tp: pick('take_profit_price') };
}

/**
 * LIMIT vừa đặt trong danh sách lệnh của snapshot (thuần). ACK và trạng thái operation không có order_id nên khớp theo
 * cặp, chiều, giá, khối lượng, tạo sau sinceMs (trừ 60 s lệch đồng hồ), bỏ các id đã dùng (taken); nhiều lệnh => lấy mới nhất.
 * want: { instrument, side ('buy'|'sell'), price, volume } (số).
 */
export function findPlacedLimit(orders, want, spec, sinceMs, taken = new Set()) {
  const hits = orders.filter(
    (o) =>
      typeOf(o) === 'limit' &&
      isActive(o) &&
      o.instrument === want.instrument &&
      sideOf(o) === want.side &&
      Math.abs(Number(o.price) - want.price) < spec.point / 2 &&
      Math.abs(Number(o.volume) - want.volume) < 1e-9 &&
      !taken.has(String(o.order_id)) &&
      !(Date.parse(o.create_time) < sinceMs - 60_000),
  );
  const time = (o) => Date.parse(o.create_time) || 0;
  return hits.sort((a, b) => time(b) - time(a))[0] ?? null;
}

// ===== Tải từ API =====
let names = null;
let loadedAt = 0;
let inflight = null;

/** Tên các instrument của tài khoản (cache; force = tải lại, nhiều lời gọi cùng lúc dùng chung 1 request) */
export async function loadInstruments(force = false) {
  if (names && !force) return names;
  inflight ??= getClient()
    .instruments(true)
    .then((r) => {
      names = Array.isArray(r?.instruments) ? r.instruments.map(String) : [];
      loadedAt = Date.now();
      return names;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** Tên thật của cặp chuẩn trên tài khoản, null nếu không có. Không thấy thì tải lại danh sách (tối đa 1 lần/phút) */
export async function resolveInstrument(base) {
  const inst = findInstrument(await loadInstruments(), base);
  if (inst || Date.now() - loadedAt < RELOAD_GAP_MS) return inst;
  return findInstrument(await loadInstruments(true), base);
}

const conds = new Map(); // instrument -> { at, p }

/** Thông số của instrument (conditions cache 1 giờ, lỗi thì lần sau tải lại). accountExec: xem specOf */
export async function specFor(instrument, accountExec) {
  let c = conds.get(instrument);
  if (!c || Date.now() - c.at > COND_TTL_MS) {
    c = { at: Date.now(), p: getClient().conditions(instrument) };
    conds.set(instrument, c);
    const mine = c;
    c.p.catch(() => conds.get(instrument) === mine && conds.delete(instrument));
  }
  return specOf(await c.p, accountExec);
}
