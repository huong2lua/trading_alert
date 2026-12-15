import {
  HISTORY,
  ATR_LEN,
  TIMEFRAME,
  EXNESS_INSTRUMENT,
  EXNESS_TIMEFRAME,
  TF_MS,
  HISTORY_CHUNK_MS,
  MAX_HISTORY_CHUNKS,
  CANDLE_DELAY_MS,
  CANDLE_RETRIES,
  CANDLE_RETRY_MS,
  MAX_FETCH_ERRORS,
} from './config.js';
import { sleep } from './utils.js';
import { getClient } from './exness/client.js';
import { analyzeClosedCandle } from './analyze.js';
import { isGoldMarketOpen } from './market.js';
import { onClosedCandle } from './autotrade.js';

// Nến Exness (time = ms) -> dạng chỉ báo dùng (time = giây, giờ mở nến)
const toCandle = (c) => ({ time: c.time / 1000, open: c.open, high: c.high, low: c.low, close: c.close });

// Nến đã đóng trong [fromMs, toMs), cũ -> mới
async function fetchClosed(fromMs, toMs) {
  const list = await getClient().getClosedCandles({
    instrument: EXNESS_INSTRUMENT,
    timeframe: EXNESS_TIMEFRAME,
    tfMs: TF_MS,
    from: fromMs,
    to: toMs,
  });
  return list.map(toCandle);
}

// Lấy lùi từng khúc HISTORY_CHUNK_MS cho tới khi đủ HISTORY nến
async function loadHistory() {
  const cur = Math.floor(Date.now() / TF_MS) * TF_MS; // giờ mở nến đang chạy
  let to = cur;
  let candles = [];
  for (let i = 0; i < MAX_HISTORY_CHUNKS && candles.length < HISTORY; i++) {
    const from = to - HISTORY_CHUNK_MS;
    candles = [...(await fetchClosed(from, to)), ...candles]; // khúc cũ hơn ghép lên đầu, [from, to) không chồng nhau
    to = from;
  }
  return candles.slice(-HISTORY);
}

/**
 * Một phiên lấy nến Exness cho hẹn /cisd: nạp lịch sử rồi lấy nến ở mỗi mốc đóng nến.
 * Không bao giờ throw. Trả true nếu đã nạp được lịch sử (index.js dựa vào đó để giãn thời gian thử lại).
 */
export async function runSession() {
  // Nạp lịch sử: chỉ ghi nhận, không xử lý hẹn
  let candles;
  try {
    candles = await loadHistory();
  } catch (err) {
    console.error('Lỗi nạp nến lịch sử Exness:', err.message);
    return false;
  }
  if (candles.length <= ATR_LEN) {
    console.error(`Chỉ có ${candles.length} nến lịch sử Exness, chưa đủ để tính ATR`);
    return false;
  }
  const lastTime = () => candles[candles.length - 1].time * 1000; // ms
  console.log(`Exness: đã nạp ${candles.length} nến ${EXNESS_INSTRUMENT} M${TIMEFRAME}, nến gần nhất ${new Date(lastTime()).toISOString()}`);

  let errors = 0;
  while (true) {
    const nextClose = Math.floor(Date.now() / TF_MS) * TF_MS + TF_MS;
    await sleep(nextClose - Date.now() + CANDLE_DELAY_MS);
    const barOpen = nextClose - TF_MS; // nến vừa đóng
    if (!isGoldMarketOpen(barOpen)) continue; // cuối tuần, nghỉ phiên: không có nến, khỏi gọi API

    try {
      // Lấy mọi nến sau nến cuối đang giữ (bù nến bị lỡ, tối đa 1 khúc để không vượt giới hạn nến/request);
      // chưa có nến vừa đóng thì thử lại
      const from = Math.max(lastTime() + TF_MS, nextClose - HISTORY_CHUNK_MS);
      let fresh = [];
      for (let i = 0; i < CANDLE_RETRIES; i++) {
        fresh = await fetchClosed(from, nextClose);
        if (fresh.length && fresh[fresh.length - 1].time * 1000 === barOpen) break;
        await sleep(CANDLE_RETRY_MS);
      }
      errors = 0;

      fresh = fresh.filter((c) => c.time * 1000 > lastTime());
      if (!fresh.length) continue; // không có nến (vd. ngày lễ)
      candles.push(...fresh);
      if (candles.length > HISTORY) candles.splice(0, candles.length - HISTORY);

      // Chỉ xử lý hẹn cho đúng nến vừa đóng, nến bù muộn thì chỉ ghi nhận
      if (lastTime() === barOpen) onClosedCandle(analyzeClosedCandle(candles)); // không throw
      else console.log(`Nến ${new Date(barOpen).toISOString()} chưa có, đã bù ${fresh.length} nến cũ`);
    } catch (err) {
      errors++;
      console.error(`Lỗi lấy nến Exness (${errors}/${MAX_FETCH_ERRORS}):`, err.message);
      if (errors >= MAX_FETCH_ERRORS) return true;
    }
  }
}
