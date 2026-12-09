import { TradingViewError, toTvError } from './errors.js';

const CHART_URL = 'https://www.tradingview.com/chart/';
const MAX_REDIRECTS = 5;

const cookieHeader = ({ session, signature }) =>
  signature ? `sessionid=${session};sessionid_sign=${signature}` : `sessionid=${session}`;

// Chỉ theo chuyển hướng tới https://*.tradingview.com để không gửi cookie ra ngoài
function trustedUrl(location) {
  let url;
  try {
    url = new URL(location);
  } catch {
    throw new TradingViewError('AUTH_ERROR', 'URL trang tài khoản không hợp lệ');
  }
  if (url.protocol !== 'https:' || !/(^|\.)tradingview\.com$/i.test(url.hostname)) {
    throw new TradingViewError('AUTH_ERROR', 'Trang tài khoản chuyển hướng ra ngoài TradingView');
  }
  return url.toString();
}

/**
 * Lấy auth_token cho WebSocket từ cookie sessionid (+ sessionid_sign):
 * mở trang chart bằng cookie đó rồi đọc "auth_token" trong HTML.
 */
export async function getAuthToken(credentials, signal) {
  if (!credentials?.session) throw new TradingViewError('INVALID_ARGUMENT', 'Thiếu cookie sessionid');
  let location = CHART_URL;
  for (let redirects = 0; ; redirects++) {
    let res, text;
    try {
      res = await fetch(location, { headers: { cookie: cookieHeader(credentials) }, redirect: 'manual', signal });
      text = await res.text();
    } catch (err) {
      throw toTvError(err, 'HTTP_ERROR');
    }
    if (res.status >= 500) throw new TradingViewError('HTTP_ERROR', `${new URL(location).host} trả HTTP ${res.status}`);

    if (res.status >= 200 && res.status < 300) {
      const token = /"auth_token":"(.*?)"/.exec(text)?.[1];
      if (token) return token;
    }

    const next = res.headers.get('location');
    const resolved = res.status >= 300 && res.status < 400 && next ? new URL(next, location).toString() : undefined;
    if (!resolved || resolved === location) throw new TradingViewError('AUTH_ERROR', 'sessionid/signature sai hoặc đã hết hạn');
    if (redirects >= MAX_REDIRECTS) {
      throw new TradingViewError('AUTH_ERROR', 'Quá nhiều lần chuyển hướng (có thể bị WAF hoặc chặn theo vùng)');
    }
    location = trustedUrl(resolved);
  }
}
