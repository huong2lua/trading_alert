// Exness thật: REST qua ExnessClient (src/exness/client.js) + 2 WebSocket (events, ticks) tự kết nối lại.
// WebSocket hỏng liên tục thì chuyển sang hỏi REST định kỳ cho tới khi kết nối lại được.
// Dạng gói tin WS chưa được xác nhận bằng tài khoản thật (chạy exness-ws-check.js), nên phần đọc tick chấp nhận nhiều dạng
import WebSocket from 'ws';
import { randomUUID } from 'node:crypto';
import { getClient } from '../exness/trader.js';
import { pace } from './market.js';
import { viError } from './public/js/errors.js';

const PING_MS = 20_000;
const EVENTS_STALE_MS = 20_000; // luồng events có account_state_event mỗi 2 giây: im quá lâu là đã đứt
const BACKOFF_MAX_MS = 30_000;
const FAILS_BEFORE_POLL = 5;
const POLL_SNAPSHOT_MS = 3000;
const POLL_TICK_MS = 1000; // 1 request nến/giây cho giá dự phòng, chừa phần còn lại cho chart

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Lấy mọi tick trong 1 gói tin: object đơn, mảng, hoặc bọc trong payload/data/ticks
export function parseTicks(msg) {
  const out = [];
  const visit = (x, depth) => {
    if (!x || depth > 3) return;
    if (Array.isArray(x)) {
      for (const y of x) visit(y, depth + 1);
      return;
    }
    if (typeof x !== 'object') return;
    if (typeof x.instrument === 'string' && x.bid != null && x.ask != null) {
      const time = Date.parse(x.timestamp ?? x.time ?? '');
      out.push({ instrument: x.instrument, bid: Number(x.bid), ask: Number(x.ask), time: Number.isFinite(time) ? time : Date.now() });
      return;
    }
    for (const k of ['payload', 'data', 'ticks', 'tick']) if (x[k]) visit(x[k], depth + 1);
  };
  visit(msg, 0);
  return out;
}

// 1 kết nối WebSocket có ký handshake, ping, tự kết nối lại với backoff + jitter
class Stream {
  constructor(name, client, { onOpen, onMessage, onStatus, staleMs = 0 }) {
    Object.assign(this, { name, client, onOpen, onMessage, onStatus, staleMs });
    this.ws = null;
    this.fails = 0;
    this.stopped = false;
    this.timer = null;
    this.ping = null;
    this.lastMsg = 0;
    this.minDelay = 0; // bị 429 lúc handshake => đợi lâu hơn
  }

  start() {
    this.stopped = false;
    this.connect();
  }

  async connect() {
    if (this.stopped) return;
    let params;
    try {
      params = await this.client.wsParams(this.name);
    } catch (err) {
      console.warn(`[WEBTRADE] WS ${this.name}: không lấy được access point: ${err.message}`);
      return this.retry();
    }
    const ws = new WebSocket(params.url, { headers: params.headers, handshakeTimeout: 15_000 });
    this.ws = ws;
    ws.on('open', () => {
      this.fails = 0;
      this.minDelay = 0;
      this.lastMsg = Date.now();
      console.log(`[WEBTRADE] WS ${this.name}: đã kết nối`);
      this.onStatus('on');
      this.ping = setInterval(() => {
        if (this.staleMs && Date.now() - this.lastMsg > this.staleMs) {
          console.warn(`[WEBTRADE] WS ${this.name}: im lặng quá ${this.staleMs / 1000}s, kết nối lại`);
          ws.terminate();
          return;
        }
        if (ws.readyState !== WebSocket.OPEN) return;
        if (this.waitingPong) {
          console.warn(`[WEBTRADE] WS ${this.name}: không nhận được pong, kết nối lại`);
          ws.terminate();
          return;
        }
        this.waitingPong = true;
        ws.ping();
      }, PING_MS);
      this.onOpen(ws);
    });
    ws.on('pong', () => {
      this.waitingPong = false;
    });
    ws.on('message', (data) => {
      this.lastMsg = Date.now();
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      // WsErrorResponse: { id, code, error_message }
      if (msg && msg.code != null && msg.error_message && !msg.event_type) {
        console.warn(`[WEBTRADE] WS ${this.name}: lỗi ${msg.code} ${msg.error_message} (${viError(msg.code, msg.error_message)})`);
        return;
      }
      this.onMessage(msg);
    });
    // Handshake không ra 101 (sai chữ ký, sai quyền, 429...): đọc body để log rồi huỷ; terminate() phát close => retry
    ws.on('unexpected-response', (req, res) => {
      let body = '';
      let done = false;
      const end = () => {
        if (done) return;
        done = true;
        console.warn(`[WEBTRADE] WS ${this.name}: handshake bị từ chối HTTP ${res.statusCode} ${body.trim().slice(0, 300)}`);
        if (res.statusCode === 429) this.minDelay = BACKOFF_MAX_MS;
        if (res.statusCode === 401 || res.statusCode === 403) this.client.accessPoint = null; // lần sau discovery lại
        ws.terminate();
      };
      res.on('data', (c) => {
        if (body.length < 500) body += c;
      });
      res.on('end', end);
      res.on('error', end);
      setTimeout(end, 5000).unref();
    });
    ws.on('error', (err) => {
      console.warn(`[WEBTRADE] WS ${this.name}: ${err.message}`);
    });
    ws.on('close', () => {
      clearInterval(this.ping);
      this.waitingPong = false;
      if (this.ws === ws) this.ws = null;
      this.retry();
    });
  }

  retry() {
    if (this.stopped) return;
    this.fails++;
    this.onStatus('off', this.fails);
    const base = Math.min(BACKOFF_MAX_MS, 1000 * 2 ** Math.min(this.fails - 1, 5));
    const delay = Math.max(this.minDelay, base * (0.6 + Math.random() * 0.4));
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.connect(), delay);
  }

  send(obj) {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(obj));
    return true;
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    clearInterval(this.ping);
    this.ws?.terminate();
  }
}

export function createUpstream() {
  const c = getClient(); // thiếu EXNESS_* thì ném lỗi ngay, server.js báo rõ
  let handlers = null;
  let tickList = []; // mã cần tick (state.js quyết định)
  let subscribed = new Set(); // mã đã subscribe trên kết nối ticks hiện tại
  let events = null;
  let tickStream = null;
  let pollSnapTimer = null;
  let pollTickTimer = null;
  let pollIdx = 0;

  function subscribeTicks(list) {
    const add = list.filter((i) => !subscribed.has(i));
    if (!add.length) return;
    if (tickStream?.send({ id: randomUUID(), subscribe: { event: 'ticks', instruments: add } })) {
      for (const i of add) subscribed.add(i);
    }
  }

  // ===== Dự phòng khi WS hỏng: snapshot 3 giây/lần, giá từ nến M1 (bid + ask trong 1 request) =====
  function startSnapshotPoll() {
    if (pollSnapTimer) return;
    console.warn('[WEBTRADE] Luồng events hỏng liên tục: chuyển sang đọc snapshot REST mỗi 3 giây');
    handlers.onConn('events', 'poll');
    const loop = async () => {
      try {
        await handlers.pollSnapshot();
      } catch (err) {
        console.warn(`[WEBTRADE] Đọc snapshot lỗi: ${err.message}`);
      }
      if (pollSnapTimer) pollSnapTimer = setTimeout(loop, POLL_SNAPSHOT_MS);
    };
    pollSnapTimer = setTimeout(loop, 0);
  }
  function stopSnapshotPoll() {
    clearTimeout(pollSnapTimer);
    pollSnapTimer = null;
  }

  function startTickPoll() {
    if (pollTickTimer) return;
    console.warn('[WEBTRADE] Luồng ticks hỏng liên tục: lấy giá từ nến M1 qua REST');
    handlers.onConn('ticks', 'poll');
    const loop = async () => {
      const list = tickList;
      if (list.length) {
        const instrument = list[pollIdx++ % list.length];
        try {
          await pace('getCandleHistory');
          const now = Date.now();
          const data = await c.getCandles({ instrument, timeframe: 'M1', from: now - 3 * 60_000, to: now + 60_000, priceType: 'both' });
          const last = data?.candles?.at(-1);
          if (last?.bid && last?.ask) handlers.onTicks([{ instrument, bid: last.bid.close, ask: last.ask.close, time: now }]);
        } catch (err) {
          console.warn(`[WEBTRADE] Lấy giá dự phòng ${instrument} lỗi: ${err.message}`);
        }
      }
      if (pollTickTimer) pollTickTimer = setTimeout(loop, POLL_TICK_MS);
    };
    pollTickTimer = setTimeout(loop, 0);
  }
  function stopTickPoll() {
    clearTimeout(pollTickTimer);
    pollTickTimer = null;
  }

  return {
    getAccount: () => c.getAccount(),
    getLimits: () => c.getLimits(),
    getInstruments: () => c.getInstruments(),
    getConditions: (i) => c.getConditions(i),
    getCandles: (q) => c.getCandles(q),
    getSnapshot: () => c.getSnapshot(),
    getOperation: (id) => c.getOperation(id),
    getDealsHistory: (q) => c.getDealsHistory(q),
    getOrdersHistory: (q) => c.getOrdersHistory(q),
    openPosition: (args, idem) => c.openPosition(args, idem),
    placePending: (args, idem) => c.placePending(args, idem),
    setPositionSltp: (args, idem) => c.setPositionSltp(args, idem),
    modifyOrder: (orderId, args, idem) => c.modifyOrder(orderId, args, idem),
    cancelOrder: (orderId, idem) => c.cancelOrder(orderId, idem),
    closePosition: (positionId, opts, idem) => c.closePosition(positionId, opts, idem),

    // h = { onEvent, onTicks, onConn(stream, 'on'|'off'|'poll'), pollSnapshot }
    start(h) {
      handlers = h;
      events = new Stream('events', c, {
        staleMs: EVENTS_STALE_MS,
        onOpen: () => {
          stopSnapshotPoll();
          // sau subscribe transactions, server gửi trading_state_snapshot làm mốc mới
          events.send({ id: randomUUID(), subscribe: { event: 'transactions' } });
          events.send({ id: randomUUID(), subscribe: { event: 'account_state' } });
        },
        onMessage: (msg) => {
          if (msg?.event_type) handlers.onEvent(msg);
        },
        onStatus: (s, fails) => {
          if (s === 'on') return handlers.onConn('events', 'on');
          if (fails >= FAILS_BEFORE_POLL) startSnapshotPoll();
          else if (!pollSnapTimer) handlers.onConn('events', 'off');
        },
      });
      tickStream = new Stream('ticks', c, {
        onOpen: () => {
          stopTickPoll();
          subscribed = new Set();
          subscribeTicks(tickList);
        },
        onMessage: (msg) => {
          const list = parseTicks(msg);
          if (list.length) handlers.onTicks(list);
        },
        onStatus: (s, fails) => {
          if (s === 'on') return handlers.onConn('ticks', 'on');
          if (fails >= FAILS_BEFORE_POLL) startTickPoll();
          else if (!pollTickTimer) handlers.onConn('ticks', 'off');
        },
      });
      events.start();
      // 2 handshake cách nhau 1 chút cho khỏi đụng giới hạn tốc độ kết nối
      sleep(500).then(() => tickStream.start());
    },

    // Spec không có lệnh huỷ đăng ký tick: mã bỏ đi vẫn nhận tới lần kết nối lại (state.js lọc bỏ)
    setTickInstruments(list) {
      tickList = [...list];
      subscribeTicks(tickList);
    },

    stop() {
      stopSnapshotPoll();
      stopTickPoll();
      events?.stop();
      tickStream?.stop();
    },
  };
}
