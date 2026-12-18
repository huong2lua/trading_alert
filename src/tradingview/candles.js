import { TradingViewClient } from './client.js';
import { TradingViewError, toTvError } from './errors.js';

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_CHUNK = 5_000; // số nến tối đa xin server mỗi lần

// query: { symbol, timeframe = 'D', count = 100, credentials, timeoutMs = 15000 } (hoặc chỉ chuỗi symbol)
function parseQuery(query) {
  const q = typeof query === 'string' ? { symbol: query } : (query ?? {});
  const symbol = typeof q.symbol === 'string' ? q.symbol.trim() : '';
  if (!symbol) throw new TradingViewError('INVALID_ARGUMENT', 'Thiếu symbol');
  const count = q.count ?? 100;
  if (!Number.isInteger(count) || count < 1) throw new TradingViewError('INVALID_ARGUMENT', 'count phải là số nguyên dương');
  const timeoutMs = q.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new TradingViewError('INVALID_ARGUMENT', 'timeoutMs phải là số dương');
  return { symbol, count, timeoutMs, timeframe: q.timeframe ?? 'D', credentials: q.credentials };
}

// maxBars: chỉ watchCandles truyền (giữ `count` nến mới nhất). Tải 1 lần thì không giới hạn vì fetchMore nới quá count
const openMarket = (chart, q, maxBars) =>
  chart.setMarket(q.symbol, { timeframe: q.timeframe, count: Math.min(q.count, MAX_CHUNK), maxBars });

/**
 * Gọi onDone(info) khi đã tải xong lịch sử. deep = true: sau mỗi đợt server gửi xong mà chưa đủ
 * `count` nến thì xin thêm (tối đa 5000/lần), đến khi đủ hoặc server hết dữ liệu.
 */
function loadHistory(chart, count, deep, onDone) {
  let previousSize = -1;
  let done = false;
  chart.on('seriesCompleted', (info) => {
    if (done) return;
    const size = chart.candleCount;
    const exhausted = info.dataCompleted !== undefined || size <= previousSize;
    if (!deep || size >= count || exhausted) {
      done = true;
      onDone(info);
      return;
    }
    previousSize = size;
    chart.fetchMore(Math.min(count - size, MAX_CHUNK));
  });
}

function noDataError(symbol, info) {
  const reason = info?.dataCompleted === 'limit' ? ' (server báo giới hạn truy cập: khung/khoảng này có thể cần tài khoản)' : '';
  return new TradingViewError('NO_DATA', `Không có nến nào cho ${symbol}${reason}`, { details: info?.raw });
}

// Tải một bộ nến trên kết nối có sẵn rồi xoá chart (không đóng kết nối). Lỗi/timeout => reject TradingViewError.
function loadCandles(client, q) {
  const label = `getCandles(${q.symbol})`;
  return new Promise((resolve, reject) => {
    let settled = false;
    let chart;
    const offs = [];
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const off of offs) off();
      try {
        chart?.delete();
      } catch {}
      if (err) reject(err);
      else resolve(value);
    };
    const timer = setTimeout(() => finish(new TradingViewError('TIMEOUT', `${label} quá ${q.timeoutMs} ms`)), q.timeoutMs);
    offs.push(
      client.on('error', (err) => finish(err)),
      client.on('close', () => finish(new TradingViewError('DISCONNECTED', `Mất kết nối khi ${label}`))),
    );

    try {
      chart = client.createChart();
      chart.on('error', (err) => finish(toTvError(err)));
      loadHistory(chart, q.count, true, (info) => {
        const candles = chart.candles.slice(-q.count);
        if (candles.length) finish(undefined, candles);
        else finish(noDataError(q.symbol, info));
      });
      openMarket(chart, q);
    } catch (err) {
      finish(toTvError(err, 'INVALID_ARGUMENT'));
    }
  });
}

/**
 * Tải nhiều bộ nến LẦN LƯỢT trên cùng một kết nối (1 lần đăng nhập + 1 WebSocket) rồi đóng kết nối.
 * Kết quả theo thứ tự `queries`; credentials lấy từ query đầu. Một query lỗi/timeout => reject TradingViewError.
 * Không tải song song để không vượt số chart tối đa của tài khoản.
 * @example const [d1, w1] = await getCandlesMany([{ symbol, timeframe: 'D', count: 3 }, { symbol, timeframe: 'W', count: 3 }])
 */
export async function getCandlesMany(queries) {
  const qs = queries.map(parseQuery);
  if (!qs.length) return [];
  const client = new TradingViewClient({ credentials: qs[0].credentials });
  try {
    const out = [];
    for (const q of qs) out.push(await loadCandles(client, q));
    return out;
  } finally {
    await client.close();
  }
}

/**
 * Tải `count` nến gần nhất một lần (cũ -> mới; phần tử cuối là nến đang chạy nếu thị trường mở),
 * rồi đóng kết nối. Lỗi/timeout => reject TradingViewError.
 * @example await getCandles({ symbol: 'OANDA:XAUUSD', timeframe: '15', count: 300 })
 */
export async function getCandles(query) {
  const [candles] = await getCandlesMany([query]);
  return candles;
}

/**
 * Theo dõi nến liên tục trên một kết nối riêng. onData(candles) nhận toàn bộ `count` nến gần nhất
 * (mảng đóng băng, cũ -> mới) lần đầu khi tải xong rồi mỗi lần giá đổi.
 * Trả Promise resolve { stop(), closed, latest } khi đã có dữ liệu; reject nếu lỗi/timeout trước đó.
 * Lỗi sau khi đã chạy (mất kết nối...) => gọi onError(err), watcher tự dừng và `closed` resolve.
 */
export function watchCandles(query, { onData, onError } = {}) {
  let q;
  try {
    if (typeof onData !== 'function') throw new TradingViewError('INVALID_ARGUMENT', 'onData phải là hàm');
    q = parseQuery(query);
  } catch (err) {
    return Promise.reject(err);
  }
  const label = `watchCandles(${q.symbol})`;
  const client = new TradingViewClient({ credentials: q.credentials });

  return new Promise((resolve, reject) => {
    let active = true;
    let started = false;
    let latest = Object.freeze([]);
    let chart;
    let stopPromise;
    let resolveClosed;
    const closed = new Promise((r) => (resolveClosed = r));
    const offs = [];

    const stop = () => {
      if (stopPromise) return stopPromise;
      active = false;
      clearTimeout(timer);
      for (const off of offs) off();
      try {
        chart?.delete();
      } catch {}
      stopPromise = client.close().then(() => resolveClosed());
      return stopPromise;
    };
    const report = (err) => {
      try {
        onError?.(err);
      } catch (e) {
        console.error('[tradingview] onError lỗi:', e);
      }
    };
    // Trước khi chạy: reject Promise; sau khi chạy: báo qua onError. Cả hai đều dừng watcher.
    const fail = (raw) => {
      if (!active) return;
      const err = toTvError(raw);
      const closing = stop();
      if (started) report(err);
      else closing.then(() => reject(err));
    };
    const watcher = {
      stop,
      closed,
      get latest() {
        return latest;
      },
    };

    const timer = setTimeout(() => {
      if (!started) fail(new TradingViewError('TIMEOUT', `${label} quá ${q.timeoutMs} ms`));
    }, q.timeoutMs);
    offs.push(
      client.on('error', fail),
      client.on('close', () => fail(new TradingViewError('DISCONNECTED', `Mất kết nối khi ${label}`))),
    );

    // Chart chỉ giữ `count` nến mới nhất (maxBars) và nến đã đóng băng sẵn => chỉ cần đóng băng bản sao mảng
    const publish = () => {
      latest = Object.freeze(chart.candles);
      try {
        onData(latest);
      } catch (err) {
        if (active) report(new TradingViewError('CALLBACK_ERROR', 'onData ném lỗi', { cause: err }));
      }
    };

    try {
      chart = client.createChart();
      chart.on('error', fail);
      chart.on('update', (changes) => {
        if (started && active && changes.includes('$prices')) publish();
      });
      loadHistory(chart, q.count, false, (info) => {
        if (!chart.candleCount) return fail(noDataError(q.symbol, info));
        started = true;
        clearTimeout(timer);
        publish();
        resolve(watcher);
      });
      openMarket(chart, q, q.count);
    } catch (err) {
      fail(err);
    }
  });
}
