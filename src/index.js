import { RECONNECT_DELAY_MS, RECONNECT_MAX_MS, EXNESS_READY } from './config.js';
import { sleep } from './utils.js';
import { runSession } from './session.js';
import { startBot } from './bot.js';
import { startBridge } from './bridge/tcp.js';

startBot(); // lệnh trade, /cisd, /tpr, /exp, /ea
startBridge(); // TCP cho EA MT5 nhận lệnh từ bot

if (!EXNESS_READY) {
  console.warn('[CISD] Thiếu EXNESS_GATEWAY_URL / EXNESS_API_KEY / EXNESS_PRIVATE_KEY / EXNESS_ACCOUNT_ID: không lấy nến, hẹn /cisd sẽ không bắn');
} else {
  // Lỗi liên tục (không nạp được lịch sử: sai khoá, mất mạng...) => giãn dần thời gian thử lại
  let delay = RECONNECT_DELAY_MS;
  while (true) {
    const gotData = await runSession();
    if (gotData) delay = RECONNECT_DELAY_MS;
    console.log(`Phiên nến Exness dừng, thử lại sau ${delay / 1000}s...`);
    await sleep(delay);
    if (!gotData) delay = Math.min(delay * 2, RECONNECT_MAX_MS);
  }
}
