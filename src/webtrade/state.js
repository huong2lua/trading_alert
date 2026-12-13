// Trạng thái giao dịch chuẩn ở server: vị thế, lệnh, tài khoản, giá, H/L trong ngày.
// Áp sự kiện của luồng events (Exness thật hoặc giả lập), đối chiếu lại bằng snapshot REST,
// chờ kết quả operation cho trade.js, sinh thông báo tiếng Việt và phát SSE cho trình duyệt
import { broadcast, queueTick } from './hub.js';
import { getInfo, cachedInfo, candles, accountCurrency, pace, instrumentNames } from './market.js';
import { getWatchlist } from './prefs.js';
import { viError } from './public/js/errors.js';
import {
  RECONCILE_DELAY_MS, OUTCOME_TIMEOUT_MS, OUTCOME_POLL_AFTER_MS, DEFAULT_WATCHLIST,
} from './config.js';

const ACTIVE = new Set(['placed', 'pending_new']); // trạng thái lệnh còn hiệu lực
const PENDING_TYPES = new Set(['limit', 'stop']);
const DAY_MS = 86_400_000;
const RECENT_TTL_MS = 60_000;

let up = null;
const positions = new Map(); // position_id -> Position (đúng dạng spec)
const orders = new Map(); // order_id -> Order còn hiệu lực: limit/stop và sltp (SL/TP của vị thế)
let acct = null; // { balance, equity, margin, leverage }
const ticks = new Map(); // mã -> { bid, ask, time }
const daily = new Map(); // mã -> { day, high, low } (theo Bid, ngày UTC)
const conn = { events: 'off', ticks: 'off' };
let seq = 0; // tăng mỗi khi có sự kiện giao dịch: snapshot REST đọc song song với sự kiện mới thì bỏ
let noticeSeq = 0;

export function initState(upstream) {
  up = upstream;
}

const num = (x) => (x == null || x === '' ? null : Number(x));
const sideVi = (s) => (s === 'buy' ? 'Mua' : s === 'sell' ? 'Bán' : '');
const orderTypeVi = (o) => `${sideVi(o.direction)} ${o.order_type === 'limit' ? 'Limit' : 'Stop'}`;
// cùng kiểu với giao diện: dấu trừ ASCII, tách nghìn bằng dấu cách (10 020.00)
function money(x, ccy) {
  const n = Number(x) || 0;
  const abs = Math.abs(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${n > 0 ? '+' : n < 0 ? '-' : ''}${abs} ${ccy || accountCurrency()}`;
}

// ===== Dạng gửi trình duyệt =====
function accountView() {
  if (!acct) return null;
  return { ...acct, currency: accountCurrency() };
}

export function positionsList() {
  const sltpByPos = new Map();
  for (const o of orders.values()) if (o.order_type === 'sltp' && o.position_id) sltpByPos.set(String(o.position_id), o);
  return [...positions.values()]
    .map((p) => {
      const id = String(p.position_id);
      const s = sltpByPos.get(id);
      return {
        id,
        instrument: p.instrument,
        side: p.direction,
        volume: num(p.volume),
        openPrice: num(p.open_price),
        time: Date.parse(p.create_time) || null,
        swap: num(p.swap) ?? 0,
        commission: num(p.commission) ?? 0,
        sl: num(s?.stop_loss_price),
        tp: num(s?.take_profit_price),
        sltpId: s ? String(s.order_id) : null,
      };
    })
    .sort((a, b) => a.time - b.time);
}

export function ordersList() {
  return [...orders.values()]
    .filter((o) => PENDING_TYPES.has(o.order_type))
    .map((o) => ({
      id: String(o.order_id),
      instrument: o.instrument,
      type: o.order_type,
      side: o.direction,
      volume: num(o.volume),
      price: num(o.price),
      sl: num(o.stop_loss_price),
      tp: num(o.take_profit_price),
      time: Date.parse(o.create_time) || null,
      state: o.state,
    }))
    .sort((a, b) => a.time - b.time);
}

export const view = () => ({ account: accountView(), positions: positionsList(), orders: ordersList() });
export const position = (id) => positionsList().find((p) => p.id === id) ?? null;
export const pendingOrder = (id) => ordersList().find((o) => o.id === id) ?? null;
export const tickOf = (i) => ticks.get(i) ?? null;
export const connState = () => ({ ...conn });

export function ticksPayload() {
  const out = {};
  for (const [i, t] of ticks) {
    if (!wanted.has(i)) continue;
    const d = daily.get(i);
    out[i] = [t.bid, t.ask, t.time, d?.high ?? null, d?.low ?? null];
  }
  return out;
}

// Gom nhiều thay đổi trong cùng 1 vòng event loop thành 1 lần gửi
let pushPending = false;
let lastPushed = '';
function pushState() {
  if (pushPending) return;
  pushPending = true;
  setImmediate(() => {
    pushPending = false;
    const v = view();
    const key = JSON.stringify([v.positions, v.orders]);
    if (key !== lastPushed) {
      lastPushed = key;
      broadcast('state', v);
      refreshWanted();
    } else broadcast('account', v.account);
  });
}

function setAccount(a) {
  if (!a) return;
  acct = {
    balance: num(a.balance) ?? acct?.balance ?? 0,
    equity: num(a.equity) ?? acct?.equity ?? 0,
    margin: num(a.used_margin) ?? acct?.margin ?? 0,
    leverage: a.leverage ?? acct?.leverage ?? null,
  };
}

// ===== Áp sự kiện =====
function applySnapshot(s) {
  positions.clear();
  orders.clear();
  for (const p of s?.positions ?? []) if (p.state !== 'closed') positions.set(String(p.position_id), p);
  for (const o of s?.orders ?? []) if (!o.state || ACTIVE.has(o.state)) orders.set(String(o.order_id), o);
  setAccount(s?.account_state);
  pushState();
}

function applyTransaction(ev) {
  seq++;
  const p = ev.payload ?? {};
  const status = ev.status ?? 'success';
  const idem = ev.client_request_id ?? null;
  const opId = ev.operation_id != null ? String(ev.operation_id) : null;
  let notes;
  if (status === 'success') {
    notes = describe(p); // trước khi áp, để còn thấy trạng thái cũ (lệnh mới hay sửa, chiều của vị thế vừa đóng)
    for (const o of p.orders ?? []) {
      const id = String(o.order_id);
      if (ACTIVE.has(o.state)) orders.set(id, { ...orders.get(id), ...o });
      else orders.delete(id);
    }
    for (const x of p.positions ?? []) {
      const id = String(x.position_id);
      if (x.state === 'closed' || num(x.volume) === 0) positions.delete(id);
      else positions.set(id, { ...positions.get(id), ...x });
    }
    setAccount(p.account_state);
    pushState();
    scheduleReconcile();
  } else {
    notes = [{ kind: 'error', tone: 'error', text: `Bị từ chối: ${viError(ev.error_code, ev.error_message)}` }];
  }
  resolveOutcome(opId, idem, {
    status: status === 'success' ? 'ok' : status,
    code: ev.error_code ?? null,
    message: status === 'success' ? null : viError(ev.error_code, ev.error_message),
    notes: notes.map((n) => n.text),
  });
  for (const n of notes) notice(n, idem);
}

export function onEvent(msg) {
  switch (msg?.event_type) {
    case 'trading_state_snapshot':
      seq++;
      applySnapshot(msg.payload);
      break;
    case 'transaction_event':
      applyTransaction(msg);
      break;
    case 'account_state_event':
      setAccount(msg.payload?.account_state);
      broadcast('account', accountView());
      break;
    default:
      break; // instrument_event, hmr: chưa dùng
  }
}

// Thông báo tiếng Việt cho 1 transaction thành công
function describe(p) {
  const out = [];
  const deals = p.deals ?? [];
  const ords = p.orders ?? [];
  const orderById = new Map(ords.map((o) => [String(o.order_id), o]));
  const posById = new Map((p.positions ?? []).map((x) => [String(x.position_id), x]));
  for (const d of deals) {
    if (d.type === 'open') {
      out.push({ kind: 'fill', tone: d.direction, instrument: d.instrument, text: `Đã khớp: ${sideVi(d.direction)} ${d.volume} ${d.instrument} @ ${d.price}` });
    } else if (d.type === 'close') {
      const pid = String(d.position_id);
      const after = posById.get(pid);
      const before = positions.get(pid);
      const side = before?.direction ?? after?.direction ?? (d.direction === 'buy' ? 'sell' : 'buy');
      const reason = orderById.get(String(d.order_id))?.reason;
      const why = reason === 'sl' ? ' (chạm SL)' : reason === 'tp' ? ' (chạm TP)' : reason === 'so' ? ' (stop out)' : '';
      const partial = after && after.state !== 'closed' && num(after.volume) > 0;
      const amt = num(d.profit?.amount) ?? 0;
      out.push({
        kind: 'close',
        tone: amt >= 0 ? 'profit' : 'loss',
        instrument: d.instrument,
        text: `Đã đóng${partial ? ' một phần' : ''}${why}: ${sideVi(side)} ${d.volume} ${d.instrument} @ ${d.price}, ${money(amt, d.profit?.currency)}`,
      });
    } else if (d.type === 'balance') {
      const amt = num(d.profit?.amount) ?? 0;
      out.push({ kind: 'balance', tone: amt >= 0 ? 'profit' : 'loss', text: `${amt >= 0 ? 'Nạp tiền' : 'Rút tiền'}: ${money(amt, d.profit?.currency)}` });
    } else {
      const label = { swap_fee: 'Phí swap', admin_fee: 'Phí quản lý', dividend: 'Cổ tức', null_compensation: 'Bù số dư âm', exness_dollar: 'Điểm thưởng' }[d.type] ?? d.type;
      out.push({ kind: 'balance', tone: 'neutral', text: `${label}: ${money(d.profit?.amount, d.profit?.currency)}` });
    }
  }
  if (deals.some((d) => d.type === 'open' || d.type === 'close')) return out; // khớp/đóng đã nói đủ, bỏ qua SL/TP đi kèm
  const withPending = ords.some((o) => PENDING_TYPES.has(o.order_type));
  for (const o of ords) {
    const id = String(o.order_id);
    const full = { ...orders.get(id), ...o };
    if (PENDING_TYPES.has(o.order_type)) {
      const what = `${orderTypeVi(full)} ${full.volume ?? ''} ${full.instrument ?? ''}${full.price ? ` @ ${full.price}` : ''}`;
      if (ACTIVE.has(o.state)) out.push({ kind: 'order', tone: full.direction, text: `${orders.has(id) ? 'Đã sửa lệnh' : 'Đã đặt lệnh'}: ${what}` });
      else if (o.state === 'cancelled') out.push({ kind: 'order', tone: 'neutral', text: `Đã huỷ lệnh: ${what}` });
      else if (o.state === 'rejected') out.push({ kind: 'error', tone: 'error', text: `Lệnh bị từ chối: ${what}` });
    } else if (o.order_type === 'sltp' && !withPending) {
      const pid = full.position_id ? String(full.position_id) : null;
      const pos = pid ? positions.get(pid) : null;
      const label = pos ? `${pos.instrument} #${pid}` : pid ? `#${pid}` : '';
      if (ACTIVE.has(o.state)) {
        const verb = orders.has(id) ? 'Đã sửa SL/TP' : 'Đã đặt SL/TP';
        out.push({ kind: 'sltp', tone: 'neutral', text: `${verb} ${label}: SL ${full.stop_loss_price ?? '—'} · TP ${full.take_profit_price ?? '—'}` });
      } else if (o.state === 'cancelled') out.push({ kind: 'sltp', tone: 'neutral', text: `Đã xoá SL/TP ${label}` });
    }
  }
  return out;
}

function notice(n, idem) {
  broadcast('notice', { id: ++noticeSeq, time: Date.now(), idem, ...n });
  console.log(`[WEBTRADE] ${n.text}`);
}

// ===== Đối chiếu bằng snapshot REST =====
// Sự kiện có thể thiếu (vd lệnh chờ khớp mà không kèm lệnh sltp mới): đọc lại snapshot sau mỗi transaction
let reconTimer = null;
function scheduleReconcile(delay = RECONCILE_DELAY_MS) {
  clearTimeout(reconTimer);
  reconTimer = setTimeout(reconcile, delay);
}

async function reconcile() {
  const at = seq;
  try {
    await pace('getTradingStateSnapshot');
    const s = await up.getSnapshot();
    if (seq !== at) return scheduleReconcile(); // có sự kiện mới trong lúc đọc: snapshot có thể đã cũ
    applySnapshot(s);
  } catch (err) {
    console.warn(`[WEBTRADE] Đối chiếu snapshot lỗi: ${err.message}`);
  }
}

// Luồng events đứt hẳn: upstream gọi hàm này định kỳ để thay cho sự kiện
export async function pollSnapshot() {
  const at = seq;
  await pace('getTradingStateSnapshot');
  const s = await up.getSnapshot();
  if (seq === at) {
    seq++;
    applySnapshot(s);
  }
}

// ===== Chờ kết quả operation =====
// Ưu tiên transaction_event (khớp theo operation_id hoặc client_request_id = idem). Sau OUTCOME_POLL_AFTER_MS chưa thấy
// thì hỏi REST mỗi giây. Sự kiện có thể tới TRƯỚC khi REST trả ACK nên kết quả được giữ lại 60 giây trong `recent`
const waiters = new Map(); // khoá -> waiter
const recent = new Map(); // khoá -> { at, outcome }
const keysOf = (opId, idem) => [opId && `op:${opId}`, idem && `idem:${idem}`].filter(Boolean);

function resolveOutcome(opId, idem, outcome) {
  const now = Date.now();
  for (const [k, v] of recent) if (now - v.at > RECENT_TTL_MS) recent.delete(k);
  for (const k of keysOf(opId, idem)) {
    recent.set(k, { at: now, outcome });
    waiters.get(k)?.finish(outcome);
  }
}

export function waitOutcome(opId, idem) {
  const keys = keysOf(opId, idem);
  for (const k of keys) {
    const r = recent.get(k);
    if (r) return Promise.resolve(r.outcome);
  }
  return new Promise((resolve) => {
    let pollTimer = null;
    let endTimer = null;
    const w = {
      done: false,
      finish(o) {
        if (w.done) return;
        w.done = true;
        clearTimeout(pollTimer);
        clearTimeout(endTimer);
        for (const k of keys) if (waiters.get(k) === w) waiters.delete(k);
        resolve(o);
      },
    };
    for (const k of keys) waiters.set(k, w);
    const poll = async () => {
      if (w.done || !opId) return;
      try {
        await pace('getOperationStatus');
        const op = await up.getOperation(opId);
        if (op?.status === 'confirmed') return w.finish({ status: 'ok', code: null, message: null, notes: [] });
        if (op?.status === 'rejected' || op?.status === 'failed') {
          return w.finish({ status: op.status, code: op.error_code ?? null, message: viError(op.error_code, op.error_message), notes: [] });
        }
      } catch (err) {
        console.warn(`[WEBTRADE] Hỏi trạng thái operation ${opId} lỗi: ${err.message}`);
      }
      if (!w.done) pollTimer = setTimeout(poll, 1000);
    };
    pollTimer = setTimeout(poll, OUTCOME_POLL_AFTER_MS);
    endTimer = setTimeout(
      () => w.finish({ status: 'pending', code: null, message: 'Chưa có kết quả sau 30 giây, xem lại danh sách lệnh', notes: [] }),
      OUTCOME_TIMEOUT_MS,
    );
  });
}

// ===== Giá =====
let wanted = new Set(); // mã đang nhận tick: danh sách theo dõi + mã có vị thế/lệnh + cặp quy đổi tiền

function updateDaily(i, bid, time) {
  const day = Math.floor(time / DAY_MS) * DAY_MS;
  let d = daily.get(i);
  if (!d || day > d.day) {
    d = { day, high: bid, low: bid };
    daily.set(i, d);
  } else {
    if (bid > d.high) d.high = bid;
    if (bid < d.low) d.low = bid;
  }
  return d;
}

export function onTicks(list) {
  for (const t of list) {
    if (!wanted.has(t.instrument)) continue; // spec không có lệnh huỷ đăng ký tick: mã đã bỏ vẫn có thể tới
    const bid = Number(t.bid);
    const ask = Number(t.ask);
    if (!(bid > 0) || !(ask > 0)) continue;
    const time = Number.isFinite(t.time) ? t.time : Date.now();
    ticks.set(t.instrument, { bid, ask, time });
    const d = updateDaily(t.instrument, bid, time);
    queueTick(t.instrument, [bid, ask, time, d.high, d.low]);
  }
}

// H/L trong ngày lấy từ nến D1 đang chạy (tick chỉ có từ lúc server chạy)
async function loadDaily(i) {
  try {
    const list = await candles(i, 'D1', { n: 2 });
    const last = list.at(-1);
    const today = Math.floor(Date.now() / DAY_MS) * DAY_MS;
    if (!last || last[0] < today) return;
    const d = daily.get(i);
    const high = Math.max(last[2], d?.day === today ? d.high : -Infinity);
    const low = Math.min(last[3], d?.day === today ? d.low : Infinity);
    daily.set(i, { day: today, high, low });
  } catch (err) {
    console.warn(`[WEBTRADE] Không lấy được H/L ngày ${i}: ${err.message}`);
  }
}

let known = null; // Set tên mã của tài khoản; null = chưa tải được (khi đó không lọc)

export async function loadKnownNames() {
  try {
    known = new Set(await instrumentNames());
  } catch (err) {
    console.warn(`[WEBTRADE] Chưa tải được danh sách mã của tài khoản: ${err.message}`);
  }
}

// Danh sách theo dõi đang dùng. Bỏ mã tài khoản không có (vd mã mặc định khác hậu tố, đổi tài khoản);
// file đã lưu giữ nguyên, lần lưu kế tiếp từ trình duyệt mới ghi đè
export function currentWatchlist() {
  const list = getWatchlist() ?? DEFAULT_WATCHLIST;
  return known ? list.filter((i) => known.has(i)) : list;
}

export function infosPayload() {
  const out = {};
  for (const i of wanted) {
    const info = cachedInfo(i);
    if (info) out[i] = info;
  }
  return out;
}

// Tính lại danh sách mã cần tick; chạy nối tiếp, gọi dồn nhiều lần thì chỉ chạy thêm 1 lần cuối
let refreshing = null;
let refreshAgain = false;
export function refreshWanted() {
  if (refreshing) {
    refreshAgain = true;
    return refreshing;
  }
  refreshing = (async () => {
    try {
      do {
        refreshAgain = false;
        await doRefreshWanted();
      } while (refreshAgain);
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

async function doRefreshWanted() {
  const base = new Set(currentWatchlist());
  for (const p of positions.values()) if (p.instrument) base.add(p.instrument);
  for (const o of orders.values()) if (o.instrument) base.add(o.instrument);
  const all = new Set();
  const fresh = {};
  for (const i of base) {
    try {
      const had = cachedInfo(i);
      const info = await getInfo(i);
      all.add(i);
      if (!had) fresh[i] = info;
      if (info.conv?.pair) all.add(info.conv.pair);
    } catch (err) {
      console.warn(`[WEBTRADE] Bỏ qua mã ${i}: ${err.message}`);
    }
  }
  // cặp quy đổi cũng cần thông số (số chữ số lẻ) để trình duyệt hiển thị nếu người dùng mở
  for (const i of all) {
    if (cachedInfo(i)) continue;
    try {
      fresh[i] = await getInfo(i);
    } catch {
      all.delete(i);
    }
  }
  const added = [...all].filter((i) => !wanted.has(i));
  const removed = [...wanted].filter((i) => !all.has(i));
  if (!added.length && !removed.length) return;
  wanted = all;
  up.setTickInstruments([...all]);
  if (Object.keys(fresh).length) broadcast('info', fresh);
  queueDaily(added);
}

// H/L ngày tải nền, lần lượt (dùng chung giới hạn tần suất với chart), không chặn khởi động
let dailyChain = Promise.resolve();
function queueDaily(list) {
  for (const i of list) dailyChain = dailyChain.then(() => loadDaily(i));
}

export function setConn(stream, status) {
  if (conn[stream] === status) return;
  conn[stream] = status;
  broadcast('conn', { ...conn });
}
