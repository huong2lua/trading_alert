import {
  HISTORY,
  MACD_SLOW,
  SEND_ONLY_ON_CHANGE,
  CHANGE_MODE,
  TELEGRAM_CHAT_ID,
  FORWARD_CHAT_ID,
  SILENT_WHEN_UNCHANGED,
  EXNESS_INSTRUMENT,
  TF_MS,
  HISTORY_DAYS,
  MAX_HISTORY_CHUNKS,
  CANDLE_DELAY_MS,
  CANDLE_RETRIES,
  CANDLE_RETRY_MS,
  MAX_FETCH_ERRORS,
} from './config.js';
import { sleep } from './utils.js';
import { getClient } from './exness/trader.js';
import { analyzeClosedCandle } from './analyze.js';
import { formatMessage0, sendTelegram, forwardTelegram, buildKeyboard } from './outputs/telegram.js';

// Nến Exness (time = ms) -> định dạng cũ của TradingView (time = giây, giờ mở nến)
const toCandle = (c) => ({ time: c.time / 1000, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume });

// Nến đã đóng trong [fromMs, toMs), cũ -> mới
async function fetchClosed(fromMs, toMs) {
  const list = await getClient().getClosedCandles({ instrument: EXNESS_INSTRUMENT, tfMs: TF_MS, from: fromMs, to: toMs });
  return list.map(toCandle);
}

function handleClosed(candles) {
  const result = analyzeClosedCandle(candles);
  if (!result) return;
  const changed = CHANGE_MODE === 'signal' ? result.signalChanged : result.macdChanged;
  if (SEND_ONLY_ON_CHANGE && !changed) return;

  // console.log(result); // open only when test
  const text = formatMessage0(result, { mode: CHANGE_MODE });
  if (text) {
    sendTelegram(text, {
      replyMarkup: buildKeyboard(result),
      silent: SILENT_WHEN_UNCHANGED && !changed, // chỉ có chuông khi đổi trạng thái
    }).then((msg) => {
      // Đổi màu => forward tin vừa gửi ở kênh A sang kênh B
      if (changed && FORWARD_CHAT_ID && msg) forwardTelegram(TELEGRAM_CHAT_ID, msg.message_id, FORWARD_CHAT_ID);
    });
  }
}

// Lấy lùi từng khúc HISTORY_DAYS ngày cho tới khi đủ HISTORY nến (mỗi khúc chỉ rộng bằng mức đã chạy thật)
export async function loadHistory() {
  const cur = Math.floor(Date.now() / TF_MS) * TF_MS; // giờ mở nến đang chạy
  let to = cur;
  let candles = [];
  for (let i = 0; i < MAX_HISTORY_CHUNKS && candles.length < HISTORY; i++) {
    const from = to - HISTORY_DAYS * 24 * 3600e3;
    candles = [...(await fetchClosed(from, to)), ...candles]; // khúc cũ hơn ghép lên đầu, [from, to) không chồng nhau
    to = from;
  }
  return candles.slice(-HISTORY);
}

// Một phiên lấy nến từ Exness. Resolve (không reject) khi lỗi để index.js thử lại
export async function runSession() {
  // Nạp lịch sử: chỉ ghi nhận, không gửi tin
  let candles;
  try {
    candles = await loadHistory();
  } catch (err) {
    console.error('Lỗi nạp nến lịch sử Exness:', err.message);
    return;
  }
  if (candles.length < MACD_SLOW + 3) {
    console.error(`Chỉ có ${candles.length} nến lịch sử, chưa đủ để tính chỉ báo`);
    return;
  }
  const lastTime = () => candles[candles.length - 1].time * 1000; // ms
  console.log(`Exness: đã nạp ${candles.length} nến ${EXNESS_INSTRUMENT} M15, nến gần nhất ${new Date(lastTime()).toISOString()}`);

  let errors = 0;
  while (true) {
    const nextClose = Math.floor(Date.now() / TF_MS) * TF_MS + TF_MS;
    await sleep(nextClose - Date.now() + CANDLE_DELAY_MS);
    const barOpen = nextClose - TF_MS; // nến vừa đóng

    try {
      // Lấy mọi nến sau nến cuối đang giữ (bù nến bị lỡ); chưa có nến vừa đóng thì thử lại
      let fresh = [];
      for (let i = 0; i < CANDLE_RETRIES; i++) {
        fresh = await fetchClosed(lastTime() + TF_MS, nextClose);
        if (fresh.length && fresh[fresh.length - 1].time * 1000 === barOpen) break;
        await sleep(CANDLE_RETRY_MS);
      }
      errors = 0;

      fresh = fresh.filter((c) => c.time * 1000 > lastTime());
      if (!fresh.length) continue; // không có nến (vd. thị trường nghỉ cuối tuần)
      candles.push(...fresh);
      if (candles.length > HISTORY) candles.splice(0, candles.length - HISTORY);

      // Chỉ báo tin cho đúng nến vừa đóng, nến bù muộn thì chỉ ghi nhận
      if (lastTime() === barOpen) handleClosed(candles);
      else console.log(`Nến ${new Date(barOpen).toISOString()} chưa có, đã bù ${fresh.length} nến cũ`);
    } catch (err) {
      errors++;
      console.error(`Lỗi lấy nến Exness (${errors}/${MAX_FETCH_ERRORS}):`, err.message);
      if (errors >= MAX_FETCH_ERRORS) return;
    }
  }
}
