// POST /api/trade: kiểm tra lại mọi tham số ở server (không tin trình duyệt), chống gửi trùng theo idem,
// DRY RUN trả về request dự định, còn lại gửi qua upstream rồi chờ kết quả operation
import { ExnessClient } from '../exness/client.js';
import { isTradingEnabled, tradingLimits } from '../exness/trader.js';
import { MOCK, TRADE_MAX_AGE_MS, IDEM_TTL_MS } from './config.js';
import { getInfo, pace, HttpError } from './market.js';
import * as st from './state.js';
import {
  volumeError, lotForRisk, stopsError, pendingPriceError, convRate, openPriceOf, closePriceOf, fmtVolume, roundTo,
} from './public/js/calc.js';
import { viError } from './public/js/errors.js';

let up = null;
export const initTrade = (upstream) => {
  up = upstream;
};

// Giả lập: WEBTRADE_MOCK=dry mới là chạy thử (không đọc EXNESS_TRADING_ENABLED dùng chung với /ex)
export const isDryRun = () => (MOCK ? MOCK === 'dry' : !isTradingEnabled());

const IDEM_RE = /^[A-Za-z0-9._~-]{8,100}$/; // spec cho phép 5..128 ký tự; chừa chỗ cho hậu tố ".N" của lệnh nhiều bước
const once = new Map(); // idem -> { at, promise }
const sideVi = (s) => (s === 'buy' ? 'Mua' : 'Bán');
const P = (p) => `/v1/${p}`; // đường dẫn hiển thị khi DRY RUN ({account_id} giữ nguyên)

const bad = (msg) => new HttpError(400, msg);
function need(cond, msg) {
  if (!cond) throw bad(msg);
}

function str(x, msg) {
  need(typeof x === 'string' && x.length > 0 && x.length <= 32, msg);
  return x;
}
function sideOf(x) {
  need(x === 'buy' || x === 'sell', 'Chiều lệnh không hợp lệ');
  return x;
}
// Giá từ trình duyệt: số dương, làm tròn theo point_digits. null/undefined giữ nguyên ý nghĩa (null = xoá, undefined = không đổi)
function priceOf(x, info, label) {
  if (x === null || x === undefined || x === '') return x === '' ? null : x;
  const v = Number(x);
  need(Number.isFinite(v) && v > 0, `${label} không hợp lệ`);
  return roundTo(v, info.digits);
}
function deviationOf(b) {
  const d = b.deviation == null ? tradingLimits().deviation : Number(b.deviation);
  need(Number.isInteger(d) && d >= 0 && d <= 100_000, 'Độ trượt giá không hợp lệ');
  return d;
}
function tickOrThrow(instrument) {
  const t = st.tickOf(instrument);
  if (!t) throw new HttpError(409, `Chưa có giá ${instrument}, thử lại sau giây lát`);
  return t;
}
function tradable(info, kind) {
  need(info.tradeMode !== 'trading_disabled', `${info.instrument} đang tắt giao dịch`);
  if (kind) need(info.orderTypes.includes(kind), `${info.instrument} không cho phép lệnh ${kind}`);
}

// Khối lượng: nhập thẳng (volume) hoặc theo rủi ro $ (risk + khoảng cách tới SL), luôn kiểm trần EXNESS_MAX_VOLUME
function resolveVolume(b, info, dist) {
  const { maxVolume } = tradingLimits();
  let v;
  if (b.risk != null) {
    const r = lotForRisk(Number(b.risk), dist, info, convRate(info.conv, st.tickOf), maxVolume);
    if (r.error) throw bad(r.error);
    v = r.lot;
  } else v = Number(b.volume);
  const e = volumeError(v, info, maxVolume);
  if (e) throw bad(e);
  return v;
}

// Mỗi action trả { steps: [{ desc, opId, request, call(idem) }] } sau khi đã kiểm tra xong
const ACTIONS = {
  async open(b) {
    const instrument = str(b.instrument, 'Thiếu mã');
    const side = sideOf(b.side);
    const info = await getInfo(instrument);
    tradable(info, 'market');
    const t = tickOrThrow(instrument);
    const price = openPriceOf(side, t);
    const sl = priceOf(b.sl, info, 'SL') ?? null;
    const tp = priceOf(b.tp, info, 'TP') ?? null;
    const e = stopsError(side, closePriceOf(side, t), sl, tp, info.digits);
    if (e) throw bad(e);
    const volume = resolveVolume(b, info, sl != null ? Math.abs(price - sl) : 0);
    const args = { instrument, side, volume: fmtVolume(volume, info), sl, tp, digits: info.digits };
    if (info.instant) Object.assign(args, { price, deviation: deviationOf(b) }); // instant: bắt buộc kèm giá
    return {
      steps: [{
        desc: `${sideVi(side)} ${args.volume} ${instrument} giá thị trường`,
        opId: 'openPosition',
        request: { method: 'POST', path: P('trading/accounts/{account_id}/positions'), body: ExnessClient.openPositionBody(args) },
        call: (idem) => up.openPosition(args, idem),
      }],
    };
  },

  async pending(b) {
    const instrument = str(b.instrument, 'Thiếu mã');
    const side = sideOf(b.side);
    need(b.type === 'limit' || b.type === 'stop', 'Loại lệnh chờ không hợp lệ');
    const info = await getInfo(instrument);
    tradable(info, b.type);
    const price = priceOf(b.price, info, 'Giá đặt');
    need(price != null, 'Thiếu giá đặt');
    const sl = priceOf(b.sl, info, 'SL') ?? null;
    const tp = priceOf(b.tp, info, 'TP') ?? null;
    const e = pendingPriceError(b.type, side, price, st.tickOf(instrument), info.digits) ?? stopsError(side, price, sl, tp, info.digits);
    if (e) throw bad(e);
    const volume = resolveVolume(b, info, sl != null ? Math.abs(price - sl) : 0);
    const args = { type: b.type, instrument, side, volume: fmtVolume(volume, info), price, sl, tp, digits: info.digits };
    return {
      steps: [{
        desc: `Đặt ${sideVi(side)} ${b.type === 'limit' ? 'Limit' : 'Stop'} ${args.volume} ${instrument} @ ${price.toFixed(info.digits)}`,
        opId: 'placePendingOrder',
        request: { method: 'POST', path: P('trading/accounts/{account_id}/orders'), body: ExnessClient.pendingBody(args) },
        call: (idem) => up.placePending(args, idem),
      }],
    };
  },

  async 'modify-order'(b) {
    const o = st.pendingOrder(String(b.orderId ?? ''));
    need(o, 'Không tìm thấy lệnh chờ (có thể vừa khớp hoặc bị huỷ)');
    const info = await getInfo(o.instrument);
    const price = priceOf(b.price, info, 'Giá đặt');
    const sl = priceOf(b.sl, info, 'SL');
    const tp = priceOf(b.tp, info, 'TP');
    const newPrice = price ?? o.price;
    const e = (price != null ? pendingPriceError(o.type, o.side, newPrice, st.tickOf(o.instrument), info.digits) : null)
      ?? stopsError(o.side, newPrice, sl === undefined ? o.sl : sl, tp === undefined ? o.tp : tp, info.digits);
    if (e) throw bad(e);
    const args = { price: price ?? undefined, sl, tp, digits: info.digits };
    const body = ExnessClient.modifyBody(args);
    need(Object.keys(body).length, 'Không có gì thay đổi');
    return {
      steps: [{
        desc: `Sửa lệnh #${o.id} ${o.instrument}`,
        opId: 'modifyOrder',
        request: { method: 'PATCH', path: P(`trading/accounts/{account_id}/orders/${o.id}`), body },
        call: (idem) => up.modifyOrder(o.id, args, idem),
      }],
    };
  },

  async 'cancel-order'(b) {
    const o = st.pendingOrder(String(b.orderId ?? ''));
    need(o, 'Không tìm thấy lệnh chờ (có thể vừa khớp hoặc bị huỷ)');
    return {
      steps: [{
        desc: `Huỷ lệnh #${o.id} ${sideVi(o.side)} ${o.type === 'limit' ? 'Limit' : 'Stop'} ${o.instrument}`,
        opId: 'cancelPendingOrder',
        request: { method: 'DELETE', path: P(`trading/accounts/{account_id}/orders/${o.id}`) },
        call: (idem) => up.cancelOrder(o.id, idem),
      }],
    };
  },

  // SL/TP của vị thế nằm ở 1 lệnh sltp riêng: có rồi thì PATCH (null = xoá), chưa có thì tạo; xoá cả hai thì huỷ lệnh sltp
  async sltp(b) {
    const p = st.position(String(b.positionId ?? ''));
    need(p, 'Không tìm thấy vị thế (có thể vừa đóng)');
    const info = await getInfo(p.instrument);
    const sl = priceOf(b.sl, info, 'SL') ?? null;
    const tp = priceOf(b.tp, info, 'TP') ?? null;
    const t = st.tickOf(p.instrument);
    if (t) {
      const e = stopsError(p.side, closePriceOf(p.side, t), sl, tp, info.digits);
      if (e) throw bad(e);
    }
    const label = `vị thế #${p.id} ${p.instrument}`;
    const f = (x) => (x == null ? '—' : x.toFixed(info.digits));
    if (p.sltpId && sl == null && tp == null) {
      return {
        steps: [{
          desc: `Xoá SL/TP ${label}`,
          opId: 'cancelPendingOrder',
          request: { method: 'DELETE', path: P(`trading/accounts/{account_id}/orders/${p.sltpId}`) },
          call: (idem) => up.cancelOrder(p.sltpId, idem),
        }],
      };
    }
    if (p.sltpId) {
      const args = { sl, tp, digits: info.digits };
      return {
        steps: [{
          desc: `Sửa SL/TP ${label}: SL ${f(sl)} · TP ${f(tp)}`,
          opId: 'modifyOrder',
          request: { method: 'PATCH', path: P(`trading/accounts/{account_id}/orders/${p.sltpId}`), body: ExnessClient.modifyBody(args) },
          call: (idem) => up.modifyOrder(p.sltpId, args, idem),
        }],
      };
    }
    need(sl != null || tp != null, 'Vị thế chưa có SL/TP');
    const args = { positionId: p.id, sl, tp, digits: info.digits };
    return {
      steps: [{
        desc: `Đặt SL/TP ${label}: SL ${f(sl)} · TP ${f(tp)}`,
        opId: 'placePendingOrder',
        request: { method: 'POST', path: P('trading/accounts/{account_id}/orders'), body: ExnessClient.sltpBody(args) },
        call: (idem) => up.setPositionSltp(args, idem),
      }],
    };
  },

  // Đóng hết hoặc một phần; phần còn lại phải >= lot tối thiểu
  async close(b) {
    const p = st.position(String(b.positionId ?? ''));
    need(p, 'Không tìm thấy vị thế (có thể vừa đóng)');
    const info = await getInfo(p.instrument);
    let volume = b.volume == null ? null : Number(b.volume);
    if (volume != null && Math.abs(volume - p.volume) < 1e-9) volume = null;
    if (volume != null) {
      need(volume > 0 && volume < p.volume, 'Khối lượng đóng không hợp lệ');
      const e = volumeError(volume, info);
      if (e) throw bad(e);
      const rest = roundTo(p.volume - volume, info.volDecimals);
      need(rest >= info.volMin - 1e-9, `Phần còn lại ${fmtVolume(rest, info)} nhỏ hơn lot tối thiểu ${fmtVolume(info.volMin, info)}`);
    }
    const opts = { digits: info.digits };
    if (volume != null) opts.volume = fmtVolume(volume, info);
    if (info.instant) {
      opts.price = closePriceOf(p.side, tickOrThrow(p.instrument));
      opts.deviation = deviationOf(b);
    }
    return {
      steps: [{
        desc: `Đóng ${volume != null ? 'một phần ' : ''}${sideVi(p.side)} ${opts.volume ?? fmtVolume(p.volume, info)} ${p.instrument} #${p.id}`,
        opId: 'closePosition',
        request: { method: 'DELETE', path: P(`trading/accounts/{account_id}/positions/${p.id}`) + ExnessClient.closeQuery(opts) },
        call: (idem) => up.closePosition(p.id, opts, idem),
      }],
    };
  },

  // Đóng tất cả vị thế (lọc theo mã/chiều nếu có)
  async 'close-all'(b) {
    const list = st.positionsList().filter((p) => (!b.instrument || p.instrument === b.instrument) && (!b.side || p.side === b.side));
    need(list.length, 'Không có vị thế nào để đóng');
    const steps = [];
    for (const p of list) steps.push(...(await ACTIONS.close({ positionId: p.id, deviation: b.deviation })).steps);
    return { steps };
  },

  async 'cancel-all'(b) {
    const list = st.ordersList().filter((o) => !b.instrument || o.instrument === b.instrument);
    need(list.length, 'Không có lệnh chờ nào để huỷ');
    const steps = [];
    for (const o of list) steps.push(...(await ACTIONS['cancel-order']({ orderId: o.id })).steps);
    return { steps };
  },
};

// Gửi các bước (giãn theo giới hạn tần suất), chờ kết quả song song
async function run(handler, body) {
  const dry = isDryRun();
  const plan = await handler(body);
  const multi = plan.steps.length > 1;
  if (dry) {
    for (const s of plan.steps) console.log(`[WEBTRADE] [CHẠY THỬ] ${s.desc}`);
    return { dryRun: true, steps: plan.steps.map((s) => ({ desc: s.desc, status: 'dry', request: s.request })) };
  }
  const pending = [];
  for (const [k, s] of plan.steps.entries()) {
    const idem = multi ? `${body.idem}.${k + 1}` : body.idem; // mỗi request 1 idempotency key riêng
    let ack;
    try {
      await pace(s.opId);
      ack = await s.call(idem);
    } catch (err) {
      const message = err.code != null ? viError(err.code, err.message) : err.message;
      pending.push(Promise.resolve({ desc: s.desc, status: 'error', code: err.code ?? null, message }));
      continue;
    }
    const opId = ack?.operation_id != null ? String(ack.operation_id) : null;
    pending.push(st.waitOutcome(opId, idem).then((o) => ({ desc: s.desc, status: o.status, code: o.code, message: o.message, notes: o.notes })));
  }
  const steps = await Promise.all(pending);
  for (const s of steps) {
    console.log(`[WEBTRADE] ${s.desc} -> ${s.status}${s.code != null ? ` ${s.code}` : ''}${s.message ? ` (${s.message})` : ''}`);
  }
  return { dryRun: false, steps };
}

export async function handleTrade(body) {
  need(body && typeof body === 'object', 'Thiếu dữ liệu lệnh');
  const { action, idem, ts } = body;
  need(typeof idem === 'string' && IDEM_RE.test(idem), 'Mã chống gửi trùng (idem) không hợp lệ');
  const now = Date.now();
  for (const [k, v] of once) if (now - v.at > IDEM_TTL_MS) once.delete(k);
  const hit = once.get(idem);
  if (hit) return { ...(await hit.promise), duplicate: true }; // bấm 2 lần / mạng gửi lại: không chạy lần 2
  need(Number.isFinite(ts), 'Thiếu thời điểm gửi lệnh');
  if (now - ts > TRADE_MAX_AGE_MS) throw new HttpError(409, 'Lệnh tới server trễ hơn 30 giây nên không thực hiện. Xem lại giá rồi gửi lại.');
  if (ts - now > TRADE_MAX_AGE_MS) throw new HttpError(409, 'Giờ trên máy lệch quá nhiều so với server');
  const handler = ACTIONS[action];
  need(handler, 'Thao tác không hợp lệ');
  const promise = run(handler, body);
  once.set(idem, { at: now, promise });
  return promise;
}
