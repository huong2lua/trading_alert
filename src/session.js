import { TradingViewClient } from './tradingview/index.js';
import {
  SYMBOL,
  TIMEFRAME,
  HISTORY,
  MACD_SLOW,
  SEND_ONLY_ON_CHANGE,
  CHANGE_MODE,
  TELEGRAM_CHAT_ID,
  FORWARD_CHAT_ID,
  SILENT_WHEN_UNCHANGED,
  STALE_TIMEOUT_MS,
  WATCHDOG_TICK_MS,
  WEB_HISTORY_HOURS,
  credentials,
} from './config.js';
import { analyzeClosedCandle } from './analyze.js';
import { staleWatchdog } from './market.js';
import { formatMessage0, sendTelegram, forwardTelegram, buildKeyboard } from './outputs/telegram.js';
import { publishCandle, missingCandles, backfillCandles } from './web/server.js';

// Tin bù cho web chỉ dựng cho nến có ít nhất chừng này nến trước nó (chỉ báo đã hội tụ như lúc chạy thật).
// M15: 500 nến tải về thì 48 giờ cuối (192 nến) luôn đủ
const BACKFILL_WARMUP = 200;

// Dựng tin cho nến vừa đóng, dùng chung cho tin thật và tin bù của web. Không gửi (SEND_ONLY_ON_CHANGE) => null.
// at: mốc gửi (ms) cho tag #T/#D, bỏ trống = bây giờ
function buildMessage(result, at) {
  const changed = CHANGE_MODE === 'signal' ? result.signalChanged : result.macdChanged;
  const hasEvent = Boolean(result.cisd || result.rsiFan);
  if (SEND_ONLY_ON_CHANGE && !changed && !hasEvent) return null;
  return {
    changed,
    forward: changed || hasEvent, // đổi trạng thái, có CISD hoặc RSI quạt mở => forward sang kênh B, vào kênh ⭐ của web
    text: formatMessage0(result, { mode: CHANGE_MODE, at }),
    keyboard: buildKeyboard(result),
  };
}

// Gửi tin cho nến vừa đóng (time = giờ mở của nến đó) tới web và Telegram, cùng 1 bản tin (giờ #T hai bên khớp nhau)
function publish(result, time) {
  const msg = result && buildMessage(result);
  if (!msg) return;
  // console.log(result); // open only when test
  publishCandle({ time, html: msg.text, keyboard: msg.keyboard, forward: msg.forward }); // web: lưu lịch sử 2 ngày + đẩy tới trình duyệt, không throw
  sendTelegram(msg.text, {
    replyMarkup: msg.keyboard,
    silent: SILENT_WHEN_UNCHANGED && !msg.changed, // chỉ có chuông khi đổi trạng thái
  }).then((sent) => {
    if (msg.forward && FORWARD_CHAT_ID && sent) forwardTelegram(TELEGRAM_CHAT_ID, sent.message_id, FORWARD_CHAT_ID);
  });
}

/**
 * Web: bù tin cho các nến đã đóng trong WEB_HISTORY_HOURS mà lịch sử web chưa có (lần đầu chạy chưa có file,
 * process tắt hoặc mất kết nối lúc nến đóng). Chỉ cho web, không gửi Telegram.
 * candles: nến vừa tải, cũ -> mới. cutoff = giờ mở nến đang chạy: nến đó phiên này tự gửi khi nó đóng.
 * Mốc gửi của nến i = lúc nến i+1 mở, đúng lúc phiên thật gửi tin (nến cuối T6 thì là lúc mở tuần mới).
 */
function backfillWeb(candles, cutoff) {
  const closedCount = candles.findIndex((c) => c.time >= cutoff); // số nến đã đóng
  if (closedCount <= 0) return;
  const from = Date.now() - WEB_HISTORY_HOURS * 3_600_000;
  const range = [];
  for (let i = Math.max(BACKFILL_WARMUP, MACD_SLOW + 2); i < closedCount; i++) {
    if (candles[i + 1].time * 1000 >= from) range.push(i);
  }
  const missing = missingCandles(range.map((i) => candles[i].time)); // web tắt => rỗng
  if (!missing.size) return;

  const list = [];
  for (const i of range) {
    if (!missing.has(candles[i].time)) continue;
    const at = candles[i + 1].time * 1000;
    const result = analyzeClosedCandle(candles.slice(0, i + 1));
    const msg = result && buildMessage(result, at);
    if (msg) list.push({ time: candles[i].time, at, html: msg.text, keyboard: msg.keyboard, forward: msg.forward });
  }
  backfillCandles(list);
}

/**
 * Một phiên kết nối TradingView, kết thúc khi kết nối đóng (mất mạng, chart lỗi, treo quá lâu).
 * Không bao giờ throw. Trả true nếu phiên đã nhận được dữ liệu (index.js dựa vào đó để giãn thời gian thử lại).
 */
export async function runSession() {
  const client = new TradingViewClient({ credentials });
  const closed = new Promise((resolve) => client.on('close', resolve)); // tạo trước khi await để không lỡ sự kiện
  client.on('error', (err) => console.error('Client error:', err.code ?? '', err.message));
  let gotData = false;
  let watchdog;

  try {
    await client.ready;
    console.log(`TradingView: ${credentials ? 'đăng nhập' : 'ẩn danh'}`);
    const chart = client.createChart();

    // Lỗi chart bất kỳ (mất kết nối, lỗi mã, lỗi series...) => đóng phiên để index.js kết nối lại
    chart.on('error', (err) => {
      console.error('Chart error:', err.code, err.message);
      client.close();
    });
    chart.on('symbolLoaded', (info) => console.log(`Loaded => ${info.pro_name ?? SYMBOL}`));

    // Socket có thể treo mà không bắn 'close' => tự đóng (chỉ tính lúc thị trường mở)
    watchdog = staleWatchdog(STALE_TIMEOUT_MS, WATCHDOG_TICK_MS, (idle) => {
      console.error(`Không có update ${Math.round(idle / 60_000)} phút, kết nối lại...`);
      client.close();
    });

    let openTime = null; // time của nến đang chạy

    // Series tải xong (ngay sau update đầu tiên) => bù lịch sử web, mỗi phiên 1 lần
    let backfilled = false;
    chart.on('seriesCompleted', () => {
      if (backfilled || chart.candleCount < MACD_SLOW + 3) return;
      backfilled = true;
      try {
        backfillWeb(chart.candles, openTime ?? chart.lastCandle.time);
      } catch (err) {
        console.error('[WEB] Lỗi bù lịch sử:', err.message);
      }
    });

    chart.on('update', () => {
      watchdog.touch();
      gotData = true;
      if (chart.candleCount < MACD_SLOW + 3) return;
      const forming = chart.lastCandle; // mỗi tick chỉ đọc nến cuối, không copy cả mảng

      // Lần đầu: chỉ ghi nhận nến đang chạy
      if (openTime === null) {
        openTime = forming.time;
        return;
      }
      // Nến mới mở => nến trước đó vừa đóng
      if (forming.time === openTime) return;
      openTime = forming.time;
      const closedCandles = chart.candles.slice(0, -1); // phần tử cuối là nến vừa đóng
      publish(analyzeClosedCandle(closedCandles), closedCandles.at(-1).time);
    });

    chart.setMarket(SYMBOL, { timeframe: TIMEFRAME, count: HISTORY });
    await closed;
  } catch (err) {
    console.error('Kết nối thất bại:', err.message);
  } finally {
    watchdog?.stop();
    await client.close(); // không bao giờ reject; đã đóng thì trả về ngay
  }
  return gotData;
}
