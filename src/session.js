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
  credentials,
} from './config.js';
import { analyzeClosedCandle } from './analyze.js';
import { staleWatchdog } from './market.js';
import { formatMessage0, sendTelegram, forwardTelegram, buildKeyboard } from './outputs/telegram.js';
import { getAdvice } from './advisor/index.js';

// Gửi tin cho nến vừa đóng; đổi trạng thái hoặc có CISD thì forward sang kênh B
function publish(result) {
  if (!result) return;
  const changed = CHANGE_MODE === 'signal' ? result.signalChanged : result.macdChanged;
  const hasCisd = Boolean(result.cisd);
  if (SEND_ONLY_ON_CHANGE && !changed && !hasCisd) return;

  // console.log(result); // open only when test
  const advice = getAdvice(result); // mục đề xuất trong tin; không bao giờ throw, lỗi => null (tin vẫn gửi)
  sendTelegram(formatMessage0(result, { mode: CHANGE_MODE, advice }), {
    replyMarkup: buildKeyboard(result),
    silent: SILENT_WHEN_UNCHANGED && !changed, // chỉ có chuông khi đổi trạng thái
  }).then((msg) => {
    if ((changed || hasCisd) && FORWARD_CHAT_ID && msg) forwardTelegram(TELEGRAM_CHAT_ID, msg.message_id, FORWARD_CHAT_ID);
  });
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
    chart.on('symbolLoaded', (info) => console.log(`Symbol loaded => ${info.pro_name ?? SYMBOL}`));

    // Socket có thể treo mà không bắn 'close' => tự đóng (chỉ tính lúc thị trường mở)
    watchdog = staleWatchdog(STALE_TIMEOUT_MS, WATCHDOG_TICK_MS, (idle) => {
      console.error(`Không có update ${Math.round(idle / 60_000)} phút, kết nối lại...`);
      client.close();
    });

    let openTime = null; // time của nến đang chạy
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
      publish(analyzeClosedCandle(chart.candles.slice(0, -1))); // phần tử cuối là nến vừa đóng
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
