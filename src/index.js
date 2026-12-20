import { RECONNECT_DELAY_MS, RECONNECT_MAX_MS } from './config.js';
import { sleep } from './utils.js';
import { runSession } from './session.js';
import { startBot } from './bot.js';
import { startBridge } from './bridge/tcp.js';
import { onEaReady, onEaEvent } from './bridge/autobe.js';
import { log } from './log.js';

startBot(); // lệnh trade, /cisd, /tpr, /exp, /ea
startBridge({ onReady: onEaReady, onEvent: onEaEvent }); // TCP cho EA MT5 nhận lệnh từ bot, EA báo lại khi tự BE xong

// Nến TradingView cho hẹn /cisd. Lỗi liên tục (không nhận được dữ liệu: sai đăng nhập, bị chặn...) => giãn dần thời gian thử lại
let delay = RECONNECT_DELAY_MS;
while (true) {
  const gotData = await runSession();
  if (gotData) delay = RECONNECT_DELAY_MS;
  log(`Mất kết nối TradingView, thử lại sau ${delay / 1000}s...`);
  await sleep(delay);
  if (!gotData) delay = Math.min(delay * 2, RECONNECT_MAX_MS);
}
