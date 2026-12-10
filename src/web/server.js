import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  SYMBOL,
  TIMEFRAME,
  WEB_PASSWORD,
  WEB_HOST,
  WEB_PORT,
  WEB_SESSION_DAYS,
  WEB_HISTORY_HOURS,
  TRADE_MAX_AGE_SEC,
  BRIDGE_SYMBOLS,
  BRIDGE_DEFAULT_SYMBOL,
} from '../config.js';
import { parseCommand, describe } from '../bridge/command.js';
import { listClients } from '../bridge/tcp.js';
import { getTpR, getExpMin } from '../settings.js';
import { esc } from '../calendar/format.js';
import { HELP, INFO, SETTINGS, eaText, settingReply, sendTrade, invalidReply } from '../commands.js';
import { loadHistory, addEntry, addEntries, knownTimes, entriesSince } from './history.js';

// Web vào lệnh: feed tin M15 (kênh "Tất cả" và kênh "Tín hiệu ⭐" = các tin được forward sang FORWARD_CHAT_ID)
// + ô lệnh nhận mọi thứ chat riêng với bot nhận. Chạy trong cùng process vì kết nối EA (bridge/tcp.js)
// và nến M15 (session.js) chỉ có ở đây. Không framework: node:http, đẩy tin bằng SSE, lệnh gửi bằng POST JSON.

let enabled = false; // chỉ bật khi có WEB_PASSWORD
const streams = new Set(); // các response SSE đang mở
const STATUS_MS = 15_000; // chu kỳ gửi status, kiêm keepalive cho SSE

// ===== Đăng nhập: 1 mật khẩu, cookie ký HMAC (không lưu phiên phía server) =====
const COOKIE = 'fxw';
const SESSION_SEC = WEB_SESSION_DAYS * 86_400;
const LOGIN_MAX_FAILS = 5;
const LOGIN_LOCK_MS = 15 * 60_000;
const sha256 = (s) => createHash('sha256').update(String(s)).digest();
const PASS_HASH = sha256(WEB_PASSWORD ?? '');
// Khoá ký cookie suy ra từ mật khẩu: đổi WEB_PASSWORD là mọi phiên cũ hết hiệu lực, còn restart thì không
const COOKIE_KEY = sha256(`fx-web-cookie|${WEB_PASSWORD ?? ''}`);
const sign = (exp) => createHmac('sha256', COOKIE_KEY).update(String(exp)).digest('base64url');

let loginFails = []; // mốc ms các lần sai mật khẩu gần đây, tính chung mọi IP (chỉ có 1 người dùng)
let loginLockedUntil = 0;

const clientIp = (req) => req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;

function readCookie(req, name) {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

// Cookie "<hạn Unix giây>.<HMAC>" còn hạn và đúng chữ ký
function isAuthed(req) {
  const m = readCookie(req, COOKIE)?.match(/^(\d+)\.([\w-]+)$/);
  if (!m || Number(m[1]) * 1000 <= Date.now()) return false;
  const got = Buffer.from(m[2]);
  const want = Buffer.from(sign(m[1]));
  return got.length === want.length && timingSafeEqual(got, want);
}

// Secure chỉ khi đi qua proxy HTTPS (x-forwarded-proto); mở thẳng IP:port bằng HTTP thì trình duyệt sẽ bỏ cookie Secure
const cookieHeader = (req, value, maxAge) =>
  `${COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}`;

// Sai LOGIN_MAX_FAILS lần trong 15 phút => khoá đăng nhập 15 phút (phiên đã đăng nhập vẫn dùng được). Trả 'ok' | 'wrong' | 'locked'
function checkPassword(req, password) {
  const now = Date.now();
  if (now < loginLockedUntil) return 'locked';
  if (typeof password === 'string' && timingSafeEqual(sha256(password), PASS_HASH)) {
    loginFails = [];
    console.log(`[WEB] Đăng nhập từ ${clientIp(req)}`);
    return 'ok';
  }
  loginFails = loginFails.filter((t) => now - t < LOGIN_LOCK_MS);
  loginFails.push(now);
  console.warn(`[WEB] Sai mật khẩu từ ${clientIp(req)} (${loginFails.length}/${LOGIN_MAX_FAILS} lần trong 15 phút)`);
  if (loginFails.length < LOGIN_MAX_FAILS) return 'wrong';
  loginFails = [];
  loginLockedUntil = now + LOGIN_LOCK_MS;
  console.warn('[WEB] Sai mật khẩu quá nhiều lần, khoá đăng nhập 15 phút');
  return 'locked';
}

// ===== HTTP =====
const MAX_BODY = 4096;
const PUBLIC = new URL('./public/', import.meta.url);
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};
const PAGE_HEADERS = {
  'cache-control': 'no-cache',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  // không script/style inline: HTML tin nhắn có lọt gì lạ cũng không chạy được
  'content-security-policy': "default-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

function sendJson(res, code, body, headers = {}) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

async function serveStatic(res, [file, type]) {
  const body = await readFile(new URL(file, PUBLIC));
  res.writeHead(200, { 'content-type': type, ...PAGE_HEADERS });
  res.end(body);
}

// Body JSON nhỏ; hỏng hoặc bị cắt giữa chừng => null
function readJson(req) {
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) return req.destroy();
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        resolve(null);
      }
    });
    req.on('close', () => resolve(null)); // sau 'end' thì không còn tác dụng
  });
}

// POST chỉ nhận JSON từ chính trang này: trang lạ không gửi được application/json khi chưa qua CORS,
// và cookie SameSite=Strict không đi kèm request từ trang khác. Trả [mã lỗi, lý do] hoặc null
function postError(req) {
  if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return [415, 'Chỉ nhận JSON'];
  if (Number(req.headers['content-length']) > MAX_BODY) return [413, 'Request quá lớn'];
  const origin = req.headers.origin;
  if (origin) {
    let host = null;
    try {
      host = new URL(origin).host;
    } catch {}
    if (host !== (req.headers['x-forwarded-host'] ?? req.headers.host)) return [403, 'Sai nguồn gửi'];
  }
  return null;
}

// ===== Nút bấm, status, SSE =====

// Bàn phím kiểu Telegram (inline_keyboard, nút copy_text) => nút web { text, value, cmd }.
// cmd = chuỗi copy là lệnh hợp lệ (BUY/SELL…, TP x, SL x) => bấm là điền vào ô lệnh; còn lại (giá, mức ATR, High/Low) => bấm là copy
const isCommand = (text) => {
  const cmd = parseCommand(text);
  return Boolean(cmd && !cmd.error);
};
const webButtons = (keyboard) =>
  (keyboard?.inline_keyboard ?? []).map((row) =>
    row.map((b) => {
      const value = b.copy_text?.text ?? '';
      return { text: b.text, value, cmd: isCommand(value) };
    }),
  );

const FEED_LABEL = `${SYMBOL.split(':').pop()} M${TIMEFRAME}`; // "XAUUSD M15"

function status() {
  return {
    label: FEED_LABEL,
    now: Date.now(), // trang dùng để bù lệch đồng hồ cho mốc ts của lệnh
    eas: listClients(),
    tpR: getTpR(),
    expMin: getExpMin(),
    pairs: [BRIDGE_DEFAULT_SYMBOL, ...Object.keys(BRIDGE_SYMBOLS).filter((k) => k !== BRIDGE_DEFAULT_SYMBOL)],
    keepHours: WEB_HISTORY_HOURS,
  };
}

// JSON.stringify không sinh xuống dòng thật nên data luôn nằm trên 1 dòng
const sse = (event, data, id) => `${id === undefined ? '' : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const pushAll = (chunk) => {
  for (const res of streams) res.write(chunk);
};
const pushStatus = () => streams.size > 0 && pushAll(sse('status', status()));

function openStream(req, res, url) {
  // Trình duyệt tự kết nối lại thì gửi Last-Event-ID (id tin cuối đã nhận); trang mở kết nối mới thì gửi ?since=
  const since = Number(req.headers['last-event-id'] ?? url.searchParams.get('since')) || 0;
  const list = entriesSince(since);
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no', // nginx không gom buffer
  });
  res.write(`retry: 3000\n\n${sse('status', status())}${sse('history', list, list.at(-1)?.id ?? since)}`);
  streams.add(res);
  res.on('close', () => streams.delete(res));
}

/**
 * Tin M15 vừa gửi (session.js): lưu lịch sử 2 ngày rồi đẩy tới mọi trang đang mở.
 * time = giờ mở của nến vừa đóng (Unix giây). Không throw, web tắt thì bỏ qua
 */
export function publishCandle({ time, html, keyboard, forward }) {
  if (!enabled) return;
  try {
    const entry = addEntry({ time, html, buttons: webButtons(keyboard), forward });
    if (entry) pushAll(sse('candle', entry, entry.id));
  } catch (err) {
    console.error('[WEB] Lỗi đẩy tin M15:', err.message);
  }
}

// Trong các nến (giờ mở, Unix giây) này, nến nào lịch sử web chưa có tin. Web tắt => không cần bù gì
export function missingCandles(times) {
  if (!enabled) return new Set();
  const have = knownTimes();
  return new Set(times.filter((t) => !have.has(t)));
}

/**
 * Tin bù cho các nến đã đóng mà lịch sử chưa có (session.js dựng lại từ nến TradingView khi chưa có file,
 * process tắt hoặc mất kết nối lúc nến đóng). Mỗi phần tử { time, at, html, keyboard, forward }, at = mốc gửi (ms).
 * Trang đang mở nhận 1 event history và tự chèn đúng chỗ. Không throw
 */
export function backfillCandles(list) {
  if (!enabled || !list.length) return;
  try {
    const added = addEntries(list.map(({ keyboard, ...x }) => ({ ...x, buttons: webButtons(keyboard) })));
    if (!added.length) return;
    console.log(`[WEB] Bù ${added.length} tin M15 vào lịch sử`);
    pushAll(sse('history', added, added.at(-1).id));
  } catch (err) {
    console.error('[WEB] Lỗi bù lịch sử:', err.message);
  }
}

// ===== Ô lệnh =====
const SLASH_HELP = 'Lệnh /: /today · /week · /liq · /range · /tpr · /exp · /ea';
const HELP_ALL = `${HELP}\n${SLASH_HELP}`;
// level: 'ok' = đã tới EA, 'warn' = lỗi/không gửi được, 'info' = còn lại (trang tô màu theo đây)
const reply = (html, level = 'info', keyboard) => ({ html, level, buttons: webButtons(keyboard) });

async function runCommand(text, ts) {
  if (text.startsWith('/')) {
    const m = text.match(/^\/([a-z]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i);
    const name = m?.[1].toLowerCase() ?? '';
    if (Object.hasOwn(INFO, name)) {
      const info = INFO[name];
      try {
        return reply(await info.run());
      } catch (err) {
        console.error(info.logPrefix, err.message);
        return reply(info.fail ?? `⚠️ ${esc(err.message)}`, 'warn');
      }
    }
    if (Object.hasOwn(SETTINGS, name)) {
      const html = settingReply(name, m[2]);
      pushStatus(); // TP_R/EXP mới hiện ngay trên header mọi trang
      return reply(html, html.startsWith('⚠️') ? 'warn' : 'info');
    }
    if (name === 'ea') return reply(eaText());
    return reply(HELP_ALL);
  }

  const cmd = parseCommand(text);
  if (!cmd) return reply(HELP_ALL);
  if (cmd.error) return reply(invalidReply(cmd.error), 'warn');

  // Như bot bỏ tin Telegram tồn đọng: request tới trễ (mạng treo, máy ngủ) thì không bắn lệnh theo giá cũ.
  // ts = giờ server lúc bấm gửi (trang đã bù lệch đồng hồ theo status.now)
  const age = Date.now() - ts;
  if (!(age <= TRADE_MAX_AGE_SEC * 1000)) {
    const late = Number.isFinite(age) ? `${Math.round(age / 1000)} s` : 'không rõ giờ gửi';
    console.warn(`[WEB] Bỏ lệnh cũ (${late}): ${describe(cmd).replace(/\n/g, ' | ')}`);
    return reply(`⚠️ Lệnh tới server quá trễ (${late}) nên KHÔNG gửi EA. Kiểm tra mạng rồi gửi lại.`, 'warn');
  }

  const { sent, html, keyboard } = sendTrade(cmd, 'web');
  return reply(html, sent > 0 ? 'ok' : 'warn', keyboard);
}

// Bấm gửi 2 lần cùng reqId (gửi lại sau khi mất mạng) => chỉ chạy 1 lần, lần sau nhận lại kết quả cũ
const REQ_TTL_MS = 5 * 60_000;
const recent = new Map(); // reqId -> { at, result: Promise }

function once(reqId, run) {
  const now = Date.now();
  for (const [key, v] of recent) {
    if (now - v.at < REQ_TTL_MS) break; // Map giữ thứ tự thêm vào => gặp cái còn hạn là dừng
    recent.delete(key);
  }
  if (!reqId) return run();
  if (!recent.has(reqId)) recent.set(reqId, { at: now, result: run() });
  return recent.get(reqId).result;
}

const ROUTES = {
  'GET /api/me': (req, res) => sendJson(res, isAuthed(req) ? 200 : 401, {}),

  'GET /api/stream': (req, res, url) =>
    isAuthed(req) ? openStream(req, res, url) : sendJson(res, 401, { error: 'Chưa đăng nhập' }),

  'POST /api/login': async (req, res) => {
    const body = await readJson(req);
    const result = checkPassword(req, body?.password);
    if (result === 'locked') return sendJson(res, 429, { error: 'Sai mật khẩu quá nhiều lần, thử lại sau 15 phút.' });
    if (result === 'wrong') return sendJson(res, 401, { error: 'Sai mật khẩu.' });
    const exp = Math.floor(Date.now() / 1000) + SESSION_SEC;
    sendJson(res, 200, {}, { 'set-cookie': cookieHeader(req, `${exp}.${sign(exp)}`, SESSION_SEC) });
  },

  'POST /api/logout': (req, res) => sendJson(res, 200, {}, { 'set-cookie': cookieHeader(req, '', 0) }),

  'POST /api/command': async (req, res) => {
    if (!isAuthed(req)) return sendJson(res, 401, { error: 'Chưa đăng nhập' });
    const body = await readJson(req);
    const text = typeof body?.text === 'string' ? body.text.trim().slice(0, 500) : '';
    if (!text) return sendJson(res, 400, { error: 'Thiếu lệnh' });
    const reqId = typeof body.reqId === 'string' ? body.reqId.slice(0, 64) : '';
    sendJson(res, 200, await once(reqId, () => runCommand(text, Number(body.ts))));
  },
};

async function handle(req, res) {
  const url = new URL(req.url ?? '/', 'http://web');
  if (req.method === 'GET' && Object.hasOwn(STATIC, url.pathname)) return serveStatic(res, STATIC[url.pathname]);

  const route = ROUTES[`${req.method} ${url.pathname}`];
  if (!route) return sendJson(res, 404, { error: 'Không có' });
  if (req.method === 'POST') {
    const bad = postError(req);
    if (bad) return sendJson(res, bad[0], { error: bad[1] });
  }
  return route(req, res, url);
}

export function startWeb() {
  if (!WEB_PASSWORD) {
    console.warn('[WEB] Thiếu WEB_PASSWORD trong .env, không bật web vào lệnh');
    return;
  }
  if (WEB_PASSWORD.length < 12) console.warn('[WEB] WEB_PASSWORD ngắn hơn 12 ký tự: web chạy HTTP thường, nên đặt mật khẩu dài');
  const count = loadHistory();
  enabled = true;

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error('[WEB] Lỗi xử lý request:', err.message);
      if (!res.headersSent) sendJson(res, 500, { error: 'Lỗi server' });
      else res.end();
    });
  });
  server.on('error', (err) => console.error('[WEB] Lỗi server:', err.message));
  server.listen(WEB_PORT, WEB_HOST, () =>
    console.log(`[WEB] Web vào lệnh tại http://${WEB_HOST}:${WEB_PORT} (lịch sử: ${count} tin M15)`),
  );

  setInterval(pushStatus, STATUS_MS).unref();
}
