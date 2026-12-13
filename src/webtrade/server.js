// Web giao dịch Exness, giao diện kiểu MT5 mobile. Chạy: npm run web (giả lập: npm run web:mock)
// Trình duyệt chỉ nói chuyện với server này; khoá API Exness chỉ nằm ở server
import http from 'node:http';
import https from 'node:https';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { join, extname, sep, relative } from 'node:path';
import {
  MOCK, PASSWORD, HOST, PORT, TLS_CERT, TLS_KEY, MAX_BODY, WATCHLIST_MAX, TIMEFRAMES, candlesPerRequest,
} from './config.js';
import { isAuthed, sessionCookie, clearCookie, checkPassword, writeError } from './auth.js';
import { loadPrefs, setWatchlist } from './prefs.js';
import {
  initMarket, loadAccount, loadLimits, getAccount, instrumentNames, getInfo, candles, history, HttpError,
} from './market.js';
import {
  initState, onEvent, onTicks, setConn, pollSnapshot, view, ticksPayload, infosPayload, connState, currentWatchlist, refreshWanted, loadKnownNames,
} from './state.js';
import { initTrade, handleTrade, isDryRun } from './trade.js';
import { openStream, broadcast, closeAll } from './hub.js';
import { tradingLimits } from '../exness/trader.js';
import { viError } from './public/js/errors.js';

if (!PASSWORD || PASSWORD === 'doi_mat_khau_manh') {
  console.error('[WEBTRADE] Thiếu WEBTRADE_PASSWORD (hoặc WEB_PASSWORD) trong .env, hoặc vẫn để mật khẩu mẫu của .env.example: không chạy web giao dịch');
  process.exit(1);
}
if (PASSWORD.length < 8 && !['127.0.0.1', 'localhost', '::1'].includes(HOST)) {
  console.warn('[WEBTRADE] Mật khẩu ngắn hơn 8 ký tự mà server mở ra mạng: nên đổi mật khẩu dài hơn');
}

const PUBLIC_DIR = fileURLToPath(new URL('./public/', import.meta.url));
// Bản ESM đã gộp sẵn fancy-canvas; exports của gói không mở đường dẫn này nên tính từ file entry
const LWC_FILE = fileURLToPath(new URL('./lightweight-charts.standalone.production.mjs', import.meta.resolve('lightweight-charts')));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ===== Upstream: Exness thật hoặc giả lập =====
let up;
try {
  up = MOCK ? (await import('./mock.js')).createMock() : (await import('./upstream.js')).createUpstream();
} catch (err) {
  console.error(`[WEBTRADE] Không khởi tạo được kết nối Exness: ${err.message}`);
  console.error('[WEBTRADE] Cần EXNESS_GATEWAY_URL, EXNESS_API_KEY, EXNESS_PRIVATE_KEY, EXNESS_ACCOUNT_ID; hoặc chạy thử: npm run web:mock');
  process.exit(1);
}
initMarket(up);
initState(up);
initTrade(up);
loadPrefs();

const MODE = MOCK ? (MOCK === 'dry' ? 'mock-dry' : 'mock') : isDryRun() ? 'dry' : 'live';
let ready = false;
let bootError = null;

const num = (x) => (x == null || x === '' ? null : Number(x));
function hello() {
  const acc = getAccount();
  const s = acc?.settings ?? {};
  const lim = tradingLimits();
  return {
    ready,
    bootError,
    now: Date.now(),
    mode: MODE,
    account: acc && {
      id: String(acc.account_id),
      name: acc.account_name ?? '',
      created: acc.create_date ?? null,
      currency: s.currency ?? 'USD',
      leverage: s.leverage ?? null,
      marginCall: num(s.margin_call_level),
      stopOut: num(s.stopout_level),
      tradeMode: s.trade_mode ?? null,
      status: s.account_status ?? null,
      execMode: s.execution_mode ?? null,
    },
    maxVolume: lim.maxVolume,
    deviation: lim.deviation,
    watchlist: currentWatchlist(),
    infos: infosPayload(),
    ticks: ticksPayload(),
    state: view(),
    conn: connState(),
  };
}

// Khởi động: thử lại tới khi đọc được tài khoản (mất mạng, Exness bảo trì...). HTTP vẫn chạy trong lúc chờ
async function boot() {
  for (let attempt = 1; ; attempt++) {
    try {
      await loadAccount();
      break;
    } catch (err) {
      bootError = err.code != null ? viError(err.code, err.message) : err.message;
      console.error(`[WEBTRADE] Chưa đọc được tài khoản Exness (lần ${attempt}): ${err.message}`);
      broadcast('hello', hello());
      await sleep(Math.min(60_000, 5000 * attempt));
    }
  }
  bootError = null;
  try {
    await loadLimits();
  } catch (err) {
    console.warn(`[WEBTRADE] Không đọc được /limits, dùng giới hạn mặc định: ${err.message}`);
  }
  await loadKnownNames();
  up.start({ onEvent, onTicks, onConn: setConn, pollSnapshot });
  await refreshWanted();
  ready = true;
  broadcast('hello', hello());
  console.log('[WEBTRADE] Đã sẵn sàng');
}

// ===== HTTP =====
const SECURITY_HEADERS = {
  'content-security-policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'", // Lightweight Charts gán style trực tiếp
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "manifest-src 'self'",
    "worker-src 'self'",
  ].join('; '),
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}
function json(res, status, data, headers = {}) {
  send(res, status, JSON.stringify(data), { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
}
const fail = (res, status, message) => json(res, status, { error: message });

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, 'Request quá lớn'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(new HttpError(400, 'JSON không hợp lệ'));
      }
    });
    req.on('error', reject);
  });
}

const INSTRUMENT_RE = /^[A-Za-z0-9._#&-]{1,20}$/;
function instrumentParam(q) {
  const i = q.get('i');
  if (!i || !INSTRUMENT_RE.test(i)) throw new HttpError(400, 'Mã không hợp lệ');
  return i;
}
function intParam(q, key) {
  const v = q.get(key);
  if (v == null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new HttpError(400, `Tham số ${key} không hợp lệ`);
  return Math.trunc(n);
}

const API = {
  'GET /api/me': (req, res) => json(res, 200, { authed: isAuthed(req) }),

  'POST /api/login': async (req, res) => {
    const body = await readJson(req);
    const r = checkPassword(req, body.password);
    if (r === 'ok') return json(res, 200, { ok: true }, { 'set-cookie': sessionCookie(req) });
    if (r === 'locked') return fail(res, 429, 'Sai mật khẩu quá nhiều lần, thử lại sau 15 phút');
    return fail(res, 401, 'Sai mật khẩu');
  },

  'POST /api/logout': (req, res) => json(res, 200, { ok: true }, { 'set-cookie': clearCookie(req) }),

  'GET /api/stream': (req, res) => openStream(req, res, hello()),

  'GET /api/instruments': async (req, res) => json(res, 200, { instruments: await instrumentNames() }),

  'GET /api/info': async (req, res, q) => json(res, 200, { info: await getInfo(instrumentParam(q)) }),

  'GET /api/candles': async (req, res, q) => {
    const i = instrumentParam(q);
    const tf = q.get('tf');
    if (!TIMEFRAMES[tf]) throw new HttpError(400, 'Khung thời gian không hợp lệ');
    const n = intParam(q, 'n');
    const list = await candles(i, tf, {
      before: intParam(q, 'before'),
      n: n == null ? null : Math.max(1, Math.min(candlesPerRequest(tf), n)),
    });
    json(res, 200, { instrument: i, tf, candles: list });
  },

  'GET /api/history': async (req, res, q) => {
    const kind = q.get('kind');
    if (kind !== 'deals' && kind !== 'orders') throw new HttpError(400, 'Loại lịch sử không hợp lệ');
    const from = intParam(q, 'from');
    const to = intParam(q, 'to') ?? Date.now();
    if (from == null || !(from < to)) throw new HttpError(400, 'Khoảng thời gian không hợp lệ');
    if (to - from > 400 * 86_400_000) throw new HttpError(400, 'Khoảng thời gian tối đa 400 ngày');
    json(res, 200, { kind, from, to, items: await history(kind, from, to) });
  },

  'POST /api/watchlist': async (req, res) => {
    const body = await readJson(req);
    const list = body.list;
    if (!Array.isArray(list) || list.length > WATCHLIST_MAX || !list.every((x) => typeof x === 'string' && INSTRUMENT_RE.test(x))) {
      throw new HttpError(400, `Danh sách mã không hợp lệ (tối đa ${WATCHLIST_MAX} mã)`);
    }
    const uniq = [...new Set(list)];
    const known = await instrumentNames().catch(() => null);
    const unknown = known ? uniq.filter((x) => !known.includes(x)) : [];
    if (unknown.length) throw new HttpError(400, `Không có mã: ${unknown.join(', ')}`);
    if (known) await loadKnownNames(); // danh sách mã vừa tải lại (cache 1 giờ): mã mới thêm không bị lọc mất
    await setWatchlist(uniq);
    broadcast('watchlist', uniq);
    refreshWanted();
    json(res, 200, { ok: true, watchlist: uniq });
  },

  'POST /api/trade': async (req, res) => {
    if (!ready) throw new HttpError(503, 'Chưa kết nối xong tới Exness');
    json(res, 200, await handleTrade(await readJson(req)));
  },
};
const PUBLIC_API = new Set(['GET /api/me', 'POST /api/login']);

// ===== File tĩnh =====
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};
const COMPRESSIBLE = new Set(['.html', '.css', '.js', '.mjs', '.json', '.webmanifest', '.svg']);
const gzCache = new Map(); // etag -> buffer gzip

function listPublic(dir = PUBLIC_DIR) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name.startsWith('.')) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listPublic(full));
    else if (TYPES[extname(name)]) out.push(full);
  }
  return out;
}

// Phiên bản app = băm mọi file giao diện + thư viện chart: đổi file là service worker cài cache mới
function swSource() {
  const files = listPublic().sort();
  const h = createHash('sha256');
  const shell = ['/'];
  for (const f of files) {
    const rel = relative(PUBLIC_DIR, f).split(sep).join('/');
    if (rel === 'sw.js') continue;
    h.update(rel).update(readFileSync(f));
    if (rel !== 'index.html') shell.push(`/${rel}`);
  }
  h.update(readFileSync(LWC_FILE));
  shell.push('/vendor/lightweight-charts.mjs');
  return readFileSync(join(PUBLIC_DIR, 'sw.js'), 'utf8')
    .replace("'__VERSION__'", `'${h.digest('hex').slice(0, 12)}'`)
    .replace('= __SHELL__;', `= ${JSON.stringify(shell)};`);
}

async function serveStatic(req, res, pathname) {
  let file;
  let body;
  if (pathname === '/vendor/lightweight-charts.mjs') file = LWC_FILE;
  else if (pathname === '/sw.js') {
    body = Buffer.from(swSource());
    file = 'sw.js';
  } else {
    let rel;
    try {
      rel = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
    } catch {
      return fail(res, 400, 'Đường dẫn không hợp lệ');
    }
    if (rel.includes('\0') || rel.split('/').some((p) => p === '..' || p.startsWith('.'))) return fail(res, 404, 'Không tìm thấy');
    file = join(PUBLIC_DIR, rel);
    if (!file.startsWith(PUBLIC_DIR)) return fail(res, 404, 'Không tìm thấy');
  }
  const ext = extname(file);
  if (!TYPES[ext]) return fail(res, 404, 'Không tìm thấy');
  if (!body) {
    try {
      body = await readFile(file);
    } catch {
      return fail(res, 404, 'Không tìm thấy');
    }
  }
  const etag = `"${createHash('sha1').update(body).digest('base64url').slice(0, 20)}"`;
  const headers = { 'content-type': TYPES[ext], etag, 'cache-control': 'no-cache', vary: 'accept-encoding' };
  if (file === 'sw.js') headers['service-worker-allowed'] = '/';
  if (req.headers['if-none-match'] === etag) return send(res, 304, undefined, headers);
  if (COMPRESSIBLE.has(ext) && body.length > 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '')) {
    let gz = gzCache.get(etag);
    if (!gz) {
      gz = gzipSync(body);
      if (gzCache.size > 100) gzCache.clear();
      gzCache.set(etag, gz);
    }
    headers['content-encoding'] = 'gzip';
    body = gz;
  }
  send(res, 200, req.method === 'HEAD' ? undefined : body, { ...headers, 'content-length': body.length });
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const pathname = url.pathname;
  try {
    if (pathname.startsWith('/api/')) {
      const key = `${req.method} ${pathname}`;
      const route = API[key];
      if (!route) return fail(res, 404, 'Không có API này');
      if (!PUBLIC_API.has(key) && !isAuthed(req)) return fail(res, 401, 'Chưa đăng nhập');
      if (req.method !== 'GET') {
        const e = writeError(req);
        if (e) return fail(res, e[0], e[1]);
      }
      return await route(req, res, url.searchParams);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'Không hỗ trợ');
    return await serveStatic(req, res, pathname);
  } catch (err) {
    if (res.headersSent) return res.end();
    if (err instanceof HttpError) return fail(res, err.status, err.message);
    // lỗi từ Exness (có mã PublicApiErrorCode) hoặc mạng. Không chuyển tiếp 401/403 của Exness:
    // trình duyệt hiểu 401 là phiên web hết hạn
    const msg = err.code != null ? viError(err.code, err.message) : err.message;
    console.error(`[WEBTRADE] ${req.method} ${pathname} lỗi: ${err.message}`);
    const status = err.status === 404 ? 404 : [400, 409, 422].includes(err.status) ? 400 : 502;
    return fail(res, status, msg);
  }
}

const tls = TLS_CERT && TLS_KEY ? { cert: readFileSync(TLS_CERT), key: readFileSync(TLS_KEY) } : null;
const server = tls ? https.createServer(tls, handle) : http.createServer(handle);
server.requestTimeout = 0; // SSE mở lâu
server.headersTimeout = 20_000;
server.listen(PORT, HOST, () => {
  const label = { live: 'GIAO DỊCH THẬT', dry: 'CHẠY THỬ (DRY RUN)', mock: 'GIẢ LẬP', 'mock-dry': 'GIẢ LẬP + CHẠY THỬ' }[MODE];
  console.log(`[WEBTRADE] ${tls ? 'https' : 'http'}://${HOST}:${PORT} (${label})`);
  if (HOST !== '127.0.0.1' && HOST !== 'localhost' && !tls) {
    console.warn('[WEBTRADE] Đang mở ra mạng bằng HTTP thường: nên đặt sau proxy HTTPS hoặc dùng WEBTRADE_TLS_CERT/KEY');
  }
});
server.on('clientError', (err, socket) => socket.destroy());
boot();

function shutdown() {
  console.log('[WEBTRADE] Đang tắt...');
  up.stop();
  closeAll();
  server.close();
  server.closeAllConnections?.();
  setTimeout(() => process.exit(0), 1000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('unhandledRejection', (err) => console.error('[WEBTRADE] Lỗi chưa xử lý:', err));
