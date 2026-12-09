// Biên độ ngày XAUUSD: lấy nến D1 OANDA từ TradingView (v4), tính biên độ dự kiến, tạo tin nhắn.
//
// Dùng 1 lần (vd lệnh /range):
//   import { rangeReport } from './range/index.js';
//   await ctx.reply(await rangeReport(), { parse_mode: 'HTML' });
//
// Dùng liên tục (cảnh báo + dòng biên độ trong tín hiệu):
//   import { createRangeService } from './range/index.js';
//   const range = createRangeService().start();
//   range.onAlert((html) => sendTelegram(html));
//   text += '\n\n' + range.signalText({ side: 'BUY', entry, tps: [tp] });
import { getCandles, watchCandles } from '../tradingview/index.js';
import { SYMBOL, credentials, RECONNECT_DELAY_MS, STALE_TIMEOUT_MS, WATCHDOG_TICK_MS } from '../config.js';
import { sleep } from '../utils.js';
import { isGoldMarketOpen } from '../market.js';
import { MIN_DAYS, buildState } from './calc.js';
import { reportText, signalText, alertText, errorText } from './message.js';

export const RANGE_DEFAULTS = {
  symbol: SYMBOL,
  label: 'XAUUSD',
  count: 600, // số nến D1 tải về (~2,5 năm)
  fitWindow: 500, // số ngày dùng để ước lượng mô hình
  pipSize: 0.1, // 1$ = 10 pip
  alertPercentiles: [0.5, 0.9], // cảnh báo khi biên độ phiên vượt P50 (dự kiến) và P90
};
const TIMEOUT_MS = 30_000;
export const errMsg = (err) => [err?.code, err?.message ?? err].filter(Boolean).join(' ');

/** Tải nến D1 một lần (cũ → mới; phần tử cuối là nến đang chạy nếu thị trường mở) */
export function fetchDailyCandles({ symbol = RANGE_DEFAULTS.symbol, count = RANGE_DEFAULTS.count } = {}) {
  return getCandles({ symbol, timeframe: 'D', count, credentials, timeoutMs: TIMEOUT_MS });
}

/** Số liệu biên độ ngay lúc gọi (tải nến mới). Lỗi thì throw. */
export async function getRangeState(opts = {}) {
  const o = { ...RANGE_DEFAULTS, ...opts };
  return buildState(await fetchDailyCandles(o), Date.now(), { fitWindow: o.fitWindow });
}

/** Báo cáo HTML cho lệnh /range. Lỗi thì trả câu báo lỗi thay vì throw. */
export async function rangeReport(opts = {}) {
  const o = { ...RANGE_DEFAULTS, ...opts };
  try {
    return reportText(await getRangeState(o), o);
  } catch (err) {
    console.error('[range] Lỗi lấy biên độ:', errMsg(err));
    return errorText(err);
  }
}

/**
 * Theo dõi nến D1 liên tục (tự kết nối lại khi mất kết nối hoặc treo) để:
 * - trả báo cáo / dòng tín hiệu tức thì, không phải tải lại nến;
 * - bắn cảnh báo khi biên độ phiên vượt P50, P90 (mỗi mức 1 lần/ngày).
 */
export function createRangeService(opts = {}) {
  const cfg = {
    ...RANGE_DEFAULTS,
    alertCheckMs: 5000, // kiểm tra cảnh báo tối đa 5 giây/lần
    staleMs: STALE_TIMEOUT_MS, // quá lâu không có giá mới trong giờ giao dịch => kết nối lại
    watchdogMs: WATCHDOG_TICK_MS,
    reconnectMs: RECONNECT_DELAY_MS,
    ...opts,
  };
  let bars = [];
  let lastUpdate = 0;
  let watcher = null;
  let running = false;
  let watchdog = null;
  let lastAlertCheck = 0;
  let armed = false; // lần kiểm tra đầu chỉ ghi nhận mức đã vượt, không gửi (tránh gửi lại khi khởi động lại)
  const alerted = new Set();
  const alertCallbacks = [];
  const waiters = [];

  function onData(candles) {
    bars = candles;
    lastUpdate = Date.now();
    if (bars.length >= MIN_DAYS) while (waiters.length) waiters.shift()();
    if (lastUpdate - lastAlertCheck >= cfg.alertCheckMs) {
      lastAlertCheck = lastUpdate;
      checkAlerts(lastUpdate);
    }
  }

  async function loop() {
    let delay = cfg.reconnectMs;
    while (running) {
      let connected = false;
      try {
        const w = await watchCandles(
          { symbol: cfg.symbol, timeframe: 'D', count: cfg.count, credentials, timeoutMs: TIMEOUT_MS },
          { onData, onError: (err) => console.error('[range] TradingView lỗi:', errMsg(err)) },
        );
        if (!running) {
          await w.stop();
          break;
        }
        watcher = w;
        connected = true;
        delay = cfg.reconnectMs;
        await w.closed;
      } catch (err) {
        console.error('[range] Không tải được nến D1:', errMsg(err));
      }
      watcher = null;
      if (!running) break;
      console.log(`[range] Kết nối lại TradingView sau ${Math.round(delay / 1000)}s...`);
      await sleep(delay);
      if (!connected) delay = Math.min(delay * 2, 60_000);
    }
  }

  // Socket có thể treo mà không báo lỗi => tự đóng để loop() kết nối lại (chỉ xét trong giờ giao dịch)
  function checkStale() {
    const now = Date.now();
    if (!watcher || !isGoldMarketOpen(now) || now - lastUpdate < cfg.staleMs) return;
    console.error(`[range] ${Math.round((now - lastUpdate) / 60_000)} phút không có giá mới, kết nối lại...`);
    lastUpdate = now;
    watcher.stop().catch(() => {});
  }

  function checkAlerts(nowMs) {
    let st;
    try {
      st = buildState(bars, nowMs, { fitWindow: cfg.fitWindow });
    } catch {
      return;
    }
    const fire = [];
    if (st.today) {
      for (const p of cfg.alertPercentiles) {
        const key = `${st.target.key}@${p}`;
        if (alerted.has(key) || st.today.used < st.forecast.quantile(p)) continue;
        alerted.add(key);
        if (armed) fire.push(p);
      }
    }
    armed = true;
    if (!fire.length) return;
    // Nhiều mức bị vượt cùng lúc (tin mạnh) => chỉ gửi 1 tin cho mức cao nhất
    const p = Math.max(...fire);
    const text = alertText(st, p, cfg);
    for (const cb of alertCallbacks) {
      Promise.resolve()
        .then(() => cb(text, { percentile: p, state: st }))
        .catch((err) => console.error('[range] Lỗi gửi cảnh báo:', err.message));
    }
  }

  const api = {
    config: cfg,
    /** Bắt đầu theo dõi (gọi 1 lần). Trả về chính service để viết gọn: createRangeService().start() */
    start() {
      if (running) return api;
      running = true;
      loop();
      watchdog = setInterval(checkStale, cfg.watchdogMs);
      return api;
    },
    async stop() {
      running = false;
      clearInterval(watchdog);
      if (watcher) await watcher.stop().catch(() => {});
    },
    /** Chờ có dữ liệu lần đầu */
    ready(timeoutMs = 60_000) {
      if (bars.length >= MIN_DAYS) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const done = () => {
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          const i = waiters.indexOf(done);
          if (i >= 0) waiters.splice(i, 1);
          reject(new Error(`Không nhận được nến D1 ${cfg.symbol} sau ${timeoutMs / 1000}s`));
        }, timeoutMs);
        waiters.push(done);
      });
    },
    /** Toàn bộ số liệu (object), xem buildState trong calc.js. Chưa có dữ liệu thì throw. */
    getState(nowMs = Date.now()) {
      return buildState(bars, nowMs, { fitWindow: cfg.fitWindow });
    },
    /** Báo cáo đầy đủ (HTML). Lỗi thì trả câu báo lỗi. */
    reportText(nowMs = Date.now()) {
      try {
        return reportText(api.getState(nowMs), cfg);
      } catch (err) {
        return errorText(err);
      }
    },
    /** 2–3 dòng biên độ gắn vào tín hiệu. Lỗi thì trả '' để không làm hỏng tin tín hiệu. */
    signalText(sig, nowMs = Date.now()) {
      try {
        return signalText(api.getState(nowMs), sig);
      } catch (err) {
        console.error('[range] signalText lỗi:', err.message);
        return '';
      }
    },
    /** cb(html, { percentile, state }) khi biên độ phiên vượt P50/P90 */
    onAlert(cb) {
      alertCallbacks.push(cb);
    },
    lastUpdate: () => lastUpdate,
    bars: () => bars,
  };
  return api;
}
