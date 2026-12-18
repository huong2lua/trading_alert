import WebSocket from 'ws';
import { EXN_DEFAULT_DEVIATION } from '../config.js';
import { staleWatchdog } from '../market.js';
import { tagged } from '../log.js';
import { getClient, errText } from './client.js';

// =====================
// Giá realtime qua WebSocket ticks (phần ticks của Hub trong server.js của web terminal, đã chạy thật):
// - 1 kết nối luôn mở cho cả bot (mỗi tài khoản tối đa 5 kết nối WS), handshake ký như GET kèm subprotocol (client.js);
// - chỉ subscribe tên có trên tài khoản (tên không tồn tại bị tính strike), kèm send-last-ticks-on-subscribe,
//   subscribe lại sau mỗi lần kết nối lại; giữ tick mới nhất mỗi instrument;
// - tick là object trần { instrument, bid, ask, timestamp }, server gửi tối đa 1 tick/500 ms mỗi instrument;
// - mất kết nối => kết nối lại sau 1 s·2ⁿ (tối đa 30 s); thị trường vàng đang mở mà 2 phút không có tick => coi như treo.
// =====================
const FRESH_MS = 120_000; // tick cũ hơn => không dùng (như web terminal)
const WAIT_MS = 3_000; // chưa có tick => chờ tối đa
const CANDLE_MAX_AGE_MS = 3 * 60_000; // giá dự phòng: nến M1 mở trong 3 phút gần nhất
const STALE_MS = 120_000;
const WATCHDOG_TICK_MS = 30_000;

const info = tagged('[EXNESS]'); // chỉ in khi LOG=1

let ws = null;
let started = false;
let retry = 0;
let reconnectTimer = null;
let msgId = 0;
let lastErr = '';
let watchdog = null;
const wanted = new Set(); // instrument cần giá
const subs = new Set(); // instrument đã subscribe trên kết nối hiện tại
const last = new Map(); // instrument -> { bid, ask, at }
const waiters = new Map(); // instrument -> Set<(tick | null) => void>

// Lỗi lặp lại mỗi lần kết nối lại (sai key, mất mạng...) chỉ in khi khác lần trước, để không ngập log
function logErr(msg) {
  if (msg === lastErr) return void info(msg);
  lastErr = msg;
  console.error(`[EXNESS] ${msg}`);
}

// Giá market data (tick, nến) là số double trong JSON, có lúc dính đuôi lẻ (3630.9120000000003): bỏ đuôi
const cleanPrice = (v) => Number(Number(v).toFixed(8));

function send(sock, body) {
  if (sock?.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ id: `fx-${++msgId}`, ...body }));
}

function syncSubs() {
  if (ws?.readyState !== WebSocket.OPEN) return;
  const add = [...wanted].filter((i) => !subs.has(i));
  if (!add.length) return;
  send(ws, { subscribe: { event: 'ticks', instruments: add, 'send-last-ticks-on-subscribe': true } });
  for (const i of add) subs.add(i);
  info(`Subscribe ticks: ${add.join(', ')}`);
}

function onTick(msg) {
  const bid = cleanPrice(msg.bid);
  const ask = cleanPrice(msg.ask);
  if (!(bid > 0 && ask > 0)) return;
  const ts = Date.parse(msg.timestamp);
  const tick = { bid, ask, at: Number.isFinite(ts) ? ts : Date.now() };
  last.set(msg.instrument, tick);
  watchdog?.touch();
  for (const w of [...(waiters.get(msg.instrument) ?? [])]) w(tick);
}

function scheduleReconnect() {
  clearTimeout(reconnectTimer);
  const n = Math.min(retry++, 5);
  reconnectTimer = setTimeout(connect, Math.min(30_000, 1000 * 2 ** n) + Math.random() * 500);
  reconnectTimer.unref();
}

async function connect() {
  reconnectTimer = null;
  let sock;
  try {
    const client = getClient();
    await client.discover();
    sock = client.openStream('ticks');
  } catch (err) {
    logErr(`Không mở được stream ticks: ${errText(err)}`);
    return scheduleReconnect();
  }
  ws = sock;
  subs.clear();

  sock.on('open', () => {
    retry = 0;
    lastErr = '';
    info('Stream ticks đã kết nối');
    syncSubs();
  });
  sock.on('message', (buf) => {
    let msg;
    try {
      msg = JSON.parse(buf.toString());
    } catch {
      return;
    }
    if (msg?.instrument && msg.bid !== undefined) return onTick(msg);
    // Trả lời subscribe: { id, code: 200 } là thành công; lỗi là code khác 2xx hoặc có error_message
    const code = Number(msg?.code);
    if (msg?.error_message || (msg?.code !== undefined && !(code >= 200 && code < 300))) {
      console.warn(`[EXNESS] Stream ticks báo lỗi (${msg.id ?? '-'}): ${[msg.code, msg.error_message].filter((x) => x !== undefined).join(' ')}`);
    } else info('Stream ticks:', JSON.stringify(msg).slice(0, 300));
  });
  // Handshake bị từ chối (sai chữ ký, subprotocol...): đọc lý do rồi tự hủy. Có listener này thì ws không tự đóng kết nối,
  // terminate() mới phát 'close' để kết nối lại
  sock.on('unexpected-response', (req, res) => {
    let body = '';
    res.on('data', (c) => {
      if (body.length < 1000) body += c;
    });
    res.on('end', () => {
      logErr(`Handshake stream ticks bị từ chối: HTTP ${res.statusCode} ${body.slice(0, 300)}`);
      try {
        sock.terminate();
      } catch {}
    });
  });
  sock.on('error', (err) => {
    if (!/before the connection was established/.test(err.message)) logErr(`Lỗi stream ticks: ${err.message}`);
  });
  sock.on('close', (code, reason) => {
    if (ws === sock) ws = null;
    subs.clear();
    if (code === 1008) console.warn(`[EXNESS] Stream ticks bị đóng vì vi phạm chính sách (1008) ${reason}`);
    else info(`Stream ticks đóng (${code}${reason?.length ? ` ${reason}` : ''})`);
    scheduleReconnect();
  });
}

/** Cần giá các instrument này: lần đầu mở stream, sau đó subscribe thêm. Không throw */
export function wantTicks(instruments) {
  for (const i of instruments) if (i) wanted.add(i);
  if (started) return syncSubs();
  started = true;
  watchdog = staleWatchdog(STALE_MS, WATCHDOG_TICK_MS, (idle) => {
    if (ws?.readyState !== WebSocket.OPEN) return;
    console.warn(`[EXNESS] Stream ticks ${Math.round(idle / 1000)} s không có tick lúc thị trường mở, kết nối lại`);
    ws.terminate();
  });
  connect();
}

/** Stream có đang mở không và đã subscribe bao nhiêu instrument (cho /acc) */
export const tickStatus = () => ({ open: ws?.readyState === WebSocket.OPEN, instruments: subs.size });

/** Tick mới nhất của instrument nếu còn mới (≤ 2 phút), không thì null. Không chờ, không gọi API */
export function peekQuote(instrument) {
  const t = last.get(instrument);
  return t && Date.now() - t.at <= FRESH_MS ? t : null;
}

function waitTick(instrument, ms) {
  return new Promise((resolve) => {
    let set = waiters.get(instrument);
    if (!set) waiters.set(instrument, (set = new Set()));
    const done = (tick) => {
      clearTimeout(timer);
      set.delete(done);
      if (!set.size && waiters.get(instrument) === set) waiters.delete(instrument);
      resolve(tick);
    };
    const timer = setTimeout(() => done(null), ms);
    set.add(done);
  });
}

const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

// Giá dự phòng: close bid/ask của nến M1 mới nhất (API trả cả nến đang chạy), chỉ khi nến mở trong 3 phút gần nhất
async function candleQuote(instrument) {
  const now = Date.now();
  const r = await getClient().candles({ instrument, timeframe: 'M1', price_type: 'both', from: iso(now - 5 * 60_000), count: 10 });
  const c = Array.isArray(r?.candles) ? r.candles.at(-1) : null;
  const at = Date.parse(c?.time);
  const bid = cleanPrice(c?.bid?.close);
  const ask = cleanPrice(c?.ask?.close);
  return now - at <= CANDLE_MAX_AGE_MS && bid > 0 && ask > 0 ? { bid, ask, at } : null;
}

/**
 * Giá hiện tại { bid, ask, at, src } của instrument: tick ≤ 2 phút => dùng ngay; chưa có => subscribe rồi chờ tối đa 3 s;
 * vẫn không có => nến M1 qua REST; hết cách => throw "chưa có giá realtime" (thị trường đóng cửa hoặc stream chưa kết nối).
 */
export async function quote(instrument) {
  const t = peekQuote(instrument);
  if (t) return { ...t, src: 'ws' };
  wantTicks([instrument]);
  const got = await waitTick(instrument, WAIT_MS);
  if (got && Date.now() - got.at <= FRESH_MS) return { ...got, src: 'ws' };
  const c = await candleQuote(instrument).catch((err) => {
    info(`Không lấy được nến M1 ${instrument}: ${errText(err)}`);
    return null;
  });
  if (c) return { ...c, src: 'M1' };
  throw new Error(`chưa có giá realtime ${instrument} (thị trường đóng cửa hoặc stream chưa kết nối)`);
}

/**
 * Tham số khớp lệnh instant (như web terminal): cặp exec_mode instant bắt buộc gửi giá yêu cầu (mua: ask, bán: bid) kèm độ
 * trượt (point) = EXN_DEFAULT_DEVIATION, hoặc max(20, 2× spread). Cặp khớp kiểu market => {}.
 * side: chiều của giao dịch sắp khớp ('buy' | 'sell'); đóng position BUY là 'sell'. q: { bid, ask }.
 */
export function instantParams(spec, side, q) {
  if (!spec.instant) return {};
  const spreadPts = Math.round((q.ask - q.bid) / spec.point);
  const deviation = EXN_DEFAULT_DEVIATION > 0 ? EXN_DEFAULT_DEVIATION : Math.max(20, spreadPts * 2);
  return { price: (side === 'buy' ? q.ask : q.bid).toFixed(spec.digits), deviation: String(Math.max(0, Math.round(deviation))) };
}
