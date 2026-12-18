import WebSocket from 'ws';
import { loadPrivateKey, signHeaders, newIdempotencyKey } from './signer.js';
import { sleep } from '../utils.js';
import {
  EXN_API_KEY,
  EXN_PRIVATE_KEY,
  EXN_ACCOUNT_ID,
  EXN_DISCOVERY_BASE_URL,
  EXN_API_BASE_URL,
  EXN_WS_SUBPROTOCOL,
} from '../config.js';

// =====================
// Client REST + WebSocket cho Exness Trader API. Chuyển từ src/exness.js của huong2lua/exness-api-terminal (đã chạy thật):
// - mọi request ký Ed25519 (signer.js); access point lấy qua discovery (Gateway trong DNS widget của Key Management),
//   hoặc điền sẵn EXN_API_BASE_URL để bỏ qua bước này;
// - Limiter giữ số request trong giới hạn của tài khoản (nạp từ GET /limits), xếp hàng FIFO;
// - chỉ GET bị 429 mới chờ Retry-After rồi thử lại 1 lần, lệnh ghi KHÔNG BAO GIỜ tự gửi lại;
// - lệnh ghi chạy bất đồng bộ: trả ACK { operation_id }, kết quả lấy bằng waitOperation (GET /operations/{id}).
// Thêm so với bản gốc: tự discovery ở request đầu tiên, NetError cho lỗi mạng/timeout, waitOperation, getClient() dùng chung.
// =====================
const USER_AGENT = 'fx-bot/1.0';
const TIMEOUT_MS = 15_000;
const FINAL = new Set(['confirmed', 'rejected', 'failed']);

export class ApiError extends Error {
  constructor(status, body) {
    const msg =
      (body && (body.error_message || body.description || body.message)) ||
      (typeof body === 'string' && body.slice(0, 200)) ||
      `HTTP ${status}`;
    super(msg);
    this.status = status;
    this.body = body;
    this.code = body && body.code;
  }
}

/** Lỗi mạng hoặc quá giờ chờ: với lệnh ghi thì KHÔNG biết lệnh đã tới server hay chưa */
export class NetError extends Error {}

/** Lỗi thành 1 dòng ngắn cho chủ bot, vd "TRADING_RULE_INVALID_PRICE_LEVELS – <mô tả> (HTTP 400)" */
export function errText(err) {
  if (err instanceof ApiError) {
    const b = err.body && typeof err.body === 'object' ? err.body : {};
    const head = [b.error_message || err.message, b.description].filter(Boolean).join(' – ');
    return head.startsWith('HTTP ') ? head : `${head} (HTTP ${err.status})`;
  }
  return err?.message ?? String(err);
}

function normalizeOrigin(url, label) {
  let u;
  try {
    u = new URL(String(url).trim());
  } catch {
    throw new Error(`${label} không phải URL hợp lệ`);
  }
  if (u.protocol !== 'https:') throw new Error(`${label} phải dùng https`);
  return u.origin;
}

function qs(params) {
  const parts = [];
  for (const [k, v] of Object.entries(params || {})) {
    if (v === undefined || v === null || v === '') continue;
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  }
  return parts.length ? `?${parts.join('&')}` : '';
}

// Giới hạn phía client theo GET /limits (mỗi thao tác mỗi giây + tổng mỗi tài khoản).
// Giá trị mặc định lấy từ /limits của tài khoản thật, loadLimits() nạp lại số đúng lúc khởi động.
const DEFAULT_RULES = [
  ['GET', /\/instruments\/[^/]+\/conditions$/, 'getInstrumentCondition', 4],
  ['GET', /\/instruments$/, 'getAvailableInstrumentList', 2],
  ['GET', /\/limits$/, 'getLimits', 2],
  ['GET', /\/account$/, 'getAccountDetails', 4],
  ['GET', /\/candles$/, 'getCandleHistory', 2],
  ['GET', /\/snapshot$/, 'getTradingStateSnapshot', 2],
  ['GET', /\/operations\//, 'getOperationStatus', 10],
  ['GET', /\/history\/accounts\/[^/]+\/orders$/, 'getOrdersHistory', 2],
  ['GET', /\/history\/accounts\/[^/]+\/deals$/, 'getDealsHistory', 2],
  ['POST', /\/positions$/, 'openPosition', 4],
  ['DELETE', /\/positions\//, 'closePosition', 4],
  ['POST', /\/orders$/, 'placePendingOrder', 4],
  ['PATCH', /\/orders\//, 'modifyOrder', 4],
  ['DELETE', /\/orders\//, 'cancelPendingOrder', 4],
];

class Limiter {
  constructor() {
    this.global = { limit: 15, windowMs: 1000 };
    this.perOp = new Map(DEFAULT_RULES.map((r) => [r[2], { limit: r[3], windowMs: 1000 }]));
    this.hits = new Map(); // key -> các mốc thời gian đã gửi
    this.chain = Promise.resolve();
  }

  opFor(method, path) {
    const p = path.split('?')[0];
    const r = DEFAULT_RULES.find(([m, re]) => m === method && re.test(p));
    return r ? r[2] : null;
  }

  configure(rest) {
    if (!rest) return;
    const g = rest.global_account_rate;
    if (g && g.limit) this.global = { limit: g.limit, windowMs: (g.window_seconds || 1) * 1000 };
    for (const m of rest.methods || []) {
      const rl = m.rate_limit;
      if (m.api_operation_id && rl && rl.limit) this.perOp.set(m.api_operation_id, { limit: rl.limit, windowMs: (rl.window_seconds || 1) * 1000 });
    }
  }

  // Xếp hàng để request được cho đi đúng thứ tự gọi (FIFO)
  acquire(op) {
    const run = this.chain.then(() => this.#acquire(op));
    this.chain = run.catch(() => {});
    return run;
  }

  async #acquire(op) {
    const margin = 60; // ms dự phòng lệch đồng hồ / độ trễ
    for (;;) {
      const now = Date.now();
      const waits = [];
      for (const [key, rule] of [['*', this.global], [op, op && this.perOp.get(op)]]) {
        if (!key || !rule) continue;
        const arr = (this.hits.get(key) || []).filter((t) => now - t < rule.windowMs + margin);
        this.hits.set(key, arr);
        if (arr.length >= rule.limit) waits.push(arr[0] + rule.windowMs + margin - now);
      }
      if (!waits.length) {
        this.hits.get('*').push(now);
        if (op && this.perOp.get(op)) this.hits.get(op).push(now);
        return;
      }
      await sleep(Math.max(...waits));
    }
  }
}

export class ExnessClient {
  /**
   * apiKey; apiSecret: 128 hex hoặc PEM PKCS#8; accountId; gatewayUrl: host discovery (DNS widget trong Key Management);
   * accessPoint: điền sẵn thì bỏ qua discovery; wsSubprotocol: '' = không gửi subprotocol khi mở WebSocket.
   */
  constructor({ apiKey, apiSecret, accountId, gatewayUrl, accessPoint, wsSubprotocol = 'exness-ws-protocol' }) {
    if (!apiKey) throw new Error('Thiếu EXN_API_KEY');
    if (!/^\d{1,20}$/.test(String(accountId || '').trim())) throw new Error('EXN_ACCOUNT_ID phải là số');
    this.apiKey = String(apiKey).trim();
    this.privateKey = loadPrivateKey(apiSecret);
    this.accountId = String(accountId).trim();
    this.gatewayUrl = gatewayUrl ? normalizeOrigin(gatewayUrl, 'EXN_DISCOVERY_BASE_URL') : null;
    this.accessPoint = accessPoint ? normalizeOrigin(accessPoint, 'EXN_API_BASE_URL') : null;
    if (!this.gatewayUrl && !this.accessPoint) {
      throw new Error('Cần EXN_DISCOVERY_BASE_URL (host trong DNS widget của Key Management) hoặc EXN_API_BASE_URL');
    }
    this.wsSubprotocol = wsSubprotocol;
    this.limiter = new Limiter();
    this.discovering = null;
  }

  /** Nạp giới hạn thật của tài khoản vào Limiter (lỗi thì giữ mặc định). Trả nội dung /limits hoặc null */
  async loadLimits() {
    try {
      const l = await this.limits();
      this.limiter.configure(l && l.limits && l.limits.rest);
      return l;
    } catch {
      return null;
    }
  }

  get acct() {
    return `/accounts/${this.accountId}`;
  }

  async request(method, path, opts = {}) {
    method = method.toUpperCase();
    const isDiscovery = Boolean(opts.host);
    if (!isDiscovery && !this.accessPoint) await this.discover();
    for (let attempt = 0; ; attempt++) {
      if (!isDiscovery) await this.limiter.acquire(this.limiter.opFor(method, path));
      try {
        return await this.#request(method, path, opts);
      } catch (e) {
        // Chỉ GET: 429 thì chờ rồi thử lại 1 lần. Lệnh ghi KHÔNG BAO GIỜ tự gửi lại
        if (e instanceof ApiError && e.status === 429 && method === 'GET' && attempt === 0) {
          const ra = Number(e.retryAfter) || 1;
          await sleep(Math.min(10, ra) * 1000 + 100);
          continue;
        }
        throw e;
      }
    }
  }

  async #request(method, path, { query, body, host } = {}) {
    const fullPath = path + qs(query);
    const bodyBuf = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : undefined;
    const idem = method !== 'GET' ? newIdempotencyKey() : '';
    const headers = {
      ...signHeaders({ apiKey: this.apiKey, privateKey: this.privateKey, method, path: fullPath, body: bodyBuf, idempotencyKey: idem }),
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
    };
    if (bodyBuf) headers['Content-Type'] = 'application/json';
    let res;
    let text;
    try {
      res = await fetch((host || this.accessPoint) + fullPath, {
        method,
        headers,
        body: bodyBuf,
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      text = await res.text();
    } catch (e) {
      // "fetch failed" không nói gì: lấy lỗi gốc (DNS, TLS, mất mạng...) để biết hỏng ở đâu
      const c = e.cause || e;
      const why = e.name === 'TimeoutError' ? `quá ${TIMEOUT_MS / 1000} s không phản hồi` : `lỗi mạng ${c.code || c.name}: ${c.message}`;
      const err = new NetError(why);
      err.method = method;
      err.path = path;
      throw err;
    }
    let data = text;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      /* giữ nguyên text */
    }
    if (!res.ok) {
      const err = new ApiError(res.status, data);
      err.retryAfter = res.headers.get('retry-after') || (data && data.retry_after);
      throw err;
    }
    return data;
  }

  /** Access point của tài khoản (cache; nhiều lời gọi cùng lúc dùng chung 1 request) */
  discover() {
    if (this.accessPoint) return Promise.resolve(this.accessPoint);
    this.discovering ??= this.request('GET', '/v1/trading/access-point', {
      query: { account_id: this.accountId },
      host: this.gatewayUrl,
    })
      .then((r) => (this.accessPoint = normalizeOrigin(r?.access_point, 'access_point')))
      .finally(() => {
        this.discovering = null;
      });
    return this.discovering;
  }

  // ---- configuration ----
  account() {
    return this.request('GET', `/v1/configuration${this.acct}/account`);
  }
  instruments(tradableOnly = true) {
    return this.request('GET', `/v1/configuration${this.acct}/instruments`, {
      query: { tradable_only: tradableOnly ? 'true' : 'false' },
    });
  }
  conditions(instrument) {
    return this.request('GET', `/v1/configuration${this.acct}/instruments/${encodeURIComponent(instrument)}/conditions`);
  }
  limits() {
    return this.request('GET', `/v1/configuration${this.acct}/limits`);
  }

  // ---- market data ----
  // from/to: chuỗi ISO 8601; price_type: bid | ask | both
  candles({ instrument, timeframe, from, to, count, price_type }) {
    return this.request('GET', `/v1/market-data${this.acct}/candles`, {
      query: { instrument, timeframe, price_type, from, to, count },
    });
  }

  // ---- trading ----
  snapshot() {
    return this.request('GET', `/v1/trading${this.acct}/snapshot`);
  }
  openPosition(body) {
    return this.request('POST', `/v1/trading${this.acct}/positions`, { body });
  }
  placeOrder(body) {
    return this.request('POST', `/v1/trading${this.acct}/orders`, { body });
  }
  modifyOrder(orderId, body) {
    return this.request('PATCH', `/v1/trading${this.acct}/orders/${encodeURIComponent(orderId)}`, { body });
  }
  cancelOrder(orderId) {
    return this.request('DELETE', `/v1/trading${this.acct}/orders/${encodeURIComponent(orderId)}`);
  }
  // volume bỏ trống = đóng hết; price + deviation (point) khi exec_mode instant. Tham số nằm ở query, DELETE không có body
  closePosition(positionId, { volume, price, deviation } = {}) {
    return this.request('DELETE', `/v1/trading${this.acct}/positions/${encodeURIComponent(positionId)}`, {
      query: { volume, price, deviation },
    });
  }
  operation(operationId) {
    return this.request('GET', `/v1/trading${this.acct}/operations/${encodeURIComponent(operationId)}`);
  }

  /**
   * Chờ kết quả 1 lệnh ghi: hỏi GET /operations/{id} mỗi intervalMs tới khi confirmed / rejected / failed.
   * Quá timeoutMs vẫn chưa xong => trả null (chưa rõ kết quả, KHÔNG có nghĩa là lệnh hỏng).
   * Lỗi khi hỏi (404 lúc server chưa kịp ghi, lỗi mạng...) thì hỏi tiếp.
   */
  async waitOperation(operationId, { intervalMs = 300, timeoutMs = 15_000 } = {}) {
    const end = Date.now() + timeoutMs;
    for (;;) {
      await sleep(intervalMs);
      try {
        const op = await this.operation(operationId);
        if (FINAL.has(op?.status)) return op;
      } catch (e) {
        if (!(e instanceof ApiError) && !(e instanceof NetError)) throw e;
      }
      if (Date.now() >= end) return null;
    }
  }

  // ---- websocket ----
  /** kind: 'ticks' | 'events'. Handshake ký như GET đúng path của WebSocket. Cần có access point (discover() trước) */
  openStream(kind) {
    if (!this.accessPoint) throw new Error('Chưa có access point (gọi discover() trước)');
    const path = `/v1/server-events${this.acct}/ws/${kind}`;
    const headers = {
      ...signHeaders({ apiKey: this.apiKey, privateKey: this.privateKey, method: 'GET', path }),
      'User-Agent': USER_AGENT,
    };
    const url = this.accessPoint.replace(/^https:/, 'wss:') + path;
    const protocols = this.wsSubprotocol ? [this.wsSubprotocol] : undefined;
    return new WebSocket(url, protocols, { headers, handshakeTimeout: 10_000, perMessageDeflate: false });
  }
}

// ===== Client dùng chung, tạo từ .env =====

/** Đủ biến EXN_* để gọi API chưa (chưa biết key đúng hay sai) */
export const hasExnessConfig = () =>
  Boolean(EXN_API_KEY && EXN_PRIVATE_KEY && EXN_ACCOUNT_ID && (EXN_DISCOVERY_BASE_URL || EXN_API_BASE_URL));

let shared = null;

/** Client dùng chung, tạo lần đầu gọi. Thiếu biến hoặc key sai định dạng => throw (lần gọi sau tạo lại) */
export function getClient() {
  shared ??= new ExnessClient({
    apiKey: EXN_API_KEY,
    apiSecret: EXN_PRIVATE_KEY,
    accountId: EXN_ACCOUNT_ID,
    gatewayUrl: EXN_DISCOVERY_BASE_URL,
    accessPoint: EXN_API_BASE_URL,
    wsSubprotocol: EXN_WS_SUBPROTOCOL,
  });
  return shared;
}
