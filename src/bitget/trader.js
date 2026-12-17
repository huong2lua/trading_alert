import { BRIDGE_SYMBOLS, BRIDGE_DEFAULT_SYMBOL, MAX_RISK_USD } from '../config.js';
import { getExpMin } from '../settings.js';
import { round, sleep } from '../utils.js';
import { tagged } from '../log.js';
import { notifyOwner } from '../outputs/telegram.js';
import { readJson, tryWriteJson } from '../storage.js';
import { get, post, hasBitgetKeys } from './client.js';
import { specFor, loadInstruments, findInstrument, specOf, baseOf, roundPrice, floorLot, lossPerLot } from './instruments.js';

// =====================
// Thực thi lệnh đã qua parseCommand (src/bridge/command.js) trên tài khoản CFD Bitget (API v3), thay EA MT5.
// Logic giữ như EA cũ:
// - BUY/SELL: LIMIT tại entry; giá đã đi qua entry theo hướng có lợi (BUY: ask ≤ entry, SELL: bid ≥ entry, tính cả stopLevel)
//   thì vào MARKET. Lot = R / lỗ mỗi lot tới SL, làm tròn xuống. R > MAX_RISK_USD hoặc lot < min => từ chối.
// - EXP: Bitget không có lệnh hết hạn => server tự hủy LIMIT đúng giờ (lưu data/bitget-exp.json, khởi động lại vẫn hủy).
// - SL/TP/BE: áp cho mọi position đang mở của cặp (LIMIT chưa khớp không đụng). BE không kéo SL lùi, giá đang lỗ thì bỏ qua.
// - CANCEL: hủy lệnh chờ của cặp. CLOSE [BUY|SELL]: đóng position của cặp (MARKET).
// Bitget không có endpoint riêng để dời SL/TP position: dùng modify-order với orderId = positionId (setPositionSlTp).
// execute() không throw: trả { ok, placed, lines } để bot trả lời chủ bot.
// =====================
const CFD = '/api/v3/cfd';
const EXP_FILE = 'data/bitget-exp.json';
const ALL = 'ALL';

const info = tagged('[BITGET]'); // chỉ in khi LOG=1

export const isBitgetReady = hasBitgetKeys;

const errText = (err) => err?.message ?? String(err);
const sideName = (s) => (String(s).toLowerCase() === 'buy' ? 'BUY' : 'SELL');
const isBuyPos = (p) => String(p.side).toLowerCase() === 'buy';
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

async function quote(symbol) {
  const [t] = (await get(`${CFD}/market/tickers`, { symbol })) ?? [];
  const ask = num(t?.ask1);
  const bid = num(t?.bid1);
  if (!(ask > 0 && bid > 0)) throw new Error(`không lấy được giá ${symbol}`);
  return { ask, bid };
}

const positionsOf = async (symbol) => (await get(`${CFD}/trade/current-positions`, symbol ? { symbol } : {})) ?? [];
const pendingOf = async (symbol) => (await get(`${CFD}/trade/unfilled-order`, { symbol })) ?? [];

// ===== Hẹn hủy LIMIT theo EXP =====
// { symbol, orderId, due, desc }
let expiries = [];
const expTimers = new Map(); // orderId -> timeout

const saveExp = () => tryWriteJson(EXP_FILE, expiries, 2);

function armExpiry(job, due = job.due) {
  clearTimeout(expTimers.get(job.orderId));
  expTimers.set(job.orderId, setTimeout(() => expireOrder(job.orderId), Math.max(0, due - Date.now())).unref());
}

function addExpiry(job) {
  expiries.push(job);
  saveExp();
  armExpiry(job);
}

function dropExpiries(pred) {
  const gone = expiries.filter(pred);
  if (!gone.length) return;
  for (const j of gone) {
    clearTimeout(expTimers.get(j.orderId));
    expTimers.delete(j.orderId);
  }
  expiries = expiries.filter((j) => !pred(j));
  saveExp();
}

async function expireOrder(orderId) {
  const job = expiries.find((j) => j.orderId === orderId);
  dropExpiries((j) => j.orderId === orderId);
  if (!job) return;
  try {
    const still = (await pendingOf(job.symbol)).some((o) => String(o.orderId) === orderId);
    if (!still) return info(`LIMIT ${job.desc} hết hạn nhưng đã khớp/hủy trước đó`);
    await post(`${CFD}/trade/cancel-order`, { orderId });
    info(`Hủy LIMIT hết hạn: ${job.desc}`);
    notifyOwner(`⌛ Hủy LIMIT hết hạn: ${job.desc}`, { silent: true });
  } catch (err) {
    console.error(`[BITGET] Không hủy được LIMIT hết hạn ${job.desc}:`, errText(err));
    notifyOwner(`⚠️ Không hủy được LIMIT hết hạn ${job.desc}: ${errText(err)}`);
  }
}

// orderId của lệnh vừa đặt (place-order chỉ trả trxId): tra lệnh chờ theo trxId, thử lại 1 lần
async function findOrderId(symbol, trxId) {
  for (let i = 0; i < 3; i++) {
    const o = (await pendingOf(symbol)).find((x) => String(x.trxId) === String(trxId));
    if (o?.orderId) return String(o.orderId);
    await sleep(700);
  }
  return null;
}

// ===== Lệnh vào =====
async function placeEntry(spec, cmd, entryRaw, risk, exp) {
  const isBuy = cmd.side === 'BUY';
  const entry = roundPrice(spec, entryRaw);
  const sl = roundPrice(spec, cmd.sl);
  const tp = cmd.tp ? roundPrice(spec, cmd.tp) : 0;
  const tag = `${cmd.side} ${entry}`;

  if (MAX_RISK_USD > 0 && risk > MAX_RISK_USD) return { ok: false, line: `❌ ${tag}: R ${risk}$ > MAX_RISK_USD ${MAX_RISK_USD}$` };

  const { ask, bid } = await quote(spec.symbol);
  const useMarket = isBuy ? entry > ask - spec.stopDist : entry < bid + spec.stopDist;
  const price = useMarket ? (isBuy ? ask : bid) : entry;
  if (isBuy ? sl >= price : sl <= price) return { ok: false, line: `❌ ${tag}: giá ${price} đã chạm/vượt SL ${sl}` };
  if (useMarket && tp && (isBuy ? tp <= price : tp >= price)) return { ok: false, line: `❌ ${tag}: giá ${price} đã chạm/vượt TP ${tp}` };

  const perLot = lossPerLot(spec, Math.abs(price - sl), price);
  const lot = floorLot(spec, risk / perLot);
  if (!(lot >= spec.minVol)) {
    return { ok: false, line: `❌ ${tag}: lot < min ${spec.minVol} (R ${risk}$, cần ≥ ${round(spec.minVol * perLot, 2)}$)` };
  }

  const body = { symbol: spec.symbol, orderType: useMarket ? 'market' : 'limit', side: isBuy ? 'buy' : 'sell', qty: String(lot), stopLoss: String(sl) };
  if (!useMarket) body.price = String(entry);
  if (tp) body.takeProfit = String(tp);
  const res = await post(`${CFD}/trade/place-order`, body);

  const type = useMarket ? `MARKET ~${price}` : `LIMIT ${entry}`;
  const desc = `${cmd.side} ${type} ${lot} lot ${spec.symbol} · SL ${sl}${tp ? ` · TP ${tp}` : ''}`;
  let extra = '';
  if (!useMarket && exp > 0) {
    const orderId = res?.trxId ? await findOrderId(spec.symbol, res.trxId) : null;
    if (orderId) {
      addExpiry({ symbol: spec.symbol, orderId, due: Date.now() + exp * 60_000, desc: `${cmd.side} ${entry} ${lot} lot ${spec.symbol}` });
      extra = ` · hết hạn ${exp}p`;
    } else extra = ' · ⚠️ không tìm được orderId, LIMIT sẽ KHÔNG tự hủy';
  }
  return { ok: true, line: `✅ ${desc}${extra}` };
}

async function placeOrder(cmd) {
  const spec = await specFor(cmd.sym);
  if (!spec) return { ok: false, placed: 0, lines: [`❌ Tài khoản Bitget không có cặp ${cmd.sym}`] };
  if (!spec.enabled) return { ok: false, placed: 0, lines: [`❌ ${spec.symbol} đang không cho giao dịch`] };
  const risk = round(cmd.risk / cmd.entries.length, 2);
  const exp = cmd.exp ?? getExpMin();
  const lines = [];
  let placed = 0;
  for (const entry of cmd.entries) {
    try {
      const r = await placeEntry(spec, cmd, entry, risk, exp);
      if (r.ok) placed++;
      lines.push(r.line);
    } catch (err) {
      lines.push(`❌ ${cmd.side} ${entry}: ${errText(err)}`);
    }
  }
  return { ok: placed === cmd.entries.length, placed, lines };
}

// ===== SL / TP / BE trên position đang mở =====

/** Dời SL/TP 1 position (giữ nguyên cái không đổi). Cách duy nhất qua API: modify-order với orderId = positionId */
async function setPositionSlTp(p, { sl, tp }) {
  const body = { orderId: String(p.positionId) };
  const newSl = sl ?? num(p.stopLoss);
  const newTp = tp ?? num(p.takeProfit);
  if (newSl > 0) body.stopLoss = String(newSl);
  if (newTp > 0) body.takeProfit = String(newTp);
  await post(`${CFD}/trade/modify-order`, body);
}

// Mức SL/TP hợp lệ cho position (như IsLevelValid của EA): BUY đóng ở bid, SELL đóng ở ask, cách ≥ stopLevel
function levelError(kind, p, level, q, spec) {
  const buy = isBuyPos(p);
  const ref = buy ? q.bid : q.ask;
  const below = level < ref - spec.stopDist;
  const above = level > ref + spec.stopDist;
  const ok = kind === 'SL' ? (buy ? below : above) : buy ? above : below;
  return ok ? null : `${kind} ${level} sai phía hoặc quá sát giá ${ref}`;
}

const posTag = (p) => `${sideName(p.side)} ${p.qty} lot ${p.symbol} @${p.openPrice}`;

async function eachPosition(positions, fn) {
  const lines = [];
  let done = 0;
  let failed = 0;
  for (const p of positions) {
    try {
      const r = await fn(p);
      if (r === null) continue; // bỏ qua, không báo
      if (r.ok) done++;
      else failed++;
      lines.push(r.line);
    } catch (err) {
      failed++;
      lines.push(`❌ ${posTag(p)}: ${errText(err)}`);
    }
  }
  return { done, failed, lines };
}

async function setLevel(cmd) {
  const spec = await specFor(cmd.sym);
  if (!spec) return { ok: false, lines: [`❌ Tài khoản Bitget không có cặp ${cmd.sym}`] };
  const positions = await positionsOf(spec.symbol);
  if (!positions.length) return { ok: false, lines: [`Không có position ${spec.symbol} nào đang mở`] };
  const level = roundPrice(spec, cmd.price);
  const q = await quote(spec.symbol);
  const r = await eachPosition(positions, async (p) => {
    const bad = levelError(cmd.kind, p, level, q, spec);
    if (bad) return { ok: false, line: `⚠️ ${posTag(p)}: ${bad}` };
    await setPositionSlTp(p, cmd.kind === 'SL' ? { sl: level } : { tp: level });
    return { ok: true, line: `✅ ${posTag(p)}: ${cmd.kind} ${level}` };
  });
  return { ok: r.failed === 0, ...r };
}

const beOffsetOf = (symbol) => BRIDGE_SYMBOLS[baseOf(symbol)]?.beOffset;

// BE: SL = giá vào ± offset. Giá chưa đủ lời (SL mới không hợp lệ) thì bỏ qua; SL hiện tại đã tốt hơn thì giữ.
async function breakEven(cmd) {
  const all = cmd.sym === ALL;
  const spec0 = all ? null : await specFor(cmd.sym);
  if (!all && !spec0) return { ok: false, lines: [`❌ Tài khoản Bitget không có cặp ${cmd.sym}`] };
  const positions = (await positionsOf(spec0?.symbol)).filter((p) => beOffsetOf(p.symbol) !== undefined);
  if (!positions.length) return { ok: true, done: 0, lines: [`Không có position ${all ? '' : `${spec0.symbol} `}nào đang mở`] };

  const instruments = await loadInstruments();
  const quotes = new Map();
  const r = await eachPosition(positions, async (p) => {
    const inst = findInstrument(instruments, baseOf(p.symbol)) ?? instruments.find((i) => i.symbol === p.symbol);
    if (!inst) return { ok: false, line: `⚠️ ${posTag(p)}: không có thông số cặp` };
    const spec = specOf(inst);
    if (!quotes.has(p.symbol)) quotes.set(p.symbol, await quote(p.symbol));
    const buy = isBuyPos(p);
    const be = roundPrice(spec, num(p.openPrice) + (buy ? 1 : -1) * beOffsetOf(p.symbol));
    const cur = num(p.stopLoss);
    if (cur > 0 && (buy ? cur >= be : cur <= be)) return { ok: true, line: `• ${posTag(p)}: SL ${cur} đã ở BE hoặc tốt hơn` };
    if (levelError('SL', p, be, quotes.get(p.symbol), spec)) return { ok: true, line: `• ${posTag(p)}: giá chưa đủ lời để BE, bỏ qua` };
    await setPositionSlTp(p, { sl: be });
    return { ok: true, line: `✅ ${posTag(p)}: SL ➜ ${be}` };
  });
  return { ok: r.failed === 0, ...r };
}

// ===== CANCEL / CLOSE =====
async function cancelOrders(cmd) {
  if (cmd.sym === ALL) {
    await post(`${CFD}/trade/cancel-all`, {});
    dropExpiries(() => true);
    return { ok: true, lines: ['✅ Đã hủy mọi lệnh chờ'] };
  }
  const spec = await specFor(cmd.sym);
  if (!spec) return { ok: false, lines: [`❌ Tài khoản Bitget không có cặp ${cmd.sym}`] };
  await post(`${CFD}/trade/cancel-all`, { symbol: spec.symbol });
  dropExpiries((j) => j.symbol === spec.symbol);
  return { ok: true, lines: [`✅ Đã hủy lệnh chờ ${spec.symbol}`] };
}

async function closePositions(cmd) {
  const all = cmd.sym === ALL;
  const spec = all ? null : await specFor(cmd.sym);
  if (!all && !spec) return { ok: false, lines: [`❌ Tài khoản Bitget không có cặp ${cmd.sym}`] };
  const positions = (await positionsOf(spec?.symbol)).filter((p) => !cmd.side || sideName(p.side) === cmd.side);
  const what = `${cmd.side ? `${cmd.side} ` : ''}${all ? '' : `${spec.symbol} `}`;
  if (!positions.length) return { ok: true, lines: [`Không có position ${what}nào đang mở`] };
  const r = await eachPosition(positions, async (p) => {
    await post(`${CFD}/trade/close-positions`, { positionId: String(p.positionId), qty: String(p.qty) });
    return { ok: true, line: `✅ Đóng ${posTag(p)} (PnL ${p.unrealizedPnl ?? '?'})` };
  });
  return { ok: r.failed === 0, ...r };
}

/** Thực thi 1 lệnh đã qua parseCommand. Không throw: { ok, placed (số lệnh vào đã đặt), lines } */
export async function execute(cmd) {
  if (!hasBitgetKeys()) return { ok: false, placed: 0, lines: ['❌ Chưa cấu hình key Bitget (BITGET_API_KEY…) nên KHÔNG gửi lệnh'] };
  try {
    const sym = cmd.sym ?? BRIDGE_DEFAULT_SYMBOL;
    const c = { ...cmd, sym };
    let r;
    if (c.kind === 'order') r = await placeOrder(c);
    else if (c.kind === 'SL' || c.kind === 'TP') r = await setLevel(c);
    else if (c.kind === 'BE') r = await breakEven(c);
    else if (c.kind === 'CANCEL') r = await cancelOrders(c);
    else if (c.kind === 'CLOSE') r = await closePositions(c);
    else r = { ok: false, lines: [`Không hỗ trợ lệnh ${c.kind}`] };
    return { placed: 0, ...r };
  } catch (err) {
    console.error('[BITGET] Lỗi thực thi lệnh:', errText(err));
    return { ok: false, placed: 0, lines: [`❌ ${errText(err)}`] };
  }
}

/** Trạng thái tài khoản cho /acc (chuỗi thường, chưa escape) */
export async function status() {
  if (!hasBitgetKeys()) return 'Chưa cấu hình key Bitget (BITGET_API_KEY, BITGET_API_SECRET, BITGET_PASSPHRASE).';
  const f = await get(`${CFD}/account/fund-detail`);
  const positions = await positionsOf();
  const instruments = await loadInstruments();
  const pend = [];
  for (const base of Object.keys(BRIDGE_SYMBOLS)) {
    const inst = findInstrument(instruments, base);
    if (inst) pend.push(...(await pendingOf(inst.symbol)));
  }
  const cur = f.currency ?? 'USD';
  return [
    `🏦 Bitget CFD · Balance ${f.balance} ${cur} · Equity ${f.equity} · Free margin ${f.marginFree} · PnL ${f.pnl}`,
    positions.length ? `📈 Position (${positions.length}):` : '📈 Không có position nào',
    ...positions.map((p) => `• ${posTag(p)} · SL ${num(p.stopLoss) || '-'} · TP ${num(p.takeProfit) || '-'} · PnL ${p.unrealizedPnl}`),
    pend.length ? `⏳ Lệnh chờ (${pend.length}):` : '⏳ Không có lệnh chờ',
    ...pend.map((o) => {
      const e = expiries.find((j) => j.orderId === String(o.orderId));
      return `• ${sideName(o.side)} ${String(o.orderType).toUpperCase()} ${o.price} · ${o.qty} lot ${o.symbol} · SL ${num(o.stopLoss) || '-'} · TP ${num(o.takeProfit) || '-'}${e ? ` · tự hủy sau ${Math.max(0, Math.round((e.due - Date.now()) / 60_000))}p` : ''}`;
    }),
  ].join('\n');
}

/** Khởi động: kiểm tra key, tải thông số cặp, đặt lại hẹn hủy LIMIT đã lưu. Không throw */
export async function startBitget() {
  if (!hasBitgetKeys()) {
    console.warn('[BITGET] Thiếu BITGET_API_KEY / BITGET_API_SECRET / BITGET_PASSPHRASE, lệnh trade sẽ không được gửi');
    return;
  }

  try {
    const saved = readJson(EXP_FILE, []);
    const list = Array.isArray(saved) ? saved : [];
    expiries = list.filter((j) => typeof j?.symbol === 'string' && typeof j.orderId === 'string' && Number.isFinite(j.due));
    if (expiries.length !== list.length) saveExp();
    for (const j of expiries) armExpiry(j);
    if (expiries.length) info(`Đang chờ hủy ${expiries.length} LIMIT hết hạn`);
  } catch (err) {
    console.error(`[BITGET] Bỏ hẹn hủy LIMIT trong ${EXP_FILE}:`, errText(err));
  }

  try {
    const instruments = await loadInstruments();
    const missing = Object.keys(BRIDGE_SYMBOLS).filter((b) => !findInstrument(instruments, b));
    if (missing.length) console.warn(`[BITGET] Tài khoản không có cặp: ${missing.join(', ')}`);
    const f = await get(`${CFD}/account/fund-detail`);
    console.log(`[BITGET] Tài khoản CFD sẵn sàng: balance ${f.balance} ${f.currency ?? 'USD'}, ${instruments.length} cặp`);
  } catch (err) {
    console.error('[BITGET] Chưa kết nối được tài khoản (sẽ thử lại khi có lệnh):', errText(err));
  }
}
