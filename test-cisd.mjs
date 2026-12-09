// Kiểm tra CISD: vài chuỗi nến giả lập, rồi chạy lại trên nến thật của ~2 ngày gần nhất
// đúng như session.js làm mỗi lần nến đóng. Không gửi gì lên Telegram.
// Phần tải nến cần mạng, không cần .env. Có TELEGRAM_BOT_TOKEN thì in thêm tin mẫu (HTML).
import { getCandles } from './src/tradingview/index.js';
import { SYMBOL, TIMEFRAME, HISTORY, CHANGE_MODE, TELEGRAM_BOT_TOKEN, credentials } from './src/config.js';
import { calcCisd } from './src/indicators/cisd.js';
import { analyzeClosedCandle } from './src/analyze.js';
import { isGoldMarketOpen } from './src/market.js';
import { hhmm, vnDateKey } from './src/calendar/format.js';

const REPLAY = 192; // số nến đã đóng chạy lại (~2 ngày M15)

// Kết thúc (ép thoát nếu còn kết nối treo), giống src/range/run.js
function finish(code) {
  process.exitCode = code;
  setTimeout(() => process.exit(code), 1000).unref();
}

// ===== 1) Chuỗi nến giả lập: [open, close], râu 0.5 mỗi đầu =====
const bars = (...oc) =>
  oc.map(([open, close], i) => ({
    time: 1_700_000_000 + i * 900,
    open,
    close,
    high: Math.max(open, close) + 0.5,
    low: Math.min(open, close) - 0.5,
  }));

const cases = [
  ['CISD tăng sau 2 nến giảm', bars([10, 12], [12, 11], [11, 9], [9, 12.5]), { cisd: 'BUY', cisdLevel: 12, cisdExtreme: 8.5 }],
  ['Nến kế tiếp không báo lặp', bars([10, 12], [12, 11], [11, 9], [9, 12.5], [12.5, 13]), { cisd: null }],
  ['CISD giảm sau 2 nến tăng', bars([20, 18], [18, 19], [19, 21], [21, 17.5]), { cisd: 'SELL', cisdLevel: 18, cisdExtreme: 21.5 }],
  ['Đóng chưa vượt => chưa có CISD', bars([10, 11], [11, 10], [10, 9], [9, 10.5]), { cisd: null }],
  ['Lần đầu đóng vượt sau 1 lần hụt', bars([10, 11], [11, 10], [10, 9], [9, 10.5], [10.5, 11.5]), { cisd: 'BUY', cisdLevel: 11, cisdExtreme: 8.5 }],
  // Phần tử thứ 4 (tùy chọn) = minLen, không ghi => MIN_SERIES_LEN trong config
  ['minLen 2: chuỗi 1 nến bị bỏ', bars([10, 12], [12, 11], [11, 12.5]), { cisd: null }, 2],
  ['minLen 1: chuỗi 1 nến vẫn tính', bars([10, 12], [12, 11], [11, 12.5]), { cisd: 'BUY', cisdLevel: 12, cisdExtreme: 10.5 }, 1],
  [
    'minLen 2: bỏ chuỗi 1 nến, dùng chuỗi 2 nến trước đó',
    bars([10, 12], [12, 11], [11, 10], [10, 10.8], [10.8, 10.5], [10.5, 12.3]),
    { cisd: 'BUY', cisdLevel: 12, cisdExtreme: 9.5 },
    2,
  ],
];

function runCases() {
  console.log('== Chuỗi nến giả lập ==');
  let failed = 0;
  for (const [name, cs, want, minLen] of cases) {
    const got = calcCisd(cs, minLen);
    const ok = Object.entries(want).every(([k, v]) => got[k] === v);
    if (!ok) failed++;
    console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ` → ${JSON.stringify(got)}`}`);
  }
  return failed;
}

// ===== 2) Chạy lại trên nến thật =====
const vnTime = (sec) => hhmm(new Date(sec * 1000));
const vnDate = (sec) => vnDateKey(new Date(sec * 1000));

async function replay() {
  const all = await getCandles({ symbol: SYMBOL, timeframe: TIMEFRAME, count: HISTORY + REPLAY, credentials, timeoutMs: 30_000 });
  const cs = isGoldMarketOpen() ? all.slice(0, -1) : all; // bỏ nến đang chạy
  console.log(`\n== ${SYMBOL} ${TIMEFRAME}m: CISD trong ${REPLAY} nến đã đóng gần nhất (giờ VN, giờ mở nến) ==`);

  const perDay = new Map();
  let last = null;
  for (let i = Math.max(1, cs.length - REPLAY); i < cs.length; i++) {
    const r = analyzeClosedCandle(cs.slice(0, i + 1)); // đúng như session.js: phần tử cuối là nến vừa đóng
    if (!r) continue;
    const day = vnDate(cs[i].time);
    const stat = perDay.get(day) ?? { bars: 0, cisd: 0 };
    stat.bars++;
    if (r.cisd) {
      stat.cisd++;
      last = r;
      const up = r.cisd === 'BUY';
      console.log(
        `${day} nến ${vnTime(cs[i].time)} ${up ? '🟢 TĂNG: đóng trên' : '🔴 GIẢM: đóng dưới'} ${r.cisdLevel}` +
          ` (mở nến ${vnTime(r.cisdFromTime)}) · close ${r.close} · ${up ? 'đáy' : 'đỉnh'} ${r.cisdExtreme}`,
      );
    }
    perDay.set(day, stat);
  }

  console.log('\nSố CISD theo ngày (ngày đầu/cuối có thể chưa đủ nến):');
  for (const [day, s] of perDay) console.log(`  ${day}: ${s.cisd} CISD / ${s.bars} nến`);
  return last;
}

async function main() {
  let failed = runCases();
  let last = null;
  try {
    last = await replay();
  } catch (err) {
    console.error('\nKhông tải được nến TradingView:', err?.message ?? err);
    failed++;
  }

  if (last && TELEGRAM_BOT_TOKEN) {
    const { formatMessage0 } = await import('./src/outputs/telegram.js');
    console.log('\n== Tin mẫu của nến CISD gần nhất (HTML, không gửi) ==');
    console.log(formatMessage0(last, { mode: CHANGE_MODE }));
  }
  finish(failed ? 1 : 0);
}

main();
