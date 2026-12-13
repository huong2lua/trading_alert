// Đăng nhập 1 mật khẩu, cookie ký HMAC (không lưu phiên ở server). Chỉnh từ web vào lệnh cũ (src/web/server.js nhánh feat/web-vao-lenh)
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { PASSWORD, COOKIE_NAME, SESSION_DAYS, LOGIN_MAX_FAILS, LOGIN_LOCK_MS, MAX_BODY } from './config.js';

const SESSION_SEC = SESSION_DAYS * 86_400;
const sha256 = (s) => createHash('sha256').update(String(s)).digest();
const PASS_HASH = sha256(PASSWORD ?? '');
// Khoá ký cookie suy ra từ mật khẩu: đổi mật khẩu là mọi phiên cũ hết hiệu lực, restart thì không
const COOKIE_KEY = sha256(`fx-webtrade-cookie|${PASSWORD ?? ''}`);
const sign = (exp) => createHmac('sha256', COOKIE_KEY).update(String(exp)).digest('base64url');

let loginFails = []; // mốc ms các lần sai gần đây, tính chung mọi IP (chỉ có 1 người dùng)
let lockedUntil = 0;

export const clientIp = (req) => req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
const isHttps = (req) => Boolean(req.socket.encrypted) || req.headers['x-forwarded-proto'] === 'https';

function readCookie(req, name) {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

// Cookie "<hạn Unix giây>.<HMAC>" còn hạn và đúng chữ ký
export function isAuthed(req) {
  const m = readCookie(req, COOKIE_NAME)?.match(/^(\d+)\.([\w-]+)$/);
  if (!m || Number(m[1]) * 1000 <= Date.now()) return false;
  const got = Buffer.from(m[2]);
  const want = Buffer.from(sign(m[1]));
  return got.length === want.length && timingSafeEqual(got, want);
}

// Secure khi chạy HTTPS hoặc sau proxy HTTPS; mở thẳng http://IP:port thì trình duyệt sẽ bỏ cookie Secure
const cookie = (req, value, maxAge) =>
  `${COOKIE_NAME}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${isHttps(req) ? '; Secure' : ''}`;

export function sessionCookie(req) {
  const exp = Math.floor(Date.now() / 1000) + SESSION_SEC;
  return cookie(req, `${exp}.${sign(exp)}`, SESSION_SEC);
}
export const clearCookie = (req) => cookie(req, '', 0);

// Sai LOGIN_MAX_FAILS lần trong 15 phút => khoá đăng nhập 15 phút (phiên đang mở vẫn dùng được). 'ok' | 'wrong' | 'locked'
export function checkPassword(req, password) {
  const now = Date.now();
  if (now < lockedUntil) return 'locked';
  if (typeof password === 'string' && timingSafeEqual(sha256(password), PASS_HASH)) {
    loginFails = [];
    console.log(`[WEBTRADE] Đăng nhập từ ${clientIp(req)}`);
    return 'ok';
  }
  loginFails = loginFails.filter((t) => now - t < LOGIN_LOCK_MS);
  loginFails.push(now);
  console.warn(`[WEBTRADE] Sai mật khẩu từ ${clientIp(req)} (${loginFails.length}/${LOGIN_MAX_FAILS} lần trong 15 phút)`);
  if (loginFails.length < LOGIN_MAX_FAILS) return 'wrong';
  loginFails = [];
  lockedUntil = now + LOGIN_LOCK_MS;
  console.warn('[WEBTRADE] Sai mật khẩu quá nhiều lần, khoá đăng nhập 15 phút');
  return 'locked';
}

// Request ghi chỉ nhận JSON từ chính trang này: trang lạ không gửi được application/json khi chưa qua CORS,
// và cookie SameSite=Strict không đi kèm request từ trang khác. Trả [mã lỗi, lý do] hoặc null
export function writeError(req) {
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
