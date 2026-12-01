// Lấy nến M15 vừa đóng trực tiếp từ Exness: node --env-file=.env m15-candles.js
import { getClient } from './src/exness/trader.js';

const TF_MS = 15 * 60 * 1000;
const instrument = process.env.EXNESS_INSTRUMENT || 'XAUUSD';
const DELAY_MS = 3000;   // đợi vài giây sau mốc đóng nến cho server chốt dữ liệu
const WARMUP = 300;      // số nến lịch sử để MACD/ATR ổn định

const candles = [];      // nến đã đóng, cũ → mới
const fmt = (c) => `${new Date(c.time).toISOString()} O ${c.open} H ${c.high} L ${c.low} C ${c.close} V ${c.volume}`;

async function onClose(c) {
  console.log('Nến đóng:', fmt(c));
  // TODO: gọi hàm tính ATR/MACD 4C hiện có với mảng `candles`
}

async function fetchBar(barOpen, tries = 5) {
  for (let i = 0; i < tries; i++) {
    const [c] = await getClient().getClosedCandles({ instrument, from: barOpen, to: barOpen + TF_MS });
    if (c && c.time === barOpen) return c;
    await new Promise((r) => setTimeout(r, 2000)); // chưa có thì đợi thêm
  }
  return null; // không có nến (vd. thị trường đóng cửa cuối tuần)
}

function scheduleNext() {
  const now = Date.now();
  const nextClose = Math.ceil((now + 1) / TF_MS) * TF_MS;
  setTimeout(async () => {
    try {
      const c = await fetchBar(nextClose - TF_MS);
      if (c) { candles.push(c); if (candles.length > WARMUP * 2) candles.shift(); await onClose(c); }
      else console.log(new Date(nextClose).toISOString(), 'không có nến (thị trường nghỉ?)');
    } catch (e) {
      console.error('Lỗi lấy nến:', e.message);
    }
    scheduleNext();
  }, nextClose - now + DELAY_MS);
}

(async () => {
  const cur = Math.floor(Date.now() / TF_MS) * TF_MS;
  // lấy dư theo ngày để bù cuối tuần, rồi giữ WARMUP nến cuối
  const hist = await getClient().getClosedCandles({ instrument, from: cur - 7 * 24 * 3600e3, to: cur });
  candles.push(...hist.slice(-WARMUP));
  console.log(`Đã nạp ${candles.length} nến lịch sử. Nến gần nhất:`, fmt(candles.at(-1)));
  scheduleNext();
})().catch((e) => { console.error('Lỗi:', e.message); process.exit(1); });
