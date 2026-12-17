import { get } from './client.js';

// =====================
// Thông số cặp CFD (GET /api/v3/cfd/account/instruments): tải 1 lần, lỗi thì lần sau tải lại.
// Tên cặp có hậu tố theo chế độ tài khoản (zero-fee: XAUUSD.s, ECN: XAUUSD, Pro: XAUUSD.pro) nên dò như EA MT5:
// khớp đúng tên trước, rồi tên bắt đầu bằng "<CẶP>.".
// =====================
const PATH = '/api/v3/cfd/account/instruments';

let list = null;
let inflight = null;

/** Danh sách instruments (cache). force = tải lại */
export async function loadInstruments(force = false) {
  if (list && !force) return list;
  inflight ??= get(PATH)
    .then((data) => {
      list = Array.isArray(data) ? data : [];
      return list;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** Tìm instrument của cặp chuẩn (XAUUSD) trong danh sách (thuần): đúng tên, rồi "XAUUSD.<hậu tố>" */
export function findInstrument(instruments, base) {
  const b = String(base).toUpperCase();
  const name = (i) => String(i.symbol).toUpperCase();
  return instruments.find((i) => name(i) === b) ?? instruments.find((i) => name(i).startsWith(`${b}.`)) ?? null;
}

/** Tên chuẩn từ tên Bitget: "XAUUSD.s" -> "XAUUSD" */
export const baseOf = (symbol) => String(symbol).replace(/\..*$/, '').toUpperCase();

const num = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

const decimals = (step) => {
  const s = String(step);
  return s.includes('.') ? s.split('.')[1].replace(/0+$/, '').length : 0;
};

/** Gom các số cần dùng của 1 instrument (thuần) */
export function specOf(inst) {
  const tick = num(inst.tickSize, 0.01) || 0.01;
  const stepVol = num(inst.stepVolume, 0.01) || 0.01;
  return {
    symbol: inst.symbol,
    base: baseOf(inst.symbol),
    tick,
    digits: num(inst.digits, decimals(tick)),
    stopDist: num(inst.stopLevel) * tick, // stopLevel tính bằng tick
    minVol: num(inst.minVolume, stepVol),
    maxVol: num(inst.maxVolume, Infinity) || Infinity,
    stepVol,
    volDigits: decimals(stepVol),
    contractSize: num(inst.contractSize, 1) || 1,
    profitCurrency: String(inst.profitCurrency ?? 'USD').toUpperCase(),
    exchangeRate: num(inst.exchangeRate, 1) || 1,
    enabled: String(inst.enable ?? '2') === '2', // 0 = tắt, 1 = chỉ đóng, 2 = giao dịch
  };
}

/** Thông số cặp chuẩn (XAUUSD) trên tài khoản, null nếu không có. Không tìm thấy thì tải lại danh sách 1 lần */
export async function specFor(base) {
  let inst = findInstrument(await loadInstruments(), base);
  if (!inst) inst = findInstrument(await loadInstruments(true), base);
  return inst ? specOf(inst) : null;
}

/** Làm tròn giá theo tickSize */
export const roundPrice = (spec, price) => Number((Math.round(price / spec.tick) * spec.tick).toFixed(spec.digits));

/** Làm tròn xuống khối lượng theo stepVolume (không vượt maxVolume) */
export function floorLot(spec, lot) {
  const steps = Math.floor(lot / spec.stepVol + 1e-9);
  return Number(Math.min(steps * spec.stepVol, spec.maxVol).toFixed(spec.volDigits));
}

/**
 * Lỗ (USD) của 1 lot khi giá đi ngược `dist` (thuần). tickValue Bitget trả 0 nên tính từ contractSize:
 * lời/lỗ theo USD (XAUUSD, EURUSD) => dist × contractSize; cặp USDxxx (lời/lỗ theo đồng định giá) => chia cho giá;
 * cặp chéo => nhân exchangeRate Bitget trả (gần đúng).
 */
export function lossPerLot(spec, dist, price) {
  const raw = dist * spec.contractSize;
  if (spec.profitCurrency === 'USD') return raw;
  if (spec.base.startsWith('USD') && price > 0) return raw / price;
  return raw * spec.exchangeRate;
}
