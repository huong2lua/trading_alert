// Công cụ dòng lệnh cho bot biên độ ngày. Bot chính (npm start) đã tự chạy báo cáo sáng + cảnh báo
// qua startRange() trong src/range/scheduler.js, không cần process riêng. Chạy từ thư mục gốc project:
//   node src/range/run.js --print   in báo cáo ra màn hình (không gửi Telegram)
//   node src/range/run.js --now     gửi 1 báo cáo lên Telegram rồi thoát
//   node src/range/run.js --check   kiểm tra độ chính xác dự báo trên 250 phiên gần nhất
//
// .env (tùy chọn): RANGE_CHAT_ID (mặc định TELEGRAM_CHAT_ID)
import { TELEGRAM_CHAT_ID } from '../config.js';
import { backtest } from './calc.js';
import { RANGE_DEFAULTS, errMsg, fetchDailyCandles, getRangeState } from './index.js';
import { reportText, toPlainText } from './message.js';

const CHAT_ID = process.env.RANGE_CHAT_ID || TELEGRAM_CHAT_ID;

const args = process.argv.slice(2);
const mode = args.includes('--check') ? 'check' : args.includes('--print') ? 'print' : args.includes('--now') ? 'now' : null;

// Kết thúc lệnh chạy 1 lần (ép thoát nếu còn kết nối treo)
function finish(code) {
  process.exitCode = code;
  setTimeout(() => process.exit(code), 1000).unref();
}

function printCheck(bt) {
  const pctS = (x) => `${(x * 100).toFixed(1)}%`;
  const d = (td) => `${String(td.day).padStart(2, '0')}/${String(td.month).padStart(2, '0')}/${td.year}`;
  const names = { model: 'Bot (dự kiến)', ADR5: 'ADR5', ADR10: 'ADR10', ADR20: 'ADR20', ATR14: 'ATR14 D1' };
  console.log(`\nKiểm tra dự báo ${RANGE_DEFAULTS.symbol} trên ${bt.days} phiên (${d(bt.from)} → ${d(bt.to)}), mỗi ngày chỉ dùng dữ liệu trước đó:`);
  console.log('Sai số điển hình giữa dự báo và biên độ thực tế (càng nhỏ càng tốt):');
  for (const [k, v] of Object.entries(bt.error)) console.log(`  ${names[k].padEnd(14)} ${pctS(v)}`);
  console.log(`Độ phủ: ${pctS(bt.inside50)} số ngày nằm trong P25–P75 (chuẩn 50%) · ${pctS(bt.below90)} số ngày ≤ P90 (chuẩn 90%)\n`);
}

async function main() {
  if (!mode) {
    console.log('Dùng: node src/range/run.js --print | --now | --check');
    console.log('Báo cáo sáng và cảnh báo đã chạy sẵn trong bot chính (npm start).');
    return finish(1);
  }

  if (mode === 'check') {
    printCheck(backtest(await fetchDailyCandles({ count: 1000 })));
    return finish(0);
  }

  const text = reportText(await getRangeState(), RANGE_DEFAULTS);
  if (mode === 'print') {
    console.log(toPlainText(text));
    return finish(0);
  }

  if (!CHAT_ID) {
    console.error('[range] Thiếu chat id: thêm RANGE_CHAT_ID (hoặc TELEGRAM_CHAT_ID) vào .env');
    return finish(1);
  }
  const { sendTelegram } = await import('../outputs/telegram.js'); // báo lỗi ngay nếu .env thiếu TELEGRAM_BOT_TOKEN
  const ok = Boolean(await sendTelegram(text, { chatId: CHAT_ID }));
  console.log(ok ? '[range] Đã gửi báo cáo lên Telegram.' : '[range] Gửi thất bại.');
  return finish(ok ? 0 : 1);
}

main().catch((err) => {
  console.error('[range]', errMsg(err));
  finish(1);
});
