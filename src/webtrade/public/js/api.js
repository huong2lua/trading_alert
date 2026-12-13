// Gọi API server (cùng origin, cookie phiên), luồng SSE có tự kết nối lại, bù lệch giờ, gửi lệnh có chống trùng
import { S, emit } from './store.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let clockOffset = 0; // giờ server - giờ máy
export const serverNow = () => Date.now() + clockOffset;
export function syncClock(now) {
  if (Number.isFinite(now)) clockOffset = now - Date.now();
}
export const clockSkew = () => clockOffset;

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function request(method, url, body) {
  let res;
  try {
    res = await fetch(url, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'Không kết nối được server');
  }
  let data = null;
  try {
    data = await res.json();
  } catch {}
  if (res.status === 401 && url !== '/api/login') emit('unauthorized');
  if (!res.ok) throw new ApiError(res.status, data?.error || `Lỗi HTTP ${res.status}`);
  return data;
}
export const getJson = (url) => request('GET', url);
export const postJson = (url, body) => request('POST', url, body);

// crypto.randomUUID chỉ có trên HTTPS/localhost; getRandomValues thì có ở mọi nơi
export function uuid() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// ===== Gửi lệnh =====
// Mỗi lần bấm 1 idem. Mạng lỗi thì gửi lại đúng idem đó: server đã chạy rồi thì trả kết quả cũ, không chạy lần 2
const myIdems = new Map(); // idem -> lúc gửi
export function isMine(idem) {
  if (!idem) return false;
  const base = String(idem).split('.')[0];
  const at = myIdems.get(base);
  return at != null && Date.now() - at < 5 * 60_000;
}

export async function trade(action, params = {}) {
  const idem = uuid();
  myIdems.set(idem, Date.now());
  for (const [k, at] of myIdems) if (Date.now() - at > 10 * 60_000) myIdems.delete(k);
  const body = { action, idem, ts: serverNow(), ...params };
  for (let attempt = 1; ; attempt++) {
    try {
      return await postJson('/api/trade', body);
    } catch (err) {
      if (err.status === 0 && attempt < 3) {
        await sleep(800);
        continue;
      }
      throw err;
    }
  }
}

// ===== SSE =====
let es = null;
let lastMsg = 0;
let watchdog = null;
let handlers = null;
let reopenTimer = null;

function setSse(state) {
  if (S.sse === state) return;
  S.sse = state;
  emit('sse', state);
}

export function openStream(h) {
  handlers = h;
  closeStream();
  es = new EventSource('/api/stream');
  lastMsg = Date.now();
  for (const [name, fn] of Object.entries(h)) {
    es.addEventListener(name, (e) => {
      lastMsg = Date.now();
      let data;
      try {
        data = JSON.parse(e.data);
      } catch {
        return;
      }
      fn(data);
    });
  }
  es.onopen = () => {
    lastMsg = Date.now();
    setSse('open');
  };
  es.onerror = () => {
    if (!es) return;
    if (es.readyState === EventSource.CLOSED) {
      setSse('closed');
      scheduleReopen();
    } else setSse('connecting');
  };
  // server gửi clock mỗi 15 giây: im quá 40 giây là luồng đã chết (hay gặp sau khi máy ngủ)
  watchdog = setInterval(() => {
    if (Date.now() - lastMsg > 40_000) reopen();
  }, 10_000);
}

function scheduleReopen() {
  clearTimeout(reopenTimer);
  reopenTimer = setTimeout(async () => {
    try {
      const me = await getJson('/api/me');
      if (!me?.authed) return emit('unauthorized');
    } catch {}
    reopen();
  }, 3000);
}

export function reopen() {
  if (handlers) openStream(handlers);
}

export function closeStream() {
  clearInterval(watchdog);
  clearTimeout(reopenTimer);
  if (es) {
    es.onerror = null;
    es.close();
    es = null;
  }
}

// Quay lại app sau khi nằm nền: luồng có thể đã chết mà trình duyệt chưa biết
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && handlers && Date.now() - lastMsg > 20_000) reopen();
});
