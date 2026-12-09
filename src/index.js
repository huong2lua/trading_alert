import { RECONNECT_DELAY_MS, RECONNECT_MAX_MS } from './config.js';
import { sleep } from './utils.js';
import { runSession } from './session.js';
import { startBot } from './bot.js';
import { startCalendar } from './calendar/scheduler.js';
import { startBridge } from './bridge/tcp.js';
import { startRange } from './range/scheduler.js';
import { startAdvisor } from './advisor/index.js';

startBot(); // nhận lệnh /today, /week
startCalendar(); // bản tin 7h + báo trước 30 phút
startRange(); // biên độ ngày: báo cáo 7h T2–T6 + cảnh báo P50/P90
startAdvisor(); // đề xuất entry trong tin M15: thống kê ~100 ngày, tải lại 17:05 NY mỗi ngày
startBridge(); // TCP cho EA MT5 nhận lệnh từ bot

// Lỗi liên tục (phiên không nhận được dữ liệu: sai đăng nhập, bị chặn...) => giãn dần thời gian thử lại
let delay = RECONNECT_DELAY_MS;
while (true) {
  const gotData = await runSession();
  if (gotData) delay = RECONNECT_DELAY_MS;
  console.log(`Mất kết nối, thử lại sau ${delay / 1000}s...`);
  await sleep(delay);
  if (!gotData) delay = Math.min(delay * 2, RECONNECT_MAX_MS);
}
