// Dò API CFD Bitget (bước 0): xác nhận các điểm docs chưa ghi trước khi viết trader.
//   node src/bitget/probe.js           chỉ đọc: instruments, tài khoản, giá, position, lệnh chờ
//   node src/bitget/probe.js --trade   đặt lệnh THẬT nhỏ nhất (minVolume) trên XAUUSD (0.01 lot, SL cách 3 giá => lỗ tối đa ~3 USD):
//     1) LIMIT BUY dưới giá 1% -> tìm orderId theo trxId -> modify-order đổi SL -> hủy
//     2) MARKET BUY có SL -> đọc position -> modify-order với orderId = positionId đổi SL/TP -> đóng
import { get, post, hasBitgetKeys } from './client.js';

const CFD = '/api/v3/cfd';
const BASE = process.argv.find((a) => /^[A-Z]{6}$/.test(a)) ?? 'XAUUSD';
const TRADE = process.argv.includes('--trade');
const show = (label, v) => console.log(`\n=== ${label} ===\n${JSON.stringify(v, null, 2)}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function step(label, fn) {
  try {
    const v = await fn();
    show(label, v);
    return v;
  } catch (err) {
    console.log(`\n=== ${label} ===\nLỖI ${err.code ?? ''}: ${err.message}`);
    return undefined;
  }
}

if (!hasBitgetKeys()) {
  console.error('Thiếu BITGET_API_KEY / BITGET_API_SECRET / BITGET_PASSPHRASE trong .env');
  process.exit(1);
}

const instruments = (await step('instruments (lọc theo tên)', async () => {
  const all = await get(`${CFD}/account/instruments`);
  console.log(`Tổng ${all.length} cặp: ${all.map((i) => i.symbol).join(', ')}`);
  return all.filter((i) => i.symbol.startsWith(BASE));
})) ?? [];
const inst = instruments[0];
if (!inst) {
  console.error(`Không tìm thấy ${BASE} trong instruments`);
  process.exit(1);
}
const symbol = inst.symbol;
console.log(`\nDùng symbol: ${symbol}`);

await step('fund-detail', () => get(`${CFD}/account/fund-detail`));
const tickers = await step('ticker', () => get(`${CFD}/market/tickers`, { symbol }));
await step('current-positions', () => get(`${CFD}/trade/current-positions`, { symbol }));
await step('unfilled-order', () => get(`${CFD}/trade/unfilled-order`, { symbol }));

if (!TRADE) {
  console.log('\nChỉ đọc. Thêm --trade để thử đặt/sửa/hủy/đóng lệnh thật nhỏ nhất.');
  process.exit(0);
}

const t = tickers?.[0];
const ask = Number(t?.ask1);
const bid = Number(t?.bid1);
if (!(ask > 0 && bid > 0)) {
  console.error('Không có giá ask/bid');
  process.exit(1);
}
const digits = Number(inst.digits ?? 2);
const fx = (p) => p.toFixed(digits);
const qty = String(inst.minVolume ?? '0.01');
const far = ask * 0.01; // LIMIT dưới giá 1%: không khớp
const slGap = 3; // SL/TP cách giá 3 (vàng 0.01 lot => 3 USD)

// 1) LIMIT xa giá -> orderId -> modify -> hủy
const placed = await step('place-order LIMIT', () =>
  post(`${CFD}/trade/place-order`, { symbol, orderType: 'limit', side: 'buy', price: fx(ask - far), qty, stopLoss: fx(ask - far - slGap) }),
);
await sleep(1500);
const pending = (await step('unfilled-order sau khi đặt', () => get(`${CFD}/trade/unfilled-order`, { symbol }))) ?? [];
const mine = pending.find((o) => o.trxId === placed?.trxId) ?? pending[0];
if (mine?.orderId) {
  await step('modify-order LIMIT (SL mới)', () =>
    post(`${CFD}/trade/modify-order`, { orderId: mine.orderId, price: fx(ask - far), stopLoss: fx(ask - far - 2 * slGap) }),
  );
  await sleep(1500);
  await step('unfilled-order sau modify', () => get(`${CFD}/trade/unfilled-order`, { symbol }));
  await step('cancel-order', () => post(`${CFD}/trade/cancel-order`, { orderId: mine.orderId }));
}

// 2) MARKET -> position -> modify SL/TP theo positionId -> đóng
await step('place-order MARKET', () =>
  post(`${CFD}/trade/place-order`, { symbol, orderType: 'market', side: 'buy', qty, stopLoss: fx(bid - slGap) }),
);
await sleep(2000);
const positions = (await step('current-positions sau MARKET', () => get(`${CFD}/trade/current-positions`, { symbol }))) ?? [];
const pos = positions.find((p) => p.side === 'buy' && p.qty === qty) ?? positions[0];
if (pos?.positionId) {
  await step('modify-order với orderId = positionId (SL + TP)', () =>
    post(`${CFD}/trade/modify-order`, { orderId: pos.positionId, stopLoss: fx(bid - 2 * slGap), takeProfit: fx(ask + 2 * slGap) }),
  );
  await sleep(1500);
  await step('current-positions sau modify', () => get(`${CFD}/trade/current-positions`, { symbol }));
  await step('close-positions', () => post(`${CFD}/trade/close-positions`, { positionId: pos.positionId, qty: pos.qty }));
  await sleep(1500);
  await step('current-positions sau đóng', () => get(`${CFD}/trade/current-positions`, { symbol }));
}
