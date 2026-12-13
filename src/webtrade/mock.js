// Exness giả lập cho web giao dịch (WEBTRADE_MOCK=1 | dry): cùng interface với upstream.js, mọi thứ trong bộ nhớ.
// Giá là hàm tất định theo thời gian (nhiễu nhiều tầng), nên nến ở mọi khung và mọi lần tải đều khớp nhau.
// Lệnh nhận body y như gửi Exness thật (dựng bằng ExnessClient.*Body) và trả sự kiện đúng dạng spec.
// Thị trường giả lập mở 24/7 để thử được cả cuối tuần
import { ExnessClient } from '../exness/client.js';

const ACC_ID = '90000001';
const CCY = 'USD';
const LEVERAGE = 200;
const DAY = 86_400_000;

const SPECS = {
  XAUUSD: { desc: 'Vàng / Đô la Mỹ', cat: 'Kim loại', base: 'XAU', quote: 'USD', digits: 3, contract: 100, price: 4200, vol: 0.012, spread: 0.16, exec: 'instant', calc: 'cfd_leverage', min: 0.01, max: 200, step: 0.01, swapL: '-62.51', swapS: '28.14' },
  XAGUSD: { desc: 'Bạc / Đô la Mỹ', cat: 'Kim loại', base: 'XAG', quote: 'USD', digits: 3, contract: 5000, price: 52, vol: 0.02, spread: 0.025, exec: 'instant', calc: 'cfd_leverage', min: 0.01, max: 100, step: 0.01, swapL: '-21.3', swapS: '4.1' },
  EURUSD: { desc: 'Euro / Đô la Mỹ', cat: 'Ngoại hối', base: 'EUR', quote: 'USD', digits: 5, contract: 100_000, price: 1.165, vol: 0.005, spread: 0.00008, exec: 'market', calc: 'forex', min: 0.01, max: 200, step: 0.01, swapL: '-7.2', swapS: '2.3' },
  GBPUSD: { desc: 'Bảng Anh / Đô la Mỹ', cat: 'Ngoại hối', base: 'GBP', quote: 'USD', digits: 5, contract: 100_000, price: 1.335, vol: 0.006, spread: 0.0001, exec: 'market', calc: 'forex', min: 0.01, max: 200, step: 0.01, swapL: '-4.1', swapS: '-1.2' },
  USDJPY: { desc: 'Đô la Mỹ / Yên Nhật', cat: 'Ngoại hối', base: 'USD', quote: 'JPY', digits: 3, contract: 100_000, price: 155, vol: 0.006, spread: 0.012, exec: 'market', calc: 'forex', min: 0.01, max: 200, step: 0.01, swapL: '15.6', swapS: '-35.2' },
  EURGBP: { desc: 'Euro / Bảng Anh', cat: 'Ngoại hối', base: 'EUR', quote: 'GBP', digits: 5, contract: 100_000, price: 0.873, vol: 0.004, spread: 0.00012, exec: 'market', calc: 'forex', min: 0.01, max: 200, step: 0.01, swapL: '-5.5', swapS: '0.9' },
  BTCUSD: { desc: 'Bitcoin / Đô la Mỹ', cat: 'Tiền mã hoá', base: 'BTC', quote: 'USD', digits: 2, contract: 1, price: 95_000, vol: 0.03, spread: 18, exec: 'market', calc: 'cfd_leverage', min: 0.01, max: 20, step: 0.01, swapL: '-25', swapS: '-25' },
};

// ===== Giá: nhiễu giá trị nhiều tầng (value noise), tất định theo (mã, thời điểm) =====
function hash32(a, b, c) {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b ^ 0x7f4a7c15, 0xc2b2ae35) ^ Math.imul(c + 0x27d4eb2f, 0x165667b1);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return h >>> 0;
}
const rnd = (a, b, c) => (hash32(a, b, c) / 4294967296) * 2 - 1;
const seedOf = (s) => [...s].reduce((h, ch) => Math.imul(h ^ ch.charCodeAt(0), 16777619), 2166136261) >>> 0;

const OCTAVES = [20e3, 120e3, 600e3, 3.6e6, 6 * 3.6e6, DAY, 5 * DAY, 30 * DAY, 120 * DAY];
function noise(seed, k, x) {
  const i = Math.floor(x);
  const f = x - i;
  const s = f * f * (3 - 2 * f);
  const lo = (j) => rnd(seed + k * 7919, j % 1048576, Math.floor(j / 1048576));
  const a = lo(i);
  return a + (lo(i + 1) - a) * s;
}

const priceCache = new Map(); // `${mã}|${giây}` -> bid (giới hạn kích thước)
function bidAt(inst, t) {
  const sec = Math.floor(t / 1000);
  const key = `${inst}|${sec}`;
  const hit = priceCache.get(key);
  if (hit !== undefined) return hit;
  const sp = SPECS[inst];
  const seed = seedOf(inst);
  const ms = sec * 1000;
  let lp = 0;
  OCTAVES.forEach((P, k) => {
    lp += sp.vol * Math.sqrt(P / DAY) * 0.6 * noise(seed, k, ms / P);
  });
  lp += sp.vol * 0.002 * rnd(seed, 99, sec); // rung nhẹ mỗi giây
  const bid = Number((sp.price * Math.exp(lp) - sp.spread / 2).toFixed(sp.digits));
  if (priceCache.size > 200_000) priceCache.clear();
  priceCache.set(key, bid);
  return bid;
}
function quote(inst, t = Date.now()) {
  const sp = SPECS[inst];
  const bid = bidAt(inst, t);
  return { bid, ask: Number((bid + sp.spread).toFixed(sp.digits)) };
}

// ===== Nến =====
const TF_MS = { M1: 60e3, M5: 300e3, M15: 900e3, M30: 1800e3, H1: 3.6e6, H4: 14.4e6, D1: DAY };
function barStart(tf, t) {
  if (tf === 'W1') {
    const d = new Date(Math.floor(t / DAY) * DAY);
    return d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY; // thứ Hai
  }
  if (tf === 'MN') {
    const d = new Date(t);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  }
  return Math.floor(t / TF_MS[tf]) * TF_MS[tf];
}
function nextBar(tf, t0) {
  if (tf === 'W1') return t0 + 7 * DAY;
  if (tf === 'MN') {
    const d = new Date(t0);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  }
  return t0 + TF_MS[tf];
}
function makeBar(inst, t0, t1, now, priceType) {
  const sp = SPECS[inst];
  const end = Math.min(t1, now + 1);
  const n = Math.min(60, Math.max(2, Math.round((end - t0) / 1000)));
  const step = (end - t0) / n;
  const o = bidAt(inst, t0);
  let h = o;
  let l = o;
  let c = o;
  for (let k = 1; k <= n; k++) {
    const p = bidAt(inst, k === n ? end - 1 : t0 + k * step);
    if (p > h) h = p;
    if (p < l) l = p;
    c = p;
  }
  const volume = 40 + (hash32(seedOf(inst), Math.floor(t0 / 60_000), 7) % 900);
  const add = (x) => Number((x + sp.spread).toFixed(sp.digits));
  const time = new Date(t0).toISOString();
  if (priceType === 'both') return { time, bid: { open: o, high: h, low: l, close: c }, ask: { open: add(o), high: add(h), low: add(l), close: add(c) }, volume };
  if (priceType === 'ask') return { time, open: add(o), high: add(h), low: add(l), close: add(c), volume };
  return { time, open: o, high: h, low: l, close: c, volume };
}

// ===== Lỗi giống ExnessClient: err.status, err.code, message "<method> <path> -> <status> <code>: <MESSAGE>" =====
const ERR_MSG = {
  3001: 'REQUEST_INVALID_PARAMETERS', 3002: 'REQUEST_INVALID_PRICE', 3003: 'REQUEST_INVALID_TIMEFRAME',
  3004: 'REQUEST_INVALID_TIME_RANGE', 3006: 'REQUEST_INVALID_LIMIT', 3007: 'REQUEST_INVALID_CURSOR',
  3012: 'REQUEST_ORDER_NOT_FOUND', 3013: 'REQUEST_POSITION_NOT_FOUND', 3014: 'REQUEST_OPERATION_NOT_FOUND',
  4000: 'MARKET_INSTRUMENT_NOT_FOUND', 5000: 'TRADING_RULE_INVALID_VOLUME', 5001: 'TRADING_RULE_VOLUME_TOO_SMALL',
  5002: 'TRADING_RULE_VOLUME_TOO_LARGE', 5003: 'TRADING_RULE_INVALID_VOLUME_STEP', 5004: 'TRADING_RULE_INVALID_REMAINING_VOLUME',
  5005: 'TRADING_RULE_INVALID_PRICE_LEVELS', 5006: 'TRADING_RULE_INSUFFICIENT_MARGIN', 5008: 'TRADING_RULE_OPERATION_RESTRICTED',
  6000: 'EXECUTION_REQUOTE',
};
function fail(code, status = code === 3012 || code === 3013 || code === 3014 || code === 4000 ? 404 : 400) {
  const err = new Error(`[giả lập] -> ${status} ${code}: ${ERR_MSG[code] ?? ''}`);
  err.status = status;
  err.code = code;
  err.errorMessage = ERR_MSG[code] ?? 'REQUEST_INVALID';
  return err;
}

const iso = (t) => new Date(t).toISOString();
const n2 = (x) => (Math.round(x * 100) / 100).toFixed(2);
const fmtP = (inst, x) => Number(x).toFixed(SPECS[inst].digits);
const fmtV = (x) => Number(x).toFixed(2);
const numOrNull = (x) => (x == null || x === '' ? null : Number(x));

export function createMock() {
  let nextId = 9_100_000;
  const newId = () => String(++nextId);
  let balance = 0;
  const positions = new Map(); // id -> Position
  const orders = new Map(); // id -> Order còn hiệu lực
  const dealsHist = []; // { event_time, deal }
  const ordersHist = []; // { event_time, order }
  const ops = new Map(); // operation_id -> OperationStatusResponse
  const acks = new Map(); // idempotency key -> AckResponse
  let handlers = null;
  let tickSet = new Set();
  const lastTick = new Map();
  let tickTimer = null;
  let acctTimer = null;

  // ===== Quy đổi tiền và ký quỹ (theo tiền tài khoản USD) =====
  function mid(inst) {
    const q = quote(inst);
    return (q.bid + q.ask) / 2;
  }
  function toUsd(amount, ccy) {
    if (ccy === CCY) return amount;
    if (SPECS[`${ccy}${CCY}`]) return amount * mid(`${ccy}${CCY}`);
    if (SPECS[`${CCY}${ccy}`]) return amount / mid(`${CCY}${ccy}`);
    return 0;
  }
  function profitUsd(p, q = quote(p.instrument)) {
    const sp = SPECS[p.instrument];
    const close = p.direction === 'buy' ? q.bid : q.ask;
    const diff = p.direction === 'buy' ? close - Number(p.open_price) : Number(p.open_price) - close;
    return toUsd(diff * Number(p.volume) * sp.contract, sp.quote);
  }
  function marginUsd(inst, volume, price) {
    const sp = SPECS[inst];
    if (sp.calc === 'forex') return toUsd((volume * sp.contract) / LEVERAGE, sp.base);
    return toUsd((volume * sp.contract * price) / LEVERAGE, sp.quote);
  }
  function accountState(withLeverage = false) {
    let floating = 0;
    let margin = 0;
    for (const p of positions.values()) {
      floating += profitUsd(p) + Number(p.swap);
      margin += marginUsd(p.instrument, Number(p.volume), Number(p.open_price));
    }
    const a = { balance: n2(balance), equity: n2(balance + floating), used_margin: n2(margin) };
    if (withLeverage) a.leverage = String(LEVERAGE);
    return a;
  }

  // ===== Bản ghi theo spec =====
  function addDeal(d, t) {
    const deal = { deal_id: newId(), commission: '0.00', create_time: iso(t), ...d };
    dealsHist.push({ event_time: iso(t), deal });
    return deal;
  }
  function archiveOrder(o, t) {
    ordersHist.push({ event_time: iso(t), order: { ...o } });
  }
  function emit(ev) {
    if (!handlers) return;
    const copy = JSON.parse(JSON.stringify(ev));
    setImmediate(() => handlers.onEvent(copy));
  }
  function txEvent(payload, op = null) {
    emit({
      event_type: 'transaction_event',
      operation_id: op?.operation_id,
      client_request_id: op?.client_request_id ?? null,
      status: 'success',
      event_time: iso(Date.now()),
      payload,
    });
  }

  // ===== Kiểm tra đồng bộ (Exness trả lỗi ngay ở REST) =====
  function specOf(inst) {
    const sp = SPECS[inst];
    if (!sp) throw fail(4000);
    return sp;
  }
  function checkVolume(v, sp) {
    const x = Number(v);
    if (!Number.isFinite(x) || x <= 0) throw fail(5000);
    if (x < sp.min - 1e-9) throw fail(5001);
    if (x > sp.max + 1e-9) throw fail(5002);
    const steps = (x - sp.min) / sp.step;
    if (Math.abs(steps - Math.round(steps)) > 1e-6) throw fail(5003);
    return x;
  }
  function checkPriceStr(s, sp) {
    if (s == null) return null;
    if (!/^[0-9]+(\.[0-9]+)?$/.test(String(s))) throw fail(3002);
    const dec = String(s).includes('.') ? String(s).split('.')[1].length : 0;
    if (dec > sp.digits) throw fail(3002);
    return Number(s);
  }
  // SL/TP so với giá tham chiếu (mua: SL dưới, TP trên)
  function levelsOk(side, ref, sl, tp) {
    if (side === 'buy') return (sl == null || sl < ref) && (tp == null || tp > ref);
    return (sl == null || sl > ref) && (tp == null || tp < ref);
  }

  // ACK ngay, thực hiện sau 120-370 ms (giống Exness xử lý bất đồng bộ). Cùng idempotency key => trả ACK cũ, không chạy lại
  function accept(idem, fn) {
    if (idem && acks.has(idem)) return Promise.resolve({ ...acks.get(idem) });
    const now = iso(Date.now());
    const op = { operation_id: newId(), status: 'pending', created_at: now, updated_at: now };
    if (idem) op.client_request_id = idem;
    ops.set(op.operation_id, op);
    const ack = { operation_id: op.operation_id, status: 'accepted' };
    if (idem) {
      ack.client_request_id = idem;
      acks.set(idem, ack);
    }
    setTimeout(() => {
      let payload;
      try {
        payload = fn();
      } catch (err) {
        op.status = 'rejected';
        op.error_code = err.code ?? 3;
        op.error_message = err.errorMessage ?? 'SYSTEM_INTERNAL_ERROR';
        op.updated_at = iso(Date.now());
        emit({
          event_type: 'transaction_event',
          operation_id: op.operation_id,
          client_request_id: op.client_request_id ?? null,
          status: 'rejected',
          error_code: op.error_code,
          error_message: op.error_message,
          event_time: op.updated_at,
          payload: {},
        });
        return;
      }
      op.status = 'confirmed';
      op.updated_at = iso(Date.now());
      txEvent(payload, op);
    }, 120 + Math.random() * 250);
    return Promise.resolve({ ...ack });
  }

  // ===== Khớp lệnh =====
  function openFill(inst, side, volume, price, sl, tp, t, fromOrder = null) {
    const posId = newId();
    const pos = {
      position_id: posId, direction: side, instrument: inst, initial_volume: fmtV(volume), volume: fmtV(volume),
      open_price: fmtP(inst, price), state: 'open', margin_rate: '1', create_time: iso(t), commission: '0.00', swap: '0.00',
    };
    positions.set(posId, pos);
    const ord = fromOrder ?? {
      order_id: newId(), order_type: 'market', direction: side, instrument: inst, volume: fmtV(volume), create_time: iso(t), reason: 'undefined',
    };
    // lệnh chờ giữ giá đặt; giá khớp nằm ở deal
    Object.assign(ord, { state: 'filled', position_id: posId, update_time: iso(t) });
    if (!fromOrder) ord.price = fmtP(inst, price);
    archiveOrder(ord, t);
    const deal = addDeal({ order_id: ord.order_id, position_id: posId, type: 'open', direction: side, instrument: inst, volume: fmtV(volume), price: fmtP(inst, price), profit: { amount: '0.00', currency: CCY } }, t);
    const changed = [ord];
    if (sl != null || tp != null) {
      const s = {
        order_id: newId(), position_id: posId, order_type: 'sltp', state: 'placed', direction: side === 'buy' ? 'sell' : 'buy',
        instrument: inst, volume: fmtV(volume), stop_loss_price: sl == null ? null : fmtP(inst, sl), take_profit_price: tp == null ? null : fmtP(inst, tp),
        create_time: iso(t), update_time: iso(t), reason: 'undefined',
      };
      orders.set(s.order_id, s);
      changed.push(s);
    }
    return { orders: changed, deals: [deal], positions: [{ ...pos }], account_state: accountState(true) };
  }

  function sltpOf(posId) {
    for (const o of orders.values()) if (o.order_type === 'sltp' && o.position_id === posId) return o;
    return null;
  }

  // Đóng (một phần) vị thế ở giá price. reasonOrder = lệnh sltp khi chạm SL/TP
  function closeFill(pos, volume, price, t, reason = 'undefined', reasonOrder = null) {
    const inst = pos.instrument;
    const sp = SPECS[inst];
    const diff = pos.direction === 'buy' ? price - Number(pos.open_price) : Number(pos.open_price) - price;
    const pnl = Math.round(toUsd(diff * volume * sp.contract, sp.quote) * 100) / 100;
    balance += pnl;
    const rest = Math.round((Number(pos.volume) - volume) * 100) / 100;
    const changed = [];
    const ord = reasonOrder ?? {
      order_id: newId(), order_type: 'market', direction: pos.direction === 'buy' ? 'sell' : 'buy', instrument: inst,
      volume: fmtV(volume), create_time: iso(t), position_id: pos.position_id,
    };
    Object.assign(ord, { state: 'filled', price: fmtP(inst, price), update_time: iso(t), reason });
    orders.delete(ord.order_id);
    archiveOrder(ord, t);
    changed.push(ord);
    const deal = addDeal({
      order_id: ord.order_id, position_id: pos.position_id, type: 'close', direction: pos.direction === 'buy' ? 'sell' : 'buy',
      instrument: inst, volume: fmtV(volume), price: fmtP(inst, price), profit: { amount: n2(pnl), currency: CCY },
    }, t);
    if (rest <= 1e-9) {
      pos.state = 'closed';
      pos.volume = '0.00';
      positions.delete(pos.position_id);
      const s = sltpOf(pos.position_id);
      if (s) {
        Object.assign(s, { state: 'cancelled', update_time: iso(t) });
        orders.delete(s.order_id);
        archiveOrder(s, t);
        changed.push(s);
      }
    } else {
      pos.volume = fmtV(rest);
      const s = sltpOf(pos.position_id);
      if (s) s.volume = fmtV(rest);
    }
    return { orders: changed, deals: [deal], positions: [{ ...pos }], account_state: accountState(true) };
  }

  // Mỗi nhịp: lệnh chờ chạm giá => khớp; vị thế chạm SL/TP => đóng
  function checkTriggers(t) {
    const insts = new Set([...positions.values()].map((p) => p.instrument));
    for (const o of orders.values()) if (o.instrument) insts.add(o.instrument);
    for (const inst of insts) {
      const q = quote(inst, t);
      for (const o of [...orders.values()]) {
        if (o.instrument !== inst || (o.order_type !== 'limit' && o.order_type !== 'stop') || o.state !== 'placed') continue;
        const p = Number(o.price);
        const hit = o.order_type === 'limit'
          ? (o.direction === 'buy' ? q.ask <= p : q.bid >= p)
          : (o.direction === 'buy' ? q.ask >= p : q.bid <= p);
        if (!hit) continue;
        orders.delete(o.order_id);
        const fillPrice = o.direction === 'buy' ? q.ask : q.bid;
        txEvent(openFill(inst, o.direction, Number(o.volume), fillPrice, numOrNull(o.stop_loss_price), numOrNull(o.take_profit_price), t, o));
      }
      for (const pos of [...positions.values()]) {
        if (pos.instrument !== inst) continue;
        const s = sltpOf(pos.position_id);
        if (!s) continue;
        const sl = numOrNull(s.stop_loss_price);
        const tp = numOrNull(s.take_profit_price);
        const close = pos.direction === 'buy' ? q.bid : q.ask;
        let reason = null;
        if (pos.direction === 'buy') reason = sl != null && close <= sl ? 'sl' : tp != null && close >= tp ? 'tp' : null;
        else reason = sl != null && close >= sl ? 'sl' : tp != null && close <= tp ? 'tp' : null;
        if (reason) txEvent(closeFill(pos, Number(pos.volume), close, t, reason, s));
      }
    }
  }

  // ===== Dữ liệu mẫu: nạp tiền, vài lệnh đã đóng, 1 vị thế đang mở, 1 lệnh chờ =====
  function seed() {
    const now = Date.now();
    const start = now - 40 * DAY;
    balance = 10_000;
    addDeal({ type: 'balance', profit: { amount: n2(balance), currency: CCY } }, start);
    const trades = [
      ['XAUUSD', 'buy', 0.02, 38, 37.6],
      ['EURUSD', 'sell', 0.1, 33, 32.2],
      ['XAUUSD', 'sell', 0.03, 25, 24.9],
      ['BTCUSD', 'buy', 0.01, 18, 16.5],
      ['GBPUSD', 'buy', 0.05, 9, 8.7],
      ['XAUUSD', 'buy', 0.01, 3, 2.95],
      ['USDJPY', 'sell', 0.05, 1.2, 1.05],
    ];
    for (const [inst, side, vol, openDays, closeDays] of trades) {
      const t0 = now - openDays * DAY;
      const t1 = now - closeDays * DAY;
      const q0 = quote(inst, t0);
      const q1 = quote(inst, t1);
      openFill(inst, side, vol, side === 'buy' ? q0.ask : q0.bid, null, null, t0);
      const pos = [...positions.values()].at(-1);
      closeFill(pos, vol, side === 'buy' ? q1.bid : q1.ask, t1);
    }
    // vị thế mở 3 giờ trước, SL/TP chừa xa giá hiện tại
    const t2 = now - 3 * 3.6e6;
    const q2 = quote('XAUUSD', t2);
    const qn = quote('XAUUSD', now);
    const open = q2.ask;
    openFill('XAUUSD', 'buy', 0.02, open, Math.min(open, qn.bid) - 12, Math.max(open, qn.bid) + 25, t2);
    // lệnh chờ mua limit EURUSD dưới giá 30 pip
    const qe = quote('EURUSD', now);
    const id = newId();
    orders.set(id, {
      order_id: id, order_type: 'limit', state: 'placed', direction: 'buy', instrument: 'EURUSD', volume: '0.10',
      price: fmtP('EURUSD', qe.ask - 0.003), stop_loss_price: fmtP('EURUSD', qe.ask - 0.006), take_profit_price: null,
      create_time: iso(now - 50 * 60_000), update_time: iso(now - 50 * 60_000), reason: 'undefined',
    });
  }
  seed();

  // ===== Lịch sử có phân trang (cursor = vị trí tiếp theo + khoảng lọc) =====
  function historyPage(list, q, key) {
    let from;
    let to;
    let offset = 0;
    let filter = {};
    const limit = q.limit ?? 100;
    if (!(limit >= 1 && limit <= 200)) throw fail(3006);
    if (q.cursor) {
      try {
        ({ from, to, offset, filter } = JSON.parse(Buffer.from(q.cursor, 'base64url').toString()));
      } catch {
        throw fail(3007);
      }
    } else {
      if (q.from == null) throw fail(3001);
      from = new Date(q.from).getTime();
      to = q.to != null ? new Date(q.to).getTime() : Date.now();
      if (!(from < to) || from > Date.now()) throw fail(3004);
      if (to - from > 30 * DAY + 1000) throw fail(3004); // giống history_range_days = 30
      if (from < Date.now() - 365 * DAY) throw fail(3004);
      filter = { instrument: q.instrument ?? null, orderState: q.orderState ?? null, dealType: q.dealType ?? null };
    }
    const match = list
      .filter((x) => {
        const t = Date.parse(x.event_time);
        const o = x[key];
        return t >= from && t < to
          && (!filter.instrument || o.instrument === filter.instrument)
          && (!filter.orderState || o.state === filter.orderState)
          && (!filter.dealType || o.type === filter.dealType);
      })
      .sort((a, b) => Date.parse(a.event_time) - Date.parse(b.event_time));
    const items = match.slice(offset, offset + limit);
    const more = offset + limit < match.length;
    const res = { items: JSON.parse(JSON.stringify(items)), has_more: more, range: { from: iso(from), to: iso(to) } };
    if (more) res.next_cursor = Buffer.from(JSON.stringify({ from, to, offset: offset + limit, filter })).toString('base64url');
    return res;
  }

  function limitsResponse() {
    const m = (id, method, path, limit, extra) => ({ api_operation_id: id, http_method: method, path, rate_limit: { limit, window_seconds: 1 }, ...(extra ? { limits: extra } : {}) });
    const A = '/v1/{account_id}';
    return {
      limits: {
        rest: {
          global_account_rate: { limit: 15, window_seconds: 1 },
          methods: [
            m('getCandleHistory', 'GET', `${A}/candles`, 2, { max_candles_per_request: 1000 }),
            m('getTradingStateSnapshot', 'GET', `${A}/snapshot`, 2),
            m('getOperationStatus', 'GET', `${A}/operations/{operation_id}`, 10),
            m('getOrdersHistory', 'GET', `${A}/history/orders`, 2, { history_range_days: 30, history_age_days: 365 }),
            m('getDealsHistory', 'GET', `${A}/history/deals`, 2, { history_range_days: 30, history_age_days: 365 }),
            m('openPosition', 'POST', `${A}/positions`, 4),
            m('closePosition', 'DELETE', `${A}/positions/{position_id}`, 4),
            m('placePendingOrder', 'POST', `${A}/orders`, 4),
            m('modifyOrder', 'PATCH', `${A}/orders/{order_id}`, 4),
            m('cancelPendingOrder', 'DELETE', `${A}/orders/{order_id}`, 4),
            m('getInstrumentCondition', 'GET', `${A}/instruments/{instrument}/conditions`, 5),
          ],
        },
        websocket: {
          global_account_limits: {
            max_active_connections: 4,
            max_inbound_message_bytes: 4096,
            connection_rate: { limit: 5, window_seconds: 60, burst: 5 },
            inbound_message_rate: { limit: 10, window_seconds: 1, burst: 20 },
            strikes: { refill_amount: 1, threshold: 10, period_ms: 60_000 },
          },
          endpoints: [],
        },
      },
    };
  }

  function conditions(inst) {
    const sp = specOf(inst);
    return {
      instrument: inst, description: sp.desc, category: sp.cat, base_currency: sp.base, quote_currency: sp.quote,
      margin_currency: sp.calc === 'forex' ? sp.base : sp.quote, point_digits: sp.digits, calc_mode: sp.calc, exec_mode: sp.exec,
      margin_percent: '100', contract_size: String(sp.contract), volume_min: String(sp.min), volume_max: String(sp.max),
      volume_step: String(sp.step), swap_long: sp.swapL, swap_short: sp.swapS, swap_multipliers: [{ day: 'WED', multiplier: 3 }],
      trade_mode: 'enabled', order_types: ['market', 'limit', 'stop'], filling_modes: ['ioc'],
      trade_sessions: [{ trade_mode: 'enabled', week_start_time: 'Sun, 00:00:00', week_end_time: 'Sat, 23:59:59' }],
      commission_settings: { commission_type: 'undefined', commission_value: { amount: '0', currency: CCY } },
    };
  }

  return {
    getAccount: async () => ({
      account_id: ACC_ID, account_name: 'Giả lập', create_date: iso(Date.now() - 40 * DAY),
      settings: { currency: CCY, leverage: String(LEVERAGE), margin_call_level: '60', stopout_level: '0', trade_mode: 'enabled', account_status: 'active', execution_mode: 'market' },
    }),
    getLimits: async () => limitsResponse(),
    getInstruments: async () => ({ instruments: Object.keys(SPECS) }),
    getConditions: async (inst) => conditions(inst),

    async getCandles({ instrument, timeframe, from, to, count, priceType = 'bid' }) {
      specOf(instrument);
      if (!TF_MS[timeframe] && timeframe !== 'W1' && timeframe !== 'MN') throw fail(3003);
      const now = Date.now();
      const a = new Date(from).getTime();
      const b = to != null ? new Date(to).getTime() : Infinity;
      if (!Number.isFinite(a) || !(a < b)) throw fail(3004);
      const out = [];
      if (b < now - 5 * 365 * DAY) return { candles: out }; // giả lập có 5 năm dữ liệu
      let t = barStart(timeframe, a);
      if (t < a) t = nextBar(timeframe, t);
      while (t < b && t <= now && out.length < (count ?? 1000)) {
        out.push(makeBar(instrument, t, nextBar(timeframe, t), now, priceType));
        t = nextBar(timeframe, t);
      }
      return { candles: out };
    },

    getSnapshot: async () => ({
      orders: JSON.parse(JSON.stringify([...orders.values()])),
      positions: JSON.parse(JSON.stringify([...positions.values()])),
      account_state: accountState(),
    }),

    async getOperation(id) {
      const op = ops.get(String(id));
      if (!op) throw fail(3014);
      return { ...op };
    },

    getDealsHistory: async (q = {}) => historyPage(dealsHist, q, 'deal'),
    getOrdersHistory: async (q = {}) => historyPage(ordersHist, q, 'order'),

    // ===== Lệnh ghi: nhận đúng args của ExnessClient =====
    openPosition(args, idem) {
      const b = ExnessClient.openPositionBody(args);
      const sp = specOf(b.instrument);
      if (b.side !== 'buy' && b.side !== 'sell') throw fail(3001);
      const vol = checkVolume(b.volume, sp);
      const reqPrice = checkPriceStr(b.price, sp);
      const sl = checkPriceStr(b.stop_loss_price, sp);
      const tp = checkPriceStr(b.take_profit_price, sp);
      if (sp.exec === 'instant' && reqPrice == null) throw fail(3002);
      return accept(idem, () => {
        const t = Date.now();
        const q = quote(b.instrument, t);
        const price = b.side === 'buy' ? q.ask : q.bid;
        if (sp.exec === 'instant') {
          const dev = Number(b.deviation ?? 0) * 10 ** -sp.digits;
          if (Math.abs(reqPrice - price) > dev + 1e-9) throw fail(6000);
        }
        if (!levelsOk(b.side, b.side === 'buy' ? q.bid : q.ask, sl, tp)) throw fail(5005);
        const st = accountState();
        if (Number(st.equity) - Number(st.used_margin) < marginUsd(b.instrument, vol, price)) throw fail(5006);
        return openFill(b.instrument, b.side, vol, price, sl, tp, t);
      });
    },

    placePending(args, idem) {
      const b = ExnessClient.pendingBody(args);
      const sp = specOf(b.instrument);
      if (b.side !== 'buy' && b.side !== 'sell') throw fail(3001);
      if (b.type !== 'limit' && b.type !== 'stop') throw fail(3001);
      const vol = checkVolume(b.volume, sp);
      const price = checkPriceStr(b.price, sp);
      const sl = checkPriceStr(b.stop_loss_price, sp);
      const tp = checkPriceStr(b.take_profit_price, sp);
      return accept(idem, () => {
        const t = Date.now();
        const q = quote(b.instrument, t);
        const wrongSide = b.type === 'limit'
          ? (b.side === 'buy' ? price >= q.ask : price <= q.bid)
          : (b.side === 'buy' ? price <= q.ask : price >= q.bid);
        if (wrongSide || !levelsOk(b.side, price, sl, tp)) throw fail(5005);
        const o = {
          order_id: newId(), order_type: b.type, state: 'placed', direction: b.side, instrument: b.instrument, volume: fmtV(vol),
          price: fmtP(b.instrument, price), stop_loss_price: sl == null ? null : fmtP(b.instrument, sl),
          take_profit_price: tp == null ? null : fmtP(b.instrument, tp), create_time: iso(t), update_time: iso(t), reason: 'undefined',
        };
        orders.set(o.order_id, o);
        return { orders: [{ ...o }], account_state: accountState(true) };
      });
    },

    setPositionSltp(args, idem) {
      const b = ExnessClient.sltpBody(args);
      const pos = positions.get(String(b.position_id));
      if (!pos) throw fail(3013);
      const sp = SPECS[pos.instrument];
      const sl = checkPriceStr(b.stop_loss_price, sp);
      const tp = checkPriceStr(b.take_profit_price, sp);
      return accept(idem, () => {
        if (sltpOf(pos.position_id)) throw fail(5008); // đã có lệnh sltp: phải sửa lệnh đó
        const q = quote(pos.instrument);
        if (!levelsOk(pos.direction, pos.direction === 'buy' ? q.bid : q.ask, sl, tp)) throw fail(5005);
        const t = Date.now();
        const s = {
          order_id: newId(), position_id: pos.position_id, order_type: 'sltp', state: 'placed', direction: pos.direction === 'buy' ? 'sell' : 'buy',
          instrument: pos.instrument, volume: pos.volume, stop_loss_price: sl == null ? null : fmtP(pos.instrument, sl),
          take_profit_price: tp == null ? null : fmtP(pos.instrument, tp), create_time: iso(t), update_time: iso(t), reason: 'undefined',
        };
        orders.set(s.order_id, s);
        return { orders: [{ ...s }] };
      });
    },

    modifyOrder(orderId, args, idem) {
      const o = orders.get(String(orderId));
      if (!o) throw fail(3012);
      const b = ExnessClient.modifyBody(args);
      const sp = SPECS[o.instrument];
      const price = b.price !== undefined ? checkPriceStr(b.price, sp) : undefined;
      const sl = b.stop_loss_price !== undefined ? checkPriceStr(b.stop_loss_price, sp) : undefined;
      const tp = b.take_profit_price !== undefined ? checkPriceStr(b.take_profit_price, sp) : undefined;
      return accept(idem, () => {
        if (!orders.has(o.order_id)) throw fail(3012);
        const t = Date.now();
        const q = quote(o.instrument, t);
        const newSl = sl !== undefined ? sl : numOrNull(o.stop_loss_price);
        const newTp = tp !== undefined ? tp : numOrNull(o.take_profit_price);
        if (o.order_type === 'sltp') {
          const pos = positions.get(o.position_id);
          if (!pos) throw fail(3013);
          if (!levelsOk(pos.direction, pos.direction === 'buy' ? q.bid : q.ask, newSl, newTp)) throw fail(5005);
        } else {
          const newPrice = price ?? Number(o.price);
          const wrongSide = o.order_type === 'limit'
            ? (o.direction === 'buy' ? newPrice >= q.ask : newPrice <= q.bid)
            : (o.direction === 'buy' ? newPrice <= q.ask : newPrice >= q.bid);
          if (wrongSide || !levelsOk(o.direction, newPrice, newSl, newTp)) throw fail(5005);
          if (price !== undefined) o.price = fmtP(o.instrument, price);
        }
        o.stop_loss_price = newSl == null ? null : fmtP(o.instrument, newSl);
        o.take_profit_price = newTp == null ? null : fmtP(o.instrument, newTp);
        o.update_time = iso(t);
        if (o.order_type === 'sltp' && newSl == null && newTp == null) {
          o.state = 'cancelled';
          orders.delete(o.order_id);
          archiveOrder(o, t);
        }
        return { orders: [{ ...o }] };
      });
    },

    cancelOrder(orderId, idem) {
      const o = orders.get(String(orderId));
      if (!o) throw fail(3012);
      return accept(idem, () => {
        if (!orders.has(o.order_id)) throw fail(3012);
        const t = Date.now();
        Object.assign(o, { state: 'cancelled', update_time: iso(t) });
        orders.delete(o.order_id);
        archiveOrder(o, t);
        return { orders: [{ ...o }], account_state: accountState(true) };
      });
    },

    closePosition(positionId, opts = {}, idem) {
      const pos = positions.get(String(positionId));
      if (!pos) throw fail(3013);
      const sp = SPECS[pos.instrument];
      const q0 = new URLSearchParams(ExnessClient.closeQuery(opts).slice(1));
      const vol = q0.has('volume') ? checkVolume(q0.get('volume'), sp) : Number(pos.volume);
      const reqPrice = q0.has('price') ? checkPriceStr(q0.get('price'), sp) : null;
      const rest = Math.round((Number(pos.volume) - vol) * 100) / 100;
      if (rest < -1e-9 || (rest > 1e-9 && rest < sp.min - 1e-9)) throw fail(5004);
      if (sp.exec === 'instant' && reqPrice == null) throw fail(3002);
      return accept(idem, () => {
        if (!positions.has(pos.position_id)) throw fail(3013);
        const t = Date.now();
        const q = quote(pos.instrument, t);
        const price = pos.direction === 'buy' ? q.bid : q.ask;
        if (sp.exec === 'instant') {
          const dev = Number(q0.get('deviation') ?? 0) * 10 ** -sp.digits;
          if (Math.abs(reqPrice - price) > dev + 1e-9) throw fail(6000);
        }
        return closeFill(pos, vol, price, t);
      });
    },

    // ===== Luồng sự kiện + tick giả lập =====
    start(h) {
      handlers = h;
      h.onConn('events', 'on');
      h.onConn('ticks', 'on');
      emit({ event_type: 'trading_state_snapshot', payload: { orders: [...orders.values()], positions: [...positions.values()], account_state: accountState() } });
      tickTimer = setInterval(() => {
        const t = Date.now();
        const out = [];
        for (const inst of tickSet) {
          if (!SPECS[inst]) continue;
          const q = quote(inst, t);
          const key = `${q.bid}|${q.ask}`;
          if (lastTick.get(inst) === key) continue;
          lastTick.set(inst, key);
          out.push({ instrument: inst, bid: q.bid, ask: q.ask, time: t });
        }
        if (out.length) handlers.onTicks(out);
        checkTriggers(t);
      }, 500);
      acctTimer = setInterval(() => {
        emit({ event_type: 'account_state_event', event_time: iso(Date.now()), payload: { account_state: accountState() } });
      }, 2000);
    },

    setTickInstruments(list) {
      tickSet = new Set(list);
    },

    stop() {
      clearInterval(tickTimer);
      clearInterval(acctTimer);
      handlers = null;
    },
  };
}
