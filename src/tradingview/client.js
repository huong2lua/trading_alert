import WebSocket from 'ws';
import { Emitter } from './emitter.js';
import { TradingViewError, toTvError } from './errors.js';
import { decodeFrames, encodeHeartbeat, encodePacket } from './protocol.js';
import { getAuthToken } from './auth.js';
import { ChartSession } from './chart.js';

// credentials.server: 'data' (tài khoản miễn phí, ẩn danh) hoặc 'prodata' (tài khoản trả phí)
const wsUrl = (server = 'data') => `wss://${server}.tradingview.com/socket.io/websocket?from=chart&type=chart`;
const ORIGIN = 'https://www.tradingview.com';
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';
const CONNECT_TIMEOUT_MS = 20_000;
const INACTIVITY_TIMEOUT_MS = 60_000; // server gửi heartbeat đều đặn; im lặng lâu hơn => socket treo
const CLOSE_TIMEOUT_MS = 3_000; // server không xác nhận đóng => tự huỷ socket

/**
 * Một kết nối WebSocket tới TradingView; các chart chạy chung trên kết nối này.
 * Mở kết nối ngay khi tạo; gói tin được xếp hàng đến khi đã gửi auth token.
 * `ready`: Promise resolve khi sẵn sàng, reject nếu lỗi trước đó.
 * Sự kiện: 'error' (TradingViewError), 'close' (code, reason). Luôn gọi close() khi xong.
 */
export class TradingViewClient extends Emitter {
  ready;
  #ws;
  #sessions = new Map(); // id session -> { onPacket, onClose }
  #queue = [];
  #authToken;
  #authenticated = false;
  #authAbort = new AbortController();
  #closed = false;
  #closing = false;
  #closeRequested = false;
  #failure;
  #resolveReady;
  #rejectReady;
  #readyTimer;
  #idleTimer;
  #idleTimeout;
  #lastActivity = 0;
  #closeWaiters = [];

  constructor({ credentials, connectTimeoutMs = CONNECT_TIMEOUT_MS, inactivityTimeoutMs = INACTIVITY_TIMEOUT_MS } = {}) {
    super();
    this.#idleTimeout = inactivityTimeoutMs;
    this.ready = new Promise((resolve, reject) => {
      this.#resolveReady = resolve;
      this.#rejectReady = reject;
    });
    this.ready.catch(() => {}); // không ai await thì cũng không thành unhandled rejection
    this.#readyTimer = setTimeout(() => {
      this.#fail(new TradingViewError('TIMEOUT', `Kết nối chưa sẵn sàng sau ${connectTimeoutMs} ms`));
    }, connectTimeoutMs);

    this.#ws = new WebSocket(wsUrl(credentials?.session ? credentials.server : 'data'), {
      headers: {
        Origin: ORIGIN,
        'User-Agent': USER_AGENT,
        'Accept-Language': 'en-US,en;q=0.9',
        'Cache-Control': 'no-cache',
        Pragma: 'no-cache',
      },
    });
    this.#ws.on('open', () => this.#onOpen());
    this.#ws.on('message', (data) => this.#onMessage(data.toString('utf8')));
    this.#ws.on('close', (code, reason) => this.#onClose(code, reason.toString()));
    this.#ws.on('error', (err) => {
      if (!this.#closing) this.#fail(new TradingViewError('CONNECTION_ERROR', `Lỗi WebSocket: ${err.message}`, { cause: err }));
    });

    if (credentials?.session) {
      getAuthToken(credentials, this.#authAbort.signal).then(
        (token) => {
          if (this.#closed || this.#closing) return;
          this.#authToken = token;
          this.#authenticate();
        },
        (err) => {
          if (this.#closed || this.#closing) return;
          this.#fail(new TradingViewError('AUTH_ERROR', `Lỗi đăng nhập: ${toTvError(err).message}`, { cause: err }));
        },
      );
    } else {
      this.#authToken = 'unauthorized_user_token'; // ẩn danh
    }
  }

  /** Đã close() hoặc mất kết nối */
  get isClosed() {
    return this.#closed;
  }

  createChart() {
    return new ChartSession(this);
  }

  /** Gửi một lệnh lên server (xếp hàng nếu chưa sẵn sàng) */
  send(method, params = []) {
    if (this.#closed) throw new TradingViewError('INVALID_STATE', `Không gửi được '${method}': kết nối đã đóng`);
    this.#queue.push(encodePacket(method, params));
    this.#flush();
  }

  /** Session (chart) đăng ký nhận các gói tin có p[0] là id của nó */
  registerSession(id, handler) {
    this.#sessions.set(id, handler);
  }

  unregisterSession(id) {
    this.#sessions.delete(id);
  }

  /** Đóng kết nối, resolve khi socket đã đóng. Gọi nhiều lần không sao */
  close() {
    if (this.#closed) return Promise.resolve();
    return new Promise((resolve) => {
      this.#closeWaiters.push(resolve);
      this.#closeRequested = true;
      if (this.#closing) return;
      this.#closing = true;
      this.#authAbort.abort();
      setTimeout(() => this.#forceClose(1000, 'Hết thời gian chờ đóng'), CLOSE_TIMEOUT_MS).unref();
      this.#closeSocket();
    });
  }

  get #wsOpen() {
    return this.#ws.readyState === WebSocket.OPEN;
  }

  #closeSocket() {
    const ws = this.#ws;
    if (ws.readyState === WebSocket.CLOSED) return;
    if (ws.readyState === WebSocket.CONNECTING) ws.terminate();
    else ws.close();
  }

  #onOpen() {
    this.#lastActivity = Date.now();
    this.#watchIdle(this.#idleTimeout);
    this.#authenticate();
  }

  #watchIdle(delay) {
    if (!(this.#idleTimeout > 0) || this.#closed) return;
    this.#idleTimer = setTimeout(() => {
      const idle = Date.now() - this.#lastActivity;
      if (idle < this.#idleTimeout) return this.#watchIdle(this.#idleTimeout - idle);
      this.#fail(new TradingViewError('CONNECTION_ERROR', `Server không gửi dữ liệu trong ${idle} ms`), true);
    }, delay);
    this.#idleTimer.unref();
  }

  #authenticate() {
    if (this.#authenticated || !this.#authToken || !this.#wsOpen || this.#closing) return;
    this.#ws.send(encodePacket('set_auth_token', [this.#authToken]));
    this.#authenticated = true;
    clearTimeout(this.#readyTimer);
    this.#resolveReady();
    this.#flush();
  }

  #flush() {
    while (this.#authenticated && this.#wsOpen && this.#queue.length > 0) this.#ws.send(this.#queue.shift());
  }

  #onMessage(text) {
    if (this.#closed) return;
    this.#lastActivity = Date.now();
    for (const frame of decodeFrames(text)) {
      if (frame.type === 'heartbeat') {
        if (this.#wsOpen) this.#ws.send(encodeHeartbeat(frame.id));
        continue;
      }
      if (frame.type !== 'packet') continue; // tin chào hoặc khung hỏng
      const { packet } = frame;
      if (packet.m === 'protocol_error') {
        const reason = String(packet.p[0] ?? '');
        const hint = reason.includes('pro on free cluster') ? ' (tài khoản trả phí: đặt TV_SERVER=prodata trong .env)' : '';
        this.emit('error', new TradingViewError('PROTOCOL_ERROR', `Lỗi giao thức: ${reason}${hint}`, { details: packet.p }));
        this.#closeSocket();
        continue;
      }
      const sessionId = packet.p[0];
      if (typeof sessionId === 'string') this.#sessions.get(sessionId)?.onPacket(packet);
    }
  }

  // unresponsive: server không còn phản hồi => huỷ socket luôn, không chờ bắt tay đóng
  #fail(error, unresponsive = false) {
    if (this.#closed) return;
    clearTimeout(this.#readyTimer);
    const wasReady = this.#authenticated;
    this.#failure ??= error;
    this.#rejectReady(error);
    // Chưa sẵn sàng thì `ready` đã reject với lỗi này: chỉ báo cho ai đang nghe 'error'
    if (wasReady || this.hasListeners('error')) this.emit('error', error);
    this.#closing = true;
    this.#authAbort.abort();
    if (unresponsive) this.#ws.terminate();
    else this.#closeSocket();
    // Có lúc socket không bắn 'close' sau khi bắt tay lỗi
    setTimeout(() => this.#forceClose(undefined, error.message), CLOSE_TIMEOUT_MS).unref();
  }

  #forceClose(code, reason) {
    if (this.#closed) return;
    this.#ws.terminate();
    this.#onClose(code, reason);
  }

  #onClose(code, reason) {
    if (this.#closed) return;
    this.#closed = true;
    this.#authenticated = false;
    this.#authAbort.abort();
    clearTimeout(this.#readyTimer);
    clearTimeout(this.#idleTimer);
    const cause = this.#failure;
    const why = cause?.message ?? reason;
    const error = new TradingViewError('DISCONNECTED', `Kết nối đã đóng${why ? `: ${why}` : ''}`, {
      details: { code, reason },
      cause,
    });
    this.#rejectReady(error);
    // expected = do mình gọi close(): chart không báo lỗi
    for (const session of [...this.#sessions.values()]) session.onClose?.(error, this.#closeRequested);
    this.#sessions.clear();
    this.#queue.length = 0;
    this.emit('close', code, reason);
    for (const resolve of this.#closeWaiters.splice(0)) resolve();
  }
}
