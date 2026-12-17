import { createHmac } from 'node:crypto';
import 'dotenv/config';

// =====================
// REST client tối thiểu cho API CFD v3 của Bitget (https://api.bitget.com/api/v3/cfd/...).
// Ký: base64(HMAC_SHA256(secret, timestamp + METHOD + path + ("?" + query nếu có) + body)).
// Đọc key thẳng từ process.env (không import config.js) để script dò (probe.js) chạy được mà không cần Telegram.
// Các endpoint giới hạn 1 lần/giây/UID đi qua 1 hàng đợi riêng mỗi endpoint, cách nhau ≥ RATE_GAP_MS.
// =====================
const BASE_URL = 'https://api.bitget.com';
const TIMEOUT_MS = 10_000;
const RATE_GAP_MS = 1_100;

const KEY = process.env.BITGET_API_KEY;
const SECRET = process.env.BITGET_API_SECRET;
const PASSPHRASE = process.env.BITGET_PASSPHRASE;

export const hasBitgetKeys = () => Boolean(KEY && SECRET && PASSPHRASE);

// Endpoint giới hạn 1/s theo docs
const SLOW_PATHS = new Set([
  '/api/v3/cfd/trade/place-order',
  '/api/v3/cfd/trade/modify-order',
  '/api/v3/cfd/trade/cancel-order',
  '/api/v3/cfd/trade/cancel-all',
  '/api/v3/cfd/trade/close-all-positions',
  '/api/v3/cfd/account/fund-detail',
]);

export class BitgetError extends Error {
  constructor(code, msg, status) {
    super(`${msg} (${code})`);
    this.name = 'BitgetError';
    this.code = String(code);
    this.status = status;
  }
}

// path -> { chain: Promise, lastAt: ms }
const queues = new Map();

function throttled(path, fn) {
  if (!SLOW_PATHS.has(path)) return fn();
  const q = queues.get(path) ?? { chain: Promise.resolve(), lastAt: 0 };
  queues.set(path, q);
  const run = q.chain.then(async () => {
    const wait = q.lastAt + RATE_GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    q.lastAt = Date.now();
    return fn();
  });
  q.chain = run.catch(() => {}); // lỗi 1 lệnh không chặn hàng đợi
  return run;
}

// Query sắp theo key, bỏ giá trị rỗng
function queryString(query) {
  if (!query) return '';
  return Object.keys(query)
    .filter((k) => query[k] !== undefined && query[k] !== null && query[k] !== '')
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(query[k])}`)
    .join('&');
}

function sign(ts, method, path, qs, body) {
  const pre = `${ts}${method}${path}${qs ? `?${qs}` : ''}${body}`;
  return createHmac('sha256', SECRET).update(pre).digest('base64');
}

async function rawRequest(method, path, { query, body } = {}) {
  if (!hasBitgetKeys()) throw new BitgetError('NO_KEYS', 'Thiếu BITGET_API_KEY / BITGET_API_SECRET / BITGET_PASSPHRASE');
  const qs = queryString(query);
  const bodyText = body ? JSON.stringify(body) : '';
  const ts = String(Date.now());
  const headers = {
    'ACCESS-KEY': KEY,
    'ACCESS-SIGN': sign(ts, method, path, qs, bodyText),
    'ACCESS-TIMESTAMP': ts,
    'ACCESS-PASSPHRASE': PASSPHRASE,
    'Content-Type': 'application/json',
    locale: 'en-US',
  };

  let res;
  try {
    res = await fetch(`${BASE_URL}${path}${qs ? `?${qs}` : ''}`, {
      method,
      headers,
      body: bodyText || undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new BitgetError('NETWORK', `Không gọi được Bitget: ${err.message}`);
  }

  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  if (!json) throw new BitgetError(`HTTP_${res.status}`, `Bitget trả về không phải JSON: ${text.slice(0, 200)}`, res.status);
  if (json.code !== '00000') throw new BitgetError(json.code ?? `HTTP_${res.status}`, json.msg ?? 'Lỗi không rõ', res.status);
  return json.data;
}

/** Gọi API (có ký). Trả `data`, lỗi ném BitgetError { code, msg } */
export function request(method, path, opts) {
  return throttled(path, () => rawRequest(method, path, opts));
}

export const get = (path, query) => request('GET', path, { query });
export const post = (path, body) => request('POST', path, { body });
