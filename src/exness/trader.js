// Vào lệnh trên Exness: lệnh /ex từ Telegram (executeCommand) và tín hiệu tự động (handleSignal)
import 'dotenv/config'; // đọc .env trước khi lấy cfg, kể cả khi file này được import đầu tiên
import { ExnessClient } from './client.js';

const cfg = {
  enabled:    process.env.EXNESS_TRADING_ENABLED === 'true', // mặc định TẮT = DRY RUN, không gửi lệnh ghi
  instrument: process.env.EXNESS_INSTRUMENT || 'XAUUSD',
  volume:     process.env.EXNESS_VOLUME || '0.01',            // chỉ handleSignal dùng
  maxVolume:  Number(process.env.EXNESS_MAX_VOLUME || '0.05'), // trần lot mỗi lệnh
  mode:       process.env.EXNESS_ORDER_MODE || 'limit',      // handleSignal: 'limit' hoặc 'market'
  deviation:  Number(process.env.EXNESS_DEVIATION_POINTS || '300'), // trượt giá chấp nhận khi instant (XAUUSD 3 số lẻ: 300 point = 0.3$)
};
const SIDE = { BUY: 'buy', SELL: 'sell' }; // giá trị side/direction theo spec
const INFO_TTL_MS = 60 * 60_000;

let client = null;
const doneBars = new Set(); // chống vào 2 lệnh cho cùng 1 nến

export const isTradingEnabled = () => cfg.enabled;
export const tradingInstrument = () => cfg.instrument;
// Trần lot và độ trượt (point) dùng chung cho web giao dịch (src/webtrade)
export const tradingLimits = () => ({ maxVolume: cfg.maxVolume, deviation: cfg.deviation });

export function getClient() {
  if (!client) {
    client = new ExnessClient({
      gatewayUrl: process.env.EXNESS_GATEWAY_URL,
      apiKey:     process.env.EXNESS_API_KEY,
      privateKey: process.env.EXNESS_PRIVATE_KEY,
      accountId:  process.env.EXNESS_ACCOUNT_ID,
    });
  }
  return client;
}

// ===== Thông tin cần để tính lot / định dạng giá (cache 1 giờ) =====
let info = null;
async function getInfo() {
  if (info && Date.now() - info.at < INFO_TTL_MS) return info;
  const c = getClient();
  const [cond, acc] = await Promise.all([c.getConditions(cfg.instrument), c.getAccount()]);
  const need = (k) => {
    const v = Number(cond?.[k]);
    if (!(v > 0)) throw new Error(`Conditions ${cfg.instrument} thiếu ${k}`);
    return v;
  };
  const step = String(cond.volume_step);
  info = {
    at: Date.now(),
    digits: Number.isInteger(cond?.point_digits) ? cond.point_digits : 3,
    instant: cond?.exec_mode === 'instant', // instant => lệnh market/đóng lệnh phải kèm price
    contractSize: need('contract_size'),
    volMin: need('volume_min'),
    volMax: need('volume_max'),
    volStep: need('volume_step'),
    volDecimals: step.includes('.') ? step.split('.')[1].length : 0,
    currency: acc?.settings?.currency ?? null,
  };
  return info;
}

// Lot theo rủi ro: risk / (khoảng cách SL × contract_size), làm tròn XUỐNG theo volume_step tính từ volume_min
export function calcLot(risk, dist, inf) {
  const raw = risk / (dist * inf.contractSize);
  if (!(raw >= inf.volMin)) return { error: `R quá nhỏ: cần ${raw.toFixed(4)} lot < tối thiểu ${inf.volMin}` };
  const steps = Math.floor((raw - inf.volMin) / inf.volStep + 1e-9);
  const lot = Math.min(inf.volMin + steps * inf.volStep, inf.volMax);
  if (lot > cfg.maxVolume + 1e-9) return { error: `Lot ${lot.toFixed(inf.volDecimals)} vượt EXNESS_MAX_VOLUME ${cfg.maxVolume}` };
  return { lot: lot.toFixed(inf.volDecimals), raw };
}

// Giá hiện tại từ nến M1 đang chạy (API trả cả nến đang chạy). BUY so với ask, SELL so với bid. Lỗi/cũ => null
async function currentPrice(side, digits) {
  try {
    const now = Date.now();
    const data = await getClient().getCandles({
      instrument: cfg.instrument, timeframe: 'M1', from: now - 5 * 60_000, to: Math.ceil(now / 60_000) * 60_000 + 60_000,
      priceType: side === 'BUY' ? 'ask' : 'bid',
    });
    const last = data?.candles?.at(-1);
    if (!last || now - Date.parse(last.time) > 3 * 60_000) return null;
    return Number(last.close.toFixed(digits)); // bỏ sai số float kiểu 3663.4640000000004
  } catch (err) {
    console.error('[EXNESS] Không lấy được giá hiện tại:', err.message);
    return null;
  }
}

// Chạy 1 lệnh ghi; DRY RUN thì chỉ ghi lại request dự định
async function run(steps, desc, request, send) {
  const step = { desc, request };
  steps.push(step);
  if (!cfg.enabled) return void (step.status = 'dry');
  try {
    const ack = await send();
    if (!ack?.operation_id) return void (step.status = ack?.status ?? 'unknown');
    const op = await getClient().waitOperation(ack.operation_id);
    step.status = op.status;
    if (op.error_code || op.error_message) step.error = op.error_code ?? op.error_message;
  } catch (err) {
    step.status = 'error';
    step.error = err.message;
  }
}

async function openTrades() {
  const snap = await getClient().getSnapshot();
  const mine = (x) => x.instrument === cfg.instrument;
  return {
    snap,
    positions: (snap?.positions ?? []).filter((p) => mine(p) && p.state !== 'closed'),
    orders: snap?.orders ?? [],
  };
}

/**
 * cmd: object từ parseCommand (src/bridge/command.js), cùng cú pháp với bridge MT5.
 * Trả về { dryRun, steps: [{ desc, request, status, error }], note }
 */
export async function executeCommand(cmd) {
  const c = getClient();
  const steps = [];
  const out = { dryRun: !cfg.enabled, steps };

  if (cmd.kind === 'order') {
    const inf = await getInfo();
    if (inf.currency && inf.currency !== 'USD') throw new Error(`Tài khoản dùng ${inf.currency}, cách tính lot chỉ đúng với USD`);
    const isBuy = cmd.side === 'BUY';
    const price = await currentPrice(cmd.side, inf.digits);
    out.note = price == null ? 'Không lấy được giá hiện tại, đặt LIMIT' : `Giá hiện tại (${isBuy ? 'ask' : 'bid'}): ${price}`;
    const risk = cmd.risk / cmd.entries.length;

    for (const entry of cmd.entries) {
      // Giống EA: giá đã qua entry theo hướng có lợi => vào MARKET, tính lot theo giá hiện tại
      const market = price != null && (isBuy ? price <= entry : price >= entry);
      const ref = market ? price : entry;
      if (isBuy ? ref <= cmd.sl : ref >= cmd.sl) {
        steps.push({ desc: `${cmd.side} ${entry}: giá ${ref} đã qua SL ${cmd.sl}`, status: 'skip' });
        continue;
      }
      if (market && cmd.tp != null && (isBuy ? ref >= cmd.tp : ref <= cmd.tp)) {
        steps.push({ desc: `${cmd.side} ${entry}: giá ${ref} đã qua TP ${cmd.tp}`, status: 'skip' });
        continue;
      }
      const { lot, error } = calcLot(risk, Math.abs(ref - cmd.sl), inf);
      if (error) {
        steps.push({ desc: `${cmd.side} ${entry}: ${error}`, status: 'skip' });
        continue;
      }
      const args = { instrument: cfg.instrument, side: SIDE[cmd.side], volume: lot, sl: cmd.sl, tp: cmd.tp, digits: inf.digits };
      const tpTxt = cmd.tp != null ? ` TP ${cmd.tp}` : '';
      if (market) {
        if (inf.instant) Object.assign(args, { price, deviation: cfg.deviation });
        await run(steps, `${cmd.side} MARKET ${lot} lot (~${ref}) SL ${cmd.sl}${tpTxt} · ${risk}$`,
          ExnessClient.openPositionBody(args), () => c.openPosition(args));
      } else {
        const p = { ...args, type: 'limit', price: entry };
        await run(steps, `${cmd.side} LIMIT ${lot} lot @ ${entry} SL ${cmd.sl}${tpTxt} · ${risk}$`,
          ExnessClient.pendingBody(p), () => c.placePending(p));
      }
    }
    return out;
  }

  const { positions, orders } = await openTrades();

  if (cmd.kind === 'SL' || cmd.kind === 'TP' || cmd.kind === 'BE') {
    const { digits } = await getInfo();
    if (!positions.length) out.note = `Không có position ${cfg.instrument} nào đang mở`;
    for (const p of positions) {
      const target = cmd.kind === 'SL' ? { sl: cmd.price } : cmd.kind === 'TP' ? { tp: cmd.price } : { sl: Number(p.open_price) };
      const label = `#${p.position_id} ${p.direction.toUpperCase()} ${p.volume}: ${cmd.kind === 'TP' ? 'TP' : 'SL'} ${target.sl ?? target.tp}`;
      // SL/TP của position nằm ở lệnh sltp gắn position_id: có rồi thì sửa, chưa có thì tạo
      const sltp = orders.find((o) => o.order_type === 'sltp' && o.position_id === p.position_id && ['placed', 'pending_new'].includes(o.state));
      if (sltp) {
        const a = { ...target, digits };
        await run(steps, `${label} (sửa sltp #${sltp.order_id})`, ExnessClient.modifyBody(a), () => c.modifyOrder(sltp.order_id, a));
      } else {
        const a = { positionId: p.position_id, ...target, digits };
        await run(steps, `${label} (tạo sltp)`, ExnessClient.sltpBody(a), () => c.setPositionSltp(a));
      }
    }
    return out;
  }

  if (cmd.kind === 'CANCEL') {
    const pend = orders.filter((o) => o.instrument === cfg.instrument && ['limit', 'stop'].includes(o.order_type) && o.state === 'placed');
    if (!pend.length) out.note = `Không có lệnh chờ ${cfg.instrument} nào`;
    for (const o of pend) {
      await run(steps, `Huỷ ${o.direction?.toUpperCase()} ${o.order_type.toUpperCase()} #${o.order_id} ${o.volume} @ ${o.price}`,
        { method: 'DELETE', order_id: o.order_id }, () => c.cancelOrder(o.order_id));
    }
    return out;
  }

  if (cmd.kind === 'CLOSE') {
    const list = positions.filter((p) => !cmd.side || p.direction === SIDE[cmd.side]);
    if (!list.length) out.note = `Không có position ${cfg.instrument}${cmd.side ? ` ${cmd.side}` : ''} nào đang mở`;
    const inf = list.length ? await getInfo() : null;
    const px = {}; // giá đóng: BUY đóng ở bid, SELL đóng ở ask
    for (const p of list) {
      const desc = `Đóng #${p.position_id} ${p.direction.toUpperCase()} ${p.volume} (mở ${p.open_price})`;
      const opts = { digits: inf.digits };
      if (inf.instant) {
        const closeSide = p.direction === 'buy' ? 'SELL' : 'BUY';
        px[closeSide] ??= await currentPrice(closeSide, inf.digits);
        if (px[closeSide] == null) {
          steps.push({ desc: `${desc}: không lấy được giá hiện tại (instant cần price)`, status: 'skip' });
          continue;
        }
        Object.assign(opts, { price: px[closeSide], deviation: cfg.deviation });
      }
      await run(steps, desc, { method: 'DELETE', position_id: p.position_id, query: ExnessClient.closeQuery(opts) },
        () => c.closePosition(p.position_id, opts));
    }
    return out;
  }

  throw new Error(`Lệnh ${cmd.kind} chưa hỗ trợ trên Exness`);
}

// Trạng thái tài khoản cho /ex không tham số
export async function exnessStatus() {
  const { snap, positions, orders } = await openTrades();
  return {
    dryRun: !cfg.enabled,
    instrument: cfg.instrument,
    account: snap?.account_state ?? {},
    positions,
    pending: orders.filter((o) => o.instrument === cfg.instrument && o.order_type !== 'sltp'),
    sltp: orders.filter((o) => o.order_type === 'sltp'),
  };
}

/**
 * signal = { side: 'BUY' | 'SELL', entry: number, sl: number, tp: number, barTime: number }
 * Trả về object kết quả để bạn gửi tiếp lên Telegram.
 */
export async function handleSignal(signal) {
  const key = `${signal.barTime}-${signal.side}`;
  if (doneBars.has(key)) return { skipped: 'đã xử lý nến này' };
  doneBars.add(key);

  if (Number(cfg.volume) > cfg.maxVolume) {
    return { skipped: `volume ${cfg.volume} vượt EXNESS_MAX_VOLUME ${cfg.maxVolume}` };
  }

  const side = SIDE[signal.side];
  if (signal.sl == null) return { skipped: 'không có SL, không vào lệnh' };
  const { digits, instant } = await getInfo();
  const order = { instrument: cfg.instrument, side, volume: cfg.volume, sl: signal.sl, tp: signal.tp, digits };
  if (cfg.mode === 'limit') order.price = signal.entry;
  else if (instant) {
    order.price = await currentPrice(signal.side, digits); // instant: lệnh market phải kèm price
    if (order.price == null) return { skipped: 'không lấy được giá hiện tại (instant cần price)' };
    order.deviation = cfg.deviation;
  }

  if (!cfg.enabled) return { dryRun: true, order };

  const c = getClient();
  const res = cfg.mode === 'limit' ? await c.placePending({ type: 'limit', ...order }) : await c.openPosition(order);
  const opId = res?.operation_id;
  if (!opId) return { order, response: res };

  const op = await c.waitOperation(opId);
  return { order, status: op.status, operation: op };
}
