// Bot biên độ ngày chạy trong bot chính (src/index.js gọi startRange()):
// báo cáo sáng T2–T6 (giờ VN) + cảnh báo khi biên độ phiên vượt P50/P90.
//
// .env (tùy chọn): RANGE_CHAT_ID (mặc định TELEGRAM_CHAT_ID), RANGE_REPORT_TIME (mặc định 07:00, "off" = tắt),
//                  RANGE_ALERTS (mặc định 50,90; để trống = tắt cảnh báo)
import fs from 'node:fs';
import path from 'node:path';
import { TELEGRAM_CHAT_ID } from '../config.js';
import { sendTelegram } from '../outputs/telegram.js';
import { VN_TZ, dateKey, zonedParts } from '../time.js';
import { createRangeService, rangeReport } from './index.js';
import { reportText } from './message.js';

const CHAT_ID = process.env.RANGE_CHAT_ID || TELEGRAM_CHAT_ID;
const REPORT_TIME = (process.env.RANGE_REPORT_TIME || '07:00').trim();
const timeMatch = /^(\d{1,2}):(\d{2})$/.exec(REPORT_TIME);
const REPORT_MIN = timeMatch ? Number(timeMatch[1]) * 60 + Number(timeMatch[2]) : null; // "off" => tắt báo cáo sáng
const CATCHUP_MIN = 6 * 60; // khởi động lại muộn vẫn gửi bù trong 6 tiếng kể từ giờ hẹn
const ALERTS = (process.env.RANGE_ALERTS ?? '50,90')
  .split(',')
  .map((s) => Number(s.trim()) / 100)
  .filter((p) => p > 0 && p < 1);
const STATE_FILE = path.resolve('data', 'range-state.json'); // data/ đã có trong .gitignore
const WARN_EVERY_MS = 5 * 60_000;

const send = async (text) => Boolean(await sendTelegram(text, { chatId: CHAT_ID }));

/* ---------------- Báo cáo buổi sáng (chống gửi trùng kể cả khi khởi động lại) ---------------- */

// Ngày đã gửi báo cáo: đọc file 1 lần lúc khởi động, sau đó giữ trong bộ nhớ (tick 20 giây/lần không đọc đĩa)
let lastReport = (() => {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')).lastReport || '';
  } catch {
    return '';
  }
})();
const writeLastReport = (key) => {
  lastReport = key;
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify({ lastReport: key }));
  } catch (err) {
    console.error('[range] Không ghi được', STATE_FILE, err.message);
  }
};

let sending = false;
let lastWarn = 0;
const warn = (msg) => {
  const now = Date.now();
  if (now - lastWarn < WARN_EVERY_MS) return; // tránh tràn log (tick 20 giây/lần)
  lastWarn = now;
  console.error(msg);
};

async function morningTick(svc) {
  if (REPORT_MIN === null || sending) return;
  const now = Date.now();
  const vn = zonedParts(now, VN_TZ);
  if (vn.weekday < 1 || vn.weekday > 5) return; // chỉ T2–T6
  const mins = vn.hour * 60 + vn.minute;
  if (mins < REPORT_MIN || mins >= REPORT_MIN + CATCHUP_MIN) return;
  const key = dateKey(vn);
  if (lastReport === key) return;
  let text;
  try {
    text = reportText(svc.getState(now), svc.config);
  } catch (err) {
    warn(`[range] Chưa tạo được báo cáo sáng ${key}: ${err.message} (sẽ thử lại)`);
    return;
  }
  sending = true;
  try {
    if (await send(text)) {
      writeLastReport(key);
      console.log(`[range] Đã gửi báo cáo sáng ${key}`);
    } else {
      warn(`[range] Gửi báo cáo sáng ${key} thất bại (sẽ thử lại)`);
    }
  } finally {
    sending = false;
  }
}

/* ---------------- Khởi động ---------------- */

let service = null;

/** Bắt đầu theo dõi nến D1, báo cáo sáng và cảnh báo. Gọi 1 lần. */
export function startRange() {
  if (service) return service;
  if (!timeMatch && REPORT_TIME.toLowerCase() !== 'off') {
    console.warn(`[range] RANGE_REPORT_TIME="${REPORT_TIME}" sai định dạng HH:MM (vd 07:00) => tắt báo cáo sáng`);
  }
  if (!CHAT_ID) {
    console.error('[range] Thiếu chat id: thêm RANGE_CHAT_ID (hoặc TELEGRAM_CHAT_ID) vào .env => không chạy bot biên độ');
    return null;
  }
  const svc = createRangeService({ alertPercentiles: ALERTS }).start();
  service = svc;
  svc.onAlert((html) => send(html));
  const tick = () => morningTick(svc).catch((err) => console.error('[range] Lỗi báo cáo sáng:', err.message));
  svc
    .ready()
    .then(tick) // có dữ liệu là kiểm tra ngay, không chờ 20 giây
    .catch((err) => console.error('[range]', err.message, '(vẫn tiếp tục thử kết nối)'));
  setInterval(tick, 20_000);
  const alertInfo = ALERTS.map((p) => `P${Math.round(p * 100)}`).join(', ') || 'tắt';
  const reportInfo = REPORT_MIN === null ? 'tắt báo cáo sáng' : `báo cáo ${REPORT_TIME} T2–T6 (giờ VN)`;
  console.log(`[range] Bot biên độ ${svc.config.symbol} đang chạy · ${reportInfo} · cảnh báo: ${alertInfo}`);
  return svc;
}

/** Báo cáo cho lệnh /range: dùng dữ liệu đang theo dõi, chưa có thì tải nến mới */
export async function rangeNow() {
  if (service) {
    try {
      return reportText(service.getState(), service.config);
    } catch {
      // chưa có dữ liệu => tải trực tiếp
    }
  }
  return rangeReport();
}
