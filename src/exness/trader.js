import { BRIDGE_SYMBOLS, BRIDGE_DEFAULT_SYMBOL, MAX_RISK_USD } from '../config.js';
import { getExpMin } from '../settings.js';
import { round, sleep } from '../utils.js';
import { tagged } from '../log.js';
import { notifyOwner } from '../outputs/telegram.js';
import { esc } from '../calendar/format.js';
import { readJson, tryWriteJson } from '../storage.js';
import { getClient, hasExnessConfig, errText, NetError } from './client.js';
import { wantTicks, quote, peekQuote, instantParams, tickStatus } from './ticks.js';
import {
  loadInstruments,
  resolveInstrument,
  findInstrument,
  specFor,
  baseOf,
  roundPrice,
  priceStr,
  floorLot,
  lossPerLot,
  pnlOf,
  entryPlan,
  levelError,
  beTarget,
  sltpOf,
  findPlacedLimit,
  sideOf,
  typeOf,
  isActive,
} from './instruments.js';

// =====================
// Thực thi lệnh đã qua parseCommand (src/bridge/command.js) trên 1 tài khoản Exness qua Trader API, thay EA MT5.
// Logic giữ như EA cũ:
// - BUY/SELL: LIMIT tại entry; giá đã đi qua entry theo hướng có lợi (BUY: ask ≤ entry, SELL: bid ≥ entry) thì vào MARKET.
//   Lot = R / lỗ mỗi lot tới SL, làm tròn xuống. R > MAX_RISK_USD, lot < volume_min, tài khoản không phải USD => từ chối.
// - EXP: API không có hạn cho lệnh chờ => server tự hủy LIMIT đúng giờ (lưu data/exness-exp.json, khởi động lại vẫn hủy).
// - SL/TP/BE: áp cho mọi position đang mở của cặp (LIMIT chưa khớp không đụng). SL/TP của position nằm ở lệnh sltp gắn
//   position_id: có thì PATCH, chưa có thì tạo. BE không kéo SL lùi, giá chưa đủ lời thì bỏ qua.
// - CANCEL: hủy các LIMIT đang chờ của cặp. CLOSE [BUY|SELL]: đóng position của cặp.
// Lệnh ghi chạy bất đồng bộ: gửi xong chờ kết quả (GET /operations/{id}, tối đa 15 s); không bao giờ tự gửi lại lệnh ghi.
// Mọi lệnh (gõ tay, /cisd, tự BE, hủy LIMIT hết hạn) chạy lần lượt qua 1 hàng đợi.
// execute() không throw: trả { ok, placed, lines } để bot trả lời chủ bot.
// =====================
const EXP_FILE = 'data/exness-exp.json';
const ALL = 'ALL';
const MIN_MS = 60_000;
const ACCOUNT_TTL_MS = 3_600_000;
const EXPIRE_RETRY_MS = 60_000; // hủy LIMIT hết hạn lỗi mạng => thử lại sau
const EXPIRE_MAX_TRIES = 5;
const ICON = { ok: '✅', fail: '❌', unknown: '⏳' };
const NEED_VARS = 'EXN_API_KEY, EXN_PRIVATE_KEY, EXN_ACCOUNT_ID, EXN_DISCOVERY_BASE_URL (hoặc EXN_API_BASE_URL)';

const info = tagged('[EXNESS]'); // chỉ in khi LOG=1

/** Đã cấu hình đủ EXN_* chưa (chưa biết key đúng hay sai) */
export const isExnessReady = hasExnessConfig;

const SIDE = (s) => (String(s).toLowerCase() === 'buy' ? 'BUY' : 'SELL');
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const posTag = (p) => `${SIDE(sideOf(p))} ${num(p.volume)} lot ${p.instrument} @${num(p.open_price)}`;
const orderTag = (o) => `${SIDE(sideOf(o))} ${typeOf(o).toUpperCase()} ${num(o.price)} · ${num(o.volume)} lot ${o.instrument}`;
const openPositions = (snap) => (snap?.positions ?? []).filter((p) => isActive(p) && num(p.volume) > 0);
const money = (v) => `${v >= 0 ? '+' : ''}${round(v, 2)}$`;
const amount = (v) => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? '?' : Number(v).toFixed(2));

// ===== Hàng đợi: mọi lệnh chạy lần lượt (lệnh sau, vd SL ngay sau BUY, thấy kết quả lệnh trước) =====
let chain = Promise.resolve();
function enqueue(fn) {
  const run = chain.then(fn);
  chain = run.catch(() => {});
  return run;
}

// ===== Tài khoản (cache 1 giờ) =====
let account = null;
let accountAt = 0;
async function getAccount(force = false) {
  if (!account || force || Date.now() - accountAt > ACCOUNT_TTL_MS) {
    account = await getClient().account();
    accountAt = Date.now();
  }
  return account;
}
const settingsOf = (a) => a?.settings ?? {};

// ===== Gửi lệnh ghi và chờ kết quả =====

/** Gửi 1 lệnh ghi: { ack } hoặc { err, unknown } (unknown = lỗi mạng/ACK lạ: không biết lệnh đã tới server chưa) */
async function submit(fn) {
  try {
    const ack = await fn();
    if (!ack?.operation_id) {
      return { err: new Error(`Exness không trả operation_id (${String(JSON.stringify(ack)).slice(0, 120)})`), unknown: true };
    }
    return { ack };
  } catch (err) {
    return { err, unknown: err instanceof NetError };
  }
}

/** Kết quả cuối của lệnh đã gửi: { status: 'ok' | 'fail' | 'unknown', why } */
async function settle(sent) {
  if (sent.err) {
    return sent.unknown
      ? { status: 'unknown', why: `không rõ kết quả (${errText(sent.err)}), xem /acc` }
      : { status: 'fail', why: errText(sent.err) };
  }
  let op = null;
  try {
    op = await getClient().waitOperation(sent.ack.operation_id);
  } catch (err) {
    console.error('[EXNESS] Lỗi hỏi kết quả lệnh:', errText(err));
  }
  if (!op) return { status: 'unknown', why: 'chưa có kết quả sau 15 s, xem /acc' };
  if (op.status === 'confirmed') return { status: 'ok' };
  return { status: 'fail', why: [op.error_message || op.status, op.description].filter(Boolean).join(' – ') };
}

/**
 * Dòng việc của 1 lệnh: { line, fail? } = dòng báo sẵn (bỏ qua, đã xong, lỗi trước khi gửi); { what, send } = 1 lệnh ghi.
 * Gửi lần lượt (Limiter giữ tần suất) rồi chờ kết quả song song, gắn r.res = { status, why } vào từng dòng có gửi.
 */
async function sendAll(rows) {
  for (const r of rows) if (r.send) r.sent = await submit(r.send);
  await Promise.all(rows.filter((r) => r.sent).map(async (r) => (r.res = await settle(r.sent))));
}

const resultLine = (what, res, extra = '') => `${ICON[res.status]} ${what}${extra}${res.why ? `: ${res.why}` : ''}`;

/** Gửi các dòng việc và gom câu trả lời: { ok (không dòng nào hỏng / chưa rõ), lines } */
async function runRows(rows) {
  await sendAll(rows);
  return {
    ok: rows.every((r) => (r.line ? !r.fail : r.res.status === 'ok')),
    lines: rows.map((r) => r.line ?? resultLine(r.what, r.res)),
  };
}

// ===== Hẹn hủy LIMIT theo EXP: { orderId, instrument, due, desc, tries } =====
let expiries = [];
const expTimers = new Map(); // orderId -> timeout

const saveExp = () => tryWriteJson(EXP_FILE, expiries, 2);

function armExpiry(job) {
  clearTimeout(expTimers.get(job.orderId));
  const t = setTimeout(() => enqueue(() => expireOrder(job.orderId)), Math.max(0, job.due - Date.now()));
  expTimers.set(job.orderId, t.unref());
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

// Tới giờ: LIMIT còn chờ thì hủy và báo chủ bot (không chuông); đã khớp/hủy thì thôi. Lỗi mạng => thử lại vài lần
async function expireOrder(orderId) {
  const job = expiries.find((j) => j.orderId === orderId);
  if (!job) return; // đã hủy bằng CANCEL
  dropExpiries((j) => j.orderId === orderId);
  const retry = (why) => {
    const tries = (job.tries ?? 0) + 1;
    if (tries >= EXPIRE_MAX_TRIES) {
      console.error(`[EXNESS] Không hủy được LIMIT hết hạn ${job.desc}: ${why}`);
      notifyOwner(`⚠️ Không hủy được LIMIT hết hạn ${esc(job.desc)}: ${esc(why)}\nHủy tay: <code>CANCEL</code>`);
      return;
    }
    info(`Hủy LIMIT hết hạn ${job.desc} lỗi (${why}), thử lại sau ${EXPIRE_RETRY_MS / 1000} s`);
    addExpiry({ ...job, due: Date.now() + EXPIRE_RETRY_MS, tries });
  };
  try {
    const snap = await getClient().snapshot();
    const live = (snap?.orders ?? []).some((o) => String(o.order_id) === orderId && isActive(o));
    if (!live) return void info(`LIMIT ${job.desc} tới hạn nhưng đã khớp hoặc đã hủy trước đó`);
    const res = await settle(await submit(() => getClient().cancelOrder(orderId)));
    if (res.status === 'unknown') return retry(res.why);
    if (res.status === 'fail') {
      console.error(`[EXNESS] Không hủy được LIMIT hết hạn ${job.desc}: ${res.why}`);
      notifyOwner(`⚠️ Không hủy được LIMIT hết hạn ${esc(job.desc)}: ${esc(res.why)}`);
      return;
    }
    info(`Hủy LIMIT hết hạn: ${job.desc}`);
    notifyOwner(`⌛ Hủy LIMIT hết hạn: ${esc(job.desc)}`, { silent: true });
  } catch (err) {
    retry(errText(err));
  }
}

function loadExpiries() {
  try {
    const saved = readJson(EXP_FILE, []);
    const list = Array.isArray(saved) ? saved : [];
    expiries = list.filter((j) => typeof j?.orderId === 'string' && typeof j.desc === 'string' && Number.isFinite(j.due));
    if (expiries.length !== list.length) {
      console.error(`[EXNESS] Bỏ ${list.length - expiries.length} hẹn hủy LIMIT không hợp lệ trong ${EXP_FILE}`);
      saveExp();
    }
    for (const j of expiries) armExpiry(j); // quá giờ lúc bot tắt => chạy ngay (qua hàng đợi)
    if (expiries.length) info(`Đang chờ hủy ${expiries.length} LIMIT hết hạn`);
  } catch (err) {
    console.error(`[EXNESS] Bỏ hẹn hủy LIMIT trong ${EXP_FILE}:`, errText(err));
  }
}

// ===== Lệnh vào =====

// order_id của các LIMIT vừa gửi (ACK không có): đọc snapshot, khớp theo cặp/chiều/giá/khối lượng; thiếu thì đọc lại 1 lần
async function findOrderIds(legs, spec, sentAt) {
  const taken = new Set(expiries.map((j) => j.orderId));
  for (let attempt = 0; attempt < 2; attempt++) {
    const todo = legs.filter((l) => !l.orderId);
    if (!todo.length) return;
    if (attempt) await sleep(1000);
    let orders;
    try {
      orders = (await getClient().snapshot())?.orders ?? [];
    } catch (err) {
      info('Không đọc được snapshot để lấy order_id:', errText(err));
      continue;
    }
    for (const l of todo) {
      const o = findPlacedLimit(orders, l.want, spec, sentAt, taken);
      if (o) taken.add((l.orderId = String(o.order_id)));
    }
  }
}

async function placeOrder(cmd) {
  const reject = (why) => ({ ok: false, placed: 0, lines: [`❌ ${why}`] });
  const risk = round(cmd.risk / cmd.entries.length, 2);
  if (MAX_RISK_USD > 0 && risk > MAX_RISK_USD) return reject(`R ${risk}$ mỗi entry > MAX_RISK_USD ${MAX_RISK_USD}$, KHÔNG vào lệnh`);

  const acc = settingsOf(await getAccount());
  const cur = String(acc.currency ?? '').toUpperCase();
  if (cur !== 'USD') return reject(`Tài khoản Exness dùng ${cur || '?'}: bot chỉ tính lot theo R cho tài khoản USD`);
  if (acc.trade_mode === 'trading_disabled') return reject('Tài khoản Exness đang tắt giao dịch (trading_disabled)');
  if (acc.account_status === 'close_only') return reject('Tài khoản Exness đang ở chế độ chỉ đóng lệnh (close_only)');

  const inst = await resolveInstrument(cmd.sym);
  if (!inst) return reject(`Không thấy cặp ${cmd.sym} trên tài khoản Exness (hoặc cặp đang không giao dịch được)`);
  const spec = await specFor(inst, acc.execution_mode);
  if (!spec.tradable) return reject(`${inst} đang không cho giao dịch`);
  const q = await quote(inst);

  const isBuy = cmd.side === 'BUY';
  const side = isBuy ? 'buy' : 'sell';
  const exp = cmd.exp ?? getExpMin();
  const sl = roundPrice(spec, cmd.sl);
  const tp = cmd.tp ? roundPrice(spec, cmd.tp) : null;
  const client = getClient();
  const legs = cmd.entries.map((raw) => {
    const entry = roundPrice(spec, raw);
    const tag = `${cmd.side} ${entry}`;
    const { market, price: p } = entryPlan(cmd.side, entry, q);
    const price = roundPrice(spec, p);
    if (isBuy ? sl >= price : sl <= price) return { line: `❌ ${tag}: giá ${price} đã chạm/vượt SL ${sl}`, fail: true };
    if (market && tp !== null && (isBuy ? tp <= price : tp >= price)) return { line: `❌ ${tag}: giá ${price} đã chạm/vượt TP ${tp}`, fail: true };
    const perLot = lossPerLot(spec, price, sl);
    if (!(perLot > 0)) return { line: `❌ ${tag}: không tính được lot cho ${inst} (thiếu contract_size hoặc cặp không định giá bằng USD)`, fail: true };
    const lot = floorLot(spec, risk / perLot);
    if (!(lot > 0)) return { line: `❌ ${tag}: lot < min ${spec.volMin} (R ${risk}$, cần ≥ ${round(spec.volMin * perLot, 2)}$)`, fail: true };

    const body = { instrument: inst, side, volume: String(lot), stop_loss_price: priceStr(spec, sl) };
    if (tp !== null) body.take_profit_price = priceStr(spec, tp);
    const what = `${cmd.side} ${market ? `MARKET ~${price}` : `LIMIT ${entry}`} · ${lot} lot ${inst} · SL ${sl}${tp !== null ? ` · TP ${tp}` : ''}`;
    if (market) {
      const b = { ...body, ...instantParams(spec, side, q) };
      return { what, market, body: b, send: () => client.openPosition(b) };
    }
    const b = { type: 'limit', ...body, price: priceStr(spec, entry) };
    return {
      what,
      market,
      body: b,
      desc: `${cmd.side} LIMIT ${entry} · ${lot} lot ${inst}`,
      want: { instrument: inst, side, price: entry, volume: lot },
      send: () => client.placeOrder(b),
    };
  });

  const sentAt = Date.now();
  await sendAll(legs);
  for (const l of legs) if (l.sent) info(`${l.what} -> ${l.res.status}${l.res.why ? ` (${l.res.why})` : ''}`, JSON.stringify(l.body));

  // order_id của LIMIT (ACK không có) để hẹn hủy theo EXP; LIMIT chưa rõ kết quả mà thấy trong snapshot = đã đặt
  const lookup = legs.filter((l) => l.sent && !l.market && (l.res.status === 'unknown' || (l.res.status === 'ok' && exp > 0)));
  if (lookup.length) await findOrderIds(lookup, spec, sentAt);
  const lines = [];
  let placed = 0;
  let ok = 0;
  for (const l of legs) {
    if (l.line) {
      lines.push(l.line);
      continue;
    }
    const res = l.orderId && l.res.status === 'unknown' ? { status: 'ok' } : l.res;
    if (res.status !== 'fail') placed++; // chưa rõ kết quả vẫn tính: tự BE không làm gì khi không có position
    if (res.status === 'ok') ok++;
    let extra = '';
    if (!l.market && res.status !== 'fail') {
      if (exp <= 0) extra = ' · GTC';
      else if (l.orderId) {
        addExpiry({ orderId: l.orderId, instrument: inst, due: sentAt + exp * MIN_MS, desc: l.desc });
        extra = ` · tự hủy sau ${exp}p`;
      } else extra = res.status === 'ok' ? ' · ⚠️ không tìm được order_id, LIMIT sẽ KHÔNG tự hủy' : ' · chưa hẹn tự hủy';
    }
    lines.push(resultLine(l.what, res, extra));
  }
  if (q.src !== 'ws') lines.push('ℹ️ Giá lấy từ nến M1 (stream giá chưa có tick mới)');
  return { ok: ok === cmd.entries.length, placed, lines };
}

// ===== SL / TP / BE trên position đang mở =====

// Dời SL/TP của position: đã có lệnh sltp thì PATCH (trường không gửi giữ nguyên), chưa có thì tạo lệnh sltp mới
function sltpSender(p, order, fields) {
  const client = getClient();
  return () =>
    order
      ? client.modifyOrder(String(order.order_id), fields)
      : client.placeOrder({ type: 'sltp', position_id: String(p.position_id), ...fields });
}

// Giá của từng instrument trong 1 lệnh (hỏi 1 lần). Không có giá => null: bỏ qua bước tự kiểm tra, server vẫn kiểm tra mức
function quoteCache() {
  const m = new Map();
  return (inst) => {
    if (!m.has(inst)) m.set(inst, quote(inst).catch(() => null));
    return m.get(inst);
  };
}

async function setLevel(cmd) {
  const snap = await getClient().snapshot();
  const positions = openPositions(snap).filter((p) => baseOf(p.instrument) === cmd.sym);
  if (!positions.length) return { ok: false, lines: [`Không có position ${cmd.sym} nào đang mở`] };
  const orders = snap.orders ?? [];
  const field = cmd.kind === 'SL' ? 'stop_loss_price' : 'take_profit_price';
  const priceOf = quoteCache();
  const rows = [];
  for (const p of positions) {
    try {
      const spec = await specFor(p.instrument);
      const level = roundPrice(spec, cmd.price);
      const cur = sltpOf(p, orders);
      const existing = cmd.kind === 'SL' ? cur.sl : cur.tp;
      if (existing !== null && Math.abs(existing - level) < spec.point / 2) {
        rows.push({ line: `• ${posTag(p)}: ${cmd.kind} đã là ${level}` });
        continue;
      }
      const q = await priceOf(p.instrument);
      const bad = q && levelError(cmd.kind, sideOf(p) === 'buy', level, q);
      if (bad) {
        rows.push({ line: `⚠️ ${posTag(p)}: ${bad}, bỏ qua`, fail: true });
        continue;
      }
      rows.push({ what: `${posTag(p)}: ${cmd.kind} ➜ ${level}`, send: sltpSender(p, cur.order, { [field]: priceStr(spec, level) }) });
    } catch (err) {
      rows.push({ line: `❌ ${posTag(p)}: ${errText(err)}`, fail: true });
    }
  }
  return runRows(rows);
}

// BE: SL = giá mở ± beOffset của cặp. SL hiện tại đã bằng/tốt hơn thì giữ; giá chưa đủ lời (SL mới sai phía giá) thì bỏ qua
async function breakEven(cmd) {
  const all = cmd.sym === ALL;
  const snap = await getClient().snapshot();
  const open = openPositions(snap).filter((p) => all || baseOf(p.instrument) === cmd.sym);
  const positions = open.filter((p) => baseOf(p.instrument)); // ALL: cặp ngoài BRIDGE_SYMBOLS không có beOffset
  const skipped = open.length - positions.length;
  const skipLine = skipped ? `• Bỏ qua ${skipped} position cặp không có trong BRIDGE_SYMBOLS (không có beOffset)` : null;
  if (!positions.length) {
    const none = skipped ? `Không có position nào dời BE được: ${skipped} position thuộc cặp không có trong BRIDGE_SYMBOLS (không có beOffset)` : `Không có position ${all ? '' : `${cmd.sym} `}nào đang mở`;
    return { ok: true, lines: [none] };
  }
  const orders = snap.orders ?? [];
  const priceOf = quoteCache();
  const rows = [];
  for (const p of positions) {
    try {
      const spec = await specFor(p.instrument);
      const buy = sideOf(p) === 'buy';
      const cur = sltpOf(p, orders);
      const { level, keep } = beTarget(spec, buy, num(p.open_price), BRIDGE_SYMBOLS[baseOf(p.instrument)].beOffset, cur.sl ?? 0);
      if (keep) {
        rows.push({ line: `• ${posTag(p)}: SL ${cur.sl} đã ở BE hoặc tốt hơn` });
        continue;
      }
      const q = await priceOf(p.instrument);
      if (q && levelError('SL', buy, level, q)) {
        rows.push({ line: `• ${posTag(p)}: giá chưa đủ lời để BE (${buy ? `bid ${q.bid}` : `ask ${q.ask}`}), bỏ qua` });
        continue;
      }
      rows.push({ what: `${posTag(p)}: SL ➜ ${level} (BE)`, send: sltpSender(p, cur.order, { stop_loss_price: priceStr(spec, level) }) });
    } catch (err) {
      rows.push({ line: `❌ ${posTag(p)}: ${errText(err)}`, fail: true });
    }
  }
  if (skipLine) rows.push({ line: skipLine });
  return runRows(rows);
}

// ===== CANCEL / CLOSE =====

// Chỉ hủy LIMIT (như EA cũ); lệnh stop và lệnh sltp giữ nguyên
async function cancelOrders(cmd) {
  const all = cmd.sym === ALL;
  const snap = await getClient().snapshot();
  const orders = (snap.orders ?? []).filter((o) => typeOf(o) === 'limit' && isActive(o) && (all || baseOf(o.instrument) === cmd.sym));
  if (!orders.length) return { ok: true, lines: [`Không có lệnh LIMIT ${all ? '' : `${cmd.sym} `}nào đang chờ`] };
  const client = getClient();
  const rows = orders.map((o) => ({ id: String(o.order_id), what: `Hủy ${orderTag(o)}`, send: () => client.cancelOrder(String(o.order_id)) }));
  const r = await runRows(rows);
  const cancelled = new Set(rows.filter((x) => x.res?.status === 'ok').map((x) => x.id));
  dropExpiries((j) => cancelled.has(j.orderId));
  return r;
}

async function closePositions(cmd) {
  const all = cmd.sym === ALL;
  const snap = await getClient().snapshot();
  const positions = openPositions(snap).filter(
    (p) => (all || baseOf(p.instrument) === cmd.sym) && (!cmd.side || SIDE(sideOf(p)) === cmd.side),
  );
  const what = `${cmd.side ? `${cmd.side} ` : ''}${all ? '' : `${cmd.sym} `}`;
  if (!positions.length) return { ok: true, lines: [`Không có position ${what}nào đang mở`] };
  const acc = settingsOf(await getAccount());
  const client = getClient();
  const rows = [];
  for (const p of positions) {
    try {
      const spec = await specFor(p.instrument, acc.execution_mode);
      const buy = sideOf(p) === 'buy';
      // instant: đóng BUY là bán ở bid, đóng SELL là mua ở ask (như web terminal); cần giá mới
      const q = spec.instant ? await quote(p.instrument) : peekQuote(p.instrument);
      const extra = spec.instant ? instantParams(spec, buy ? 'sell' : 'buy', q) : {};
      const pnl = q ? pnlOf(spec, buy, num(p.open_price), num(p.volume), q) : NaN;
      const id = String(p.position_id);
      rows.push({ what: `Đóng ${posTag(p)}${Number.isFinite(pnl) ? ` (~${money(pnl)})` : ''}`, send: () => client.closePosition(id, extra) });
    } catch (err) {
      rows.push({ line: `❌ Đóng ${posTag(p)}: ${errText(err)}`, fail: true });
    }
  }
  return runRows(rows);
}

async function run(cmd) {
  if (!hasExnessConfig()) {
    return { ok: false, placed: 0, lines: [`❌ Chưa cấu hình ${NEED_VARS} nên KHÔNG gửi lệnh`] };
  }
  try {
    const c = { ...cmd, sym: cmd.sym ?? BRIDGE_DEFAULT_SYMBOL };
    let r;
    if (c.kind === 'order') r = await placeOrder(c);
    else if (c.kind === 'SL' || c.kind === 'TP') r = await setLevel(c);
    else if (c.kind === 'BE') r = await breakEven(c);
    else if (c.kind === 'CANCEL') r = await cancelOrders(c);
    else if (c.kind === 'CLOSE') r = await closePositions(c);
    else r = { ok: false, lines: [`Không hỗ trợ lệnh ${c.kind}`] };
    return { ok: r.ok, placed: r.placed ?? 0, lines: r.lines };
  } catch (err) {
    console.error('[EXNESS] Lỗi thực thi lệnh:', errText(err));
    return { ok: false, placed: 0, lines: [`❌ ${errText(err)}`] };
  }
}

/** Thực thi 1 lệnh đã qua parseCommand (qua hàng đợi). Không throw: { ok, placed (số lệnh vào đã đặt hoặc chưa rõ), lines } */
export function execute(cmd) {
  return enqueue(() => run(cmd));
}

/** Trạng thái tài khoản cho /acc (chuỗi thường, chưa escape). Chỉ đọc, không qua hàng đợi */
export async function status() {
  if (!hasExnessConfig()) return `Chưa cấu hình ${NEED_VARS}.`;
  const client = getClient();
  const s = settingsOf(await getAccount());
  const snap = await client.snapshot();
  const st = snap?.account_state ?? {};
  const cur = s.currency ?? '';
  const positions = openPositions(snap);
  const orders = snap?.orders ?? [];
  const pending = orders.filter((o) => typeOf(o) !== 'sltp' && isActive(o));
  const t = tickStatus();
  const lines = [
    `🏦 Exness #${client.accountId} · Balance ${amount(st.balance)} ${cur} · Equity ${amount(st.equity)} · Margin ${amount(st.used_margin)} · Free ${amount(st.equity === undefined ? undefined : num(st.equity) - num(st.used_margin))}`,
    `${t.open ? '🟢' : '🔴'} Stream giá ${t.open ? `đang chạy (${t.instruments} cặp)` : 'chưa kết nối'}${s.account_status === 'close_only' ? ' · ⚠️ tài khoản chỉ được đóng lệnh' : ''}`,
    positions.length ? `📈 Position (${positions.length}):` : '📈 Không có position nào',
  ];
  for (const p of positions) {
    const { sl, tp } = sltpOf(p, orders);
    const spec = await specFor(p.instrument).catch(() => null);
    const q = peekQuote(p.instrument);
    const pnl = spec && q ? pnlOf(spec, sideOf(p) === 'buy', num(p.open_price), num(p.volume), q) : NaN;
    lines.push(`• ${posTag(p)} · SL ${sl ?? '-'} · TP ${tp ?? '-'}${Number.isFinite(pnl) ? ` · ~${money(pnl)}` : ''}`);
  }
  lines.push(pending.length ? `⏳ Lệnh chờ (${pending.length}):` : '⏳ Không có lệnh chờ');
  for (const o of pending) {
    const e = expiries.find((j) => j.orderId === String(o.order_id));
    const left = e ? ` · tự hủy sau ${Math.max(0, Math.ceil((e.due - Date.now()) / MIN_MS))}p` : '';
    lines.push(`• ${orderTag(o)} · SL ${num(o.stop_loss_price) || '-'} · TP ${num(o.take_profit_price) || '-'}${left}`);
  }
  return lines.join('\n');
}

// ===== Khởi động =====
let connectTimer = null;
let connectDelay = 60_000;

// Kết nối tài khoản: discovery, giới hạn tần suất, thông tin tài khoản, tên các cặp, mở stream giá. Lỗi => thử lại giãn dần
async function connectAccount() {
  try {
    const client = getClient();
    await client.discover();
    await client.loadLimits();
    const s = settingsOf(await getAccount(true));
    const list = await loadInstruments(true);
    const found = Object.keys(BRIDGE_SYMBOLS).map((b) => [b, findInstrument(list, b)]);
    const have = found.map(([, i]) => i).filter(Boolean);
    wantTicks(have);
    const snap = await client.snapshot();
    console.log(
      `[EXNESS] Tài khoản #${client.accountId} sẵn sàng: ${s.currency ?? '?'}, balance ${amount(snap?.account_state?.balance)}, ` +
        `${openPositions(snap).length} position, khớp lệnh ${s.execution_mode ?? '?'}, nhận giá ${have.length} cặp (${client.accessPoint})`,
    );
    const missing = found.filter(([, i]) => !i).map(([b]) => b);
    if (missing.length) console.warn(`[EXNESS] Tài khoản không có cặp: ${missing.join(', ')}`);
    if (String(s.currency).toUpperCase() !== 'USD') console.warn(`[EXNESS] Tài khoản dùng ${s.currency}: bot chỉ tính lot cho tài khoản USD, lệnh vào sẽ bị từ chối`);
    if (s.trade_mode === 'trading_disabled' || s.account_status === 'close_only') {
      console.warn(`[EXNESS] Tài khoản đang hạn chế giao dịch: trade_mode ${s.trade_mode}, account_status ${s.account_status}`);
    }
  } catch (err) {
    console.error(`[EXNESS] Chưa kết nối được tài khoản, thử lại sau ${connectDelay / 1000} s:`, errText(err));
    clearTimeout(connectTimer);
    connectTimer = setTimeout(connectAccount, connectDelay).unref();
    connectDelay = Math.min(connectDelay * 2, 30 * MIN_MS);
  }
}

/** Khởi động: đọc hẹn hủy LIMIT đã lưu, kết nối tài khoản, mở stream giá. Không throw */
export async function startExness() {
  try {
    if (!hasExnessConfig()) {
      console.warn(`[EXNESS] Thiếu ${NEED_VARS}, lệnh trade sẽ không được gửi`);
      return;
    }
    getClient(); // key sai định dạng => throw ngay, khỏi thử lại vô ích
    loadExpiries();
    await connectAccount();
  } catch (err) {
    console.error('[EXNESS] Không bật được lệnh trade:', errText(err));
  }
}
