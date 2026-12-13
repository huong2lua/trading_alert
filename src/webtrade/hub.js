// SSE tới trình duyệt: danh sách kết nối, phát event cho mọi tab/thiết bị, gom tick theo chu kỳ
import { TICK_FLUSH_MS, CLOCK_MS } from './config.js';
import { isAuthed } from './auth.js';

const clients = new Set(); // { req, res }
let pendingTicks = new Map(); // instrument -> [bid, ask, ms, high, low]
const MAX_BUFFER = 1 << 20; // client đọc chậm, đệm quá 1 MB => cắt, trình duyệt tự kết nối lại và nhận hello mới

// JSON.stringify không sinh xuống dòng thật nên data luôn nằm trên 1 dòng
const sse = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

function write(c, chunk) {
  if (c.res.writableLength > MAX_BUFFER) {
    c.res.end();
    clients.delete(c);
    return;
  }
  c.res.write(chunk);
}

export function openStream(req, res, hello) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no', // nginx không gom buffer
  });
  res.write(`retry: 3000\n\n${sse('hello', hello)}`);
  const c = { req, res };
  clients.add(c);
  res.on('close', () => clients.delete(c));
}

export function broadcast(event, data) {
  if (!clients.size) return;
  const chunk = sse(event, data);
  for (const c of clients) write(c, chunk);
}

export const clientCount = () => clients.size;

export function closeAll() {
  for (const c of clients) c.res.end();
  clients.clear();
}

export function queueTick(instrument, tick) {
  pendingTicks.set(instrument, tick);
}

setInterval(() => {
  if (!pendingTicks.size) return;
  const data = Object.fromEntries(pendingTicks);
  pendingTicks = new Map();
  broadcast('ticks', data);
}, TICK_FLUSH_MS).unref();

// Keepalive + giờ server (trình duyệt bù lệch đồng hồ cho ts của lệnh). Phiên hết hạn thì đóng luồng
setInterval(() => {
  for (const c of clients) {
    if (!isAuthed(c.req)) {
      c.res.end();
      clients.delete(c);
    }
  }
  broadcast('clock', { now: Date.now() });
}, CLOCK_MS).unref();
