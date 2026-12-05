// Bot biên độ ngày chạy riêng, không cần sửa bot chính. Chạy từ thư mục gốc project:
//   node src/range/run.js --print   in báo cáo ra màn hình (không gửi Telegram)
//   node src/range/run.js --now     gửi 1 báo cáo lên Telegram rồi thoát
//   node src/range/run.js --check   kiểm tra độ chính xác dự báo trên 250 phiên gần nhất
//   node src/range/run.js           chạy liên tục: báo cáo 7:00 T2–T6 (giờ VN) + cảnh báo
// Chạy 24/7: pm2 start src/range/run.js --name range-bot && pm2 save
//
// .env (tùy chọn): RANGE_CHAT_ID (mặc định TELEGRAM_CHAT_ID), RANGE_REPORT_TIME (mặc định 07:00, "off" = tắt),
//                  RANGE_ALERTS (mặc định 50,90; để trống = tắt cảnh báo)
import fs from 'node:fs';
import path from 'node:path';
import { TELEGRAM_CHAT_ID } from '../config.js';
import { backtest, dateKey, zonedParts } from './calc.js';
import { RANGE_DEFAULTS, createRangeService, errMsg, fetchDailyCandles, getRangeState } from './index.js';
import { reportText, toPlainText } from './message.js';

const CHAT_ID = process.env.RANGE_CHAT_ID || TELEGRAM_CHAT_ID;
const REPORT_TIME = (process.env.RANGE_REPORT_TIME || '07:00').trim();
const timeMatch = /^(\d{1,2}):(\d{2})$/.exec(REPORT_TIME);
const REPORT_MIN = timeMatch ? Number(timeMatch[1]) * 60 + Number(timeMatch[2]) : null; // "off" => tắt báo cáo sáng
if (!timeMatch && REPORT_TIME.toLowerCase() !== 'off') {
  console.warn(`[range] RANGE_REPORT_TIME="${REPORT_TIME}" sai định dạng HH:MM (vd 07:00) => tắt báo cáo sáng`);
}
const ALERTS = (process.env.RANGE_ALERTS ?? '50,90')
  .split(',')
  .map((s) => Number(s.trim()) / 100)
  .filter((p) => p > 0 && p < 1);
const STATE_FILE = path.resolve('data', 'range-state.json'); // data/ đã có trong .gitignore
const VN_TZ = 'Asia/Ho_Chi_Minh';

const args = process.argv.slice(2);
const mode = args.includes('--check') ? 'check' : args.includes('--print') ? 'print' : args.includes('--now') ? 'now' : 'run';

// Module Telegram chỉ được nạp trong main() khi cần gửi (nó báo lỗi nếu .env thiếu TELEGRAM_BOT_TOKEN)
let sendTelegram;
const send = async (text) => Boolean(await sendTelegram(text, { chatId: CHAT_ID }));

// Kết thúc lệnh chạy 1 lần (ép thoát nếu còn kết nối treo)
function finish(code) {
  process.exitCode = code;
  setTimeout(() => process.exit(code), 1000).unref();
}

/* ---------------- Báo cáo buổi sáng (chống gửi trùng kể cả khi khởi động lại) ---------------- */

const readLastReport = () => {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')).lastReport || '';
  } catch {
    return '';
  }
};
const writeLastReport = (key) => {
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify({ lastReport: key }));
  } catch (err) {
    console.error('[range] Không ghi được', STATE_FILE, err.message);
  }
};

let sending = false;
async function morningTick(svc) {
  if (REPORT_MIN === null || sending) return;
  const now = Date.now();
  const vn = zonedParts(now, VN_TZ);
  if (vn.weekday < 1 || vn.weekday > 5) return; // chỉ T2–T6
  const mins = vn.hour * 60 + vn.minute;
  if (mins < REPORT_MIN || mins >= REPORT_MIN + 30) return; // gửi trong 30 phút kể từ giờ hẹn
  const key = dateKey(vn);
  if (readLastReport() === key) return;
  let text;
  try {
    text = reportText(svc.getState(now), svc.config);
  } catch {
    return; // chưa có dữ liệu => thử lại ở lần kiểm tra sau
  }
  sending = true;
  try {
    if (await send(text)) {
      writeLastReport(key);
      console.log(`[range] Đã gửi báo cáo sáng ${key}`);
    }
  } finally {
    sending = false;
  }
}

/* ---------------- Kiểm tra độ chính xác ---------------- */

function printCheck(bt) {
  const pctS = (x) => `${(x * 100).toFixed(1)}%`;
  const d = (td) => `${String(td.day).padStart(2, '0')}/${String(td.month).padStart(2, '0')}/${td.year}`;
  const names = { model: 'Bot (dự kiến)', ADR5: 'ADR5', ADR10: 'ADR10', ADR20: 'ADR20', ATR14: 'ATR14 D1' };
  console.log(`\nKiểm tra dự báo ${RANGE_DEFAULTS.symbol} trên ${bt.days} phiên (${d(bt.from)} → ${d(bt.to)}), mỗi ngày chỉ dùng dữ liệu trước đó:`);
  console.log('Sai số điển hình giữa dự báo và biên độ thực tế (càng nhỏ càng tốt):');
  for (const [k, v] of Object.entries(bt.error)) console.log(`  ${names[k].padEnd(14)} ${pctS(v)}`);
  console.log(`Độ phủ: ${pctS(bt.inside50)} số ngày nằm trong P25–P75 (chuẩn 50%) · ${pctS(bt.below90)} số ngày ≤ P90 (chuẩn 90%)\n`);
}

/* ---------------- Chạy ---------------- */

async function main() {
  if (mode === 'now' || mode === 'run') {
    if (!CHAT_ID) {
      console.error('[range] Thiếu chat id: thêm RANGE_CHAT_ID (hoặc TELEGRAM_CHAT_ID) vào .env');
      return finish(1);
    }
    ({ sendTelegram } = await import('../outputs/telegram.js')); // báo lỗi ngay nếu .env thiếu TELEGRAM_BOT_TOKEN
  }

  if (mode === 'print' || mode === 'now') {
    const text = reportText(await getRangeState(), RANGE_DEFAULTS);
    if (mode === 'print') {
      console.log(toPlainText(text));
      return finish(0);
    }
    const ok = await send(text);
    console.log(ok ? '[range] Đã gửi báo cáo lên Telegram.' : '[range] Gửi thất bại.');
    return finish(ok ? 0 : 1);
  }

  if (mode === 'check') {
    printCheck(backtest(await fetchDailyCandles({ count: 1000 })));
    return finish(0);
  }

  // Chạy liên tục
  const svc = createRangeService({ alertPercentiles: ALERTS }).start();
  svc.onAlert((html) => send(html));
  const tick = () => morningTick(svc).catch((err) => console.error('[range] Lỗi báo cáo sáng:', err.message));
  svc
    .ready()
    .then(tick) // có dữ liệu là kiểm tra ngay, không chờ 20 giây
    .catch((err) => console.error('[range]', err.message, '(vẫn tiếp tục thử kết nối)'));
  setInterval(tick, 20_000);
  const alertInfo = ALERTS.map((p) => `P${Math.round(p * 100)}`).join(', ') || 'tắt';
  const reportInfo = REPORT_MIN === null ? 'tắt báo cáo sáng' : `báo cáo ${REPORT_TIME} T2–T6 (giờ VN)`;
  console.log(`[range] Bot biên độ ${RANGE_DEFAULTS.symbol} đang chạy · ${reportInfo} · cảnh báo: ${alertInfo}`);
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, async () => {
      await svc.stop();
      process.exit(0);
    });
  }
}

main().catch((err) => {
  console.error('[range]', errMsg(err));
  finish(1);
});
