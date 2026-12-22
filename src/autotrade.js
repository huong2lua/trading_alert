import {
  TIMEFRAME,
  TRADE_MAX_AGE_SEC,
  DEFAULT_RISK_USD,
  ARM_DEFAULT_HOURS,
  ARM_MAX_HOURS,
  ARM_MAX_LAG_SEC,
  ARM_S_MIN_SL_ATR,
  SYMBOL,
} from './config.js';
import { OPTIONS, OPTION_NAME, SIDES, orderPlans, orderText, makePlan, validSlPips, pipsToPrice, slFromPips, SL_PIPS_HINT } from './orders.js';
import { getTpR, getExpMin, validExp, normExp, EXP_MAX, validTpR, TP_R_MIN, TP_R_MAX } from './settings.js';
import { parseCommand, describe, describeLine, orderKeyboard } from './bridge/command.js';
import { countClients } from './bridge/tcp.js';
import { sendToEas } from './bridge/dispatch.js';
import { notifyOwner } from './outputs/telegram.js';
import { slWarning } from './slwarn.js';
import { tagged } from './log.js';
import { esc, hhmm, ddmm } from './format.js';
import { isGoldMarketOpen } from './market.js';
import { round } from './utils.js';
import { readJson, tryWriteJson } from './storage.js';

// =====================
// Hẹn tự vào lệnh khi nến vừa đóng tạo CISD (lệnh /cisd, chỉ chủ bot, chat riêng).
// Mỗi chiều 1 hẹn: BUY chờ CISD tăng, SELL chờ CISD giảm. Bắn 1 lần rồi tự hủy; chưa có tín hiệu thì hết hạn sau
// ARM_DEFAULT_HOURS giờ (ghi đè được, vd 2h). Có mức giá thì chỉ vào lệnh sau khi giá đã chạm mức đó kể từ lúc hẹn.
// Nến lấy từ TradingView (src/session.js). Lệnh gửi EA dựng bằng orderPlans/orderText rồi qua parseCommand như lệnh gõ tay.
// Lưu data/autotrade.json để khởi động lại không mất hẹn.
// =====================
const FILE = 'data/autotrade.json';
const HOUR_MS = 3_600_000;
const TF_SEC = /^\d+$/.test(TIMEFRAME) ? Number(TIMEFRAME) * 60 : null; // chỉ khung phút; D, W... => không hẹn được
const TF_LABEL = `M${TIMEFRAME}`;
const CISD_NAME = { BUY: 'CISD TĂNG', SELL: 'CISD GIẢM' };
const LEVEL_OP = { BUY: '≤', SELL: '≥' }; // BUY: giá phải xuống chạm mức, SELL: lên chạm mức
const NUM_RE = /^\d+(?:\.\d+)?$/;
// Hẹn có thêm S = CISD: LIMIT đúng mức CISD, SL của Close hoặc Deep, xem cisdLevelPlan
const ARM_OPTIONS = [...OPTIONS, 'S'];
const ARM_OPTION_NAME = { ...OPTION_NAME, S: 'CISD' };
const OPT_WORD = { CLOSE: 'C', GOOD: 'G', DEEP: 'D', CISD: 'S', RETEST: 'S' }; // RETEST: tên cũ của S, vẫn nhận

// arm = { side, opts, risk, exp, x, sl, target, level, reached, until }
// exp null = LIMIT hết hạn theo /exp lúc gửi; x = RR của TP (null = theo /tpr lúc gửi); sl = khoảng SL theo pips (null = SL gốc của từng kiểu);
// target null = mọi EA; level null => reached luôn true
const arms = { BUY: null, SELL: null };
const timers = { BUY: null, SELL: null };
let lastClose = null; // giá đóng nến gần nhất, để nhắc khi mức hẹn đã bị vượt sẵn (gõ nhầm)
let lastCandleTime = null; // giờ mở (Unix giây) của nến TradingView cuối đã xử lý, hiện ở /cisd

const info = tagged('[CISD]'); // chỉ in khi LOG=1
const fmtTime = (ms) => `${hhmm(new Date(ms))} ${ddmm(new Date(ms))}`;
const expText = (v) => (v > 0 ? `${v}p` : 'GTC');

// "CISD TĂNG M15 ➜ BUY Good + Deep"
const armTitle = (a) => `${CISD_NAME[a.side]} ${TF_LABEL} ➜ ${a.side} ${a.opts.map((o) => ARM_OPTION_NAME[o]).join(' + ')}`;

function save() {
  tryWriteJson(FILE, arms, 2);
}

// Hẹn tới hạn => tự hủy và báo, đúng giờ kể cả lúc thị trường đóng (không chờ nến)
function schedule(side) {
  clearTimeout(timers[side]);
  const arm = arms[side];
  timers[side] = arm ? setTimeout(() => expire(side, arm), Math.max(0, arm.until - Date.now())).unref() : null;
}

function setArm(side, arm) {
  arms[side] = arm;
  save();
  schedule(side);
}

function expire(side, arm) {
  if (arms[side] !== arm) return; // đã bắn, hủy hoặc bị thay
  setArm(side, null);
  info(`Hết hạn hẹn ${armTitle(arm)}`);
  notifyOwner(`⌛ Hết hạn hẹn ${armTitle(arm)} (chưa có tín hiệu)`);
}

/**
 * Phần sau "/cisd": "buy g d R20 X3 SL100 EXP60 2h 4120 @B" (không phân biệt hoa/thường, thứ tự tùy ý sau chiều).
 * Trả { side, opts, risk, exp, x, sl, target, level, hours } hoặc { error }. Hàm thuần.
 */
export function parseArm(raw) {
  const toks = String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/(\d),(\d)/g, '$1.$2') // 4120,5 -> 4120.5
    .split(/\s+/)
    .filter(Boolean);
  const side = toks.shift();
  if (!SIDES.includes(side)) return { error: 'Thiếu chiều BUY hoặc SELL (vd: /cisd buy g)' };

  const opts = new Set();
  const vals = {}; // risk, exp, x, sl, hours, level, target: mỗi thứ ghi 1 lần
  for (let i = 0; i < toks.length; i++) {
    let t = toks[i];
    if ((t === 'R' || t === 'X' || t === 'SL' || t === 'EXP') && NUM_RE.test(toks[i + 1] ?? '')) t += toks[++i]; // "R 20" => "R20"
    let m;
    let key;
    let val;
    if (OPT_WORD[t]) opts.add(OPT_WORD[t]);
    else if (/^[CGDS]+$/.test(t)) for (const o of t) opts.add(o); // G, GD, CGD, GS
    else if ((m = t.match(/^R(\d+(?:\.\d+)?)$/))) [key, val] = ['risk', Number(m[1])];
    else if ((m = t.match(/^X(\d+(?:\.\d+)?)$/))) [key, val] = ['x', Number(m[1])]; // RR của TP, X3 = 1:3
    else if ((m = t.match(/^SL(\d+(?:\.\d+)?)$/))) [key, val] = ['sl', Number(m[1])]; // khoảng SL theo pips, không phải giá
    else if ((m = t.match(/^EXP(\d+(?:\.\d+)?)$/))) [key, val] = ['exp', Number(m[1])];
    else if ((m = t.match(/^(\d+(?:\.\d+)?)H$/))) [key, val] = ['hours', Number(m[1])];
    else if (NUM_RE.test(t)) [key, val] = ['level', Number(t)];
    else if ((m = t.match(/^@([A-Z0-9_-]{1,32})$/))) [key, val] = ['target', m[1]];
    else return { error: `Không hiểu "${t}"` };
    if (!key) continue;
    if (key in vals) return { error: `Ghi 2 lần ${t}` };
    vals[key] = val;
  }

  if (!opts.size) return { error: 'Chọn kiểu entry: C (Close), G (Good), D (Deep), S (CISD: LIMIT đúng mức CISD), vd: /cisd buy g' };
  const { risk = DEFAULT_RISK_USD, exp = null, x = null, sl = null, hours = ARM_DEFAULT_HOURS, level = null, target = null } = vals;
  if (!(risk > 0)) return { error: 'R phải > 0' };
  if (x !== null && !validTpR(x)) return { error: `X (RR của TP) phải là số từ ${TP_R_MIN} đến ${TP_R_MAX}, vd X3 = 1:3` };
  if (sl !== null && !validSlPips(sl)) return { error: `SL của hẹn không phải giá mà là ${SL_PIPS_HINT}` };
  if (exp !== null && !validExp(exp)) return { error: `EXP phải là số phút nguyên từ 0 đến ${EXP_MAX} (0 = GTC)` };
  if (!(hours > 0 && hours <= ARM_MAX_HOURS)) return { error: `Thời hạn hẹn phải từ trên 0 tới ${ARM_MAX_HOURS}h` };
  if (level !== null && !(level > 0)) return { error: 'Mức giá phải > 0' };

  return {
    side,
    opts: ARM_OPTIONS.filter((o) => opts.has(o)), // thứ tự C, G, D, S
    risk,
    exp: exp === null ? null : normExp(exp),
    x,
    sl,
    target,
    level,
    hours,
  };
}

/**
 * Việc cần làm với hẹn khi nến r vừa đóng (thuần, không sửa arm):
 * 'expire' hết hạn | 'wait' chờ tiếp | 'stale' có tín hiệu nhưng không vào lệnh được | 'fire' gửi lệnh.
 * reached: đã chạm mức giá chưa, tính cả nến r (nến CISD tự chạm mức cũng được).
 * marketOpen: thị trường có đang mở lúc nowMs; đang nghỉ => stale (closed: true), không đặt lệnh vào lúc nghỉ.
 * lagSec: nến r đóng được bao lâu rồi; quá ARM_MAX_LAG_SEC (nến 16:45 NY chỉ được báo khi nến 18:00 mở, nến cuối T6
 * báo vào CN, mất kết nối) thì không vào lệnh theo giá cũ.
 */
export function decide(arm, r, nowMs, tfSec = TF_SEC, marketOpen = true) {
  if (nowMs >= arm.until) return { action: 'expire', reached: arm.reached };
  const reached = arm.reached || (arm.side === 'BUY' ? r.low <= arm.level : r.high >= arm.level);
  if (r.cisd !== arm.side || !reached) return { action: 'wait', reached };
  const lagSec = nowMs / 1000 - (r.time + tfSec);
  if (!marketOpen) return { action: 'stale', reached, lagSec, closed: true };
  return { action: lagSec <= ARM_MAX_LAG_SEC ? 'fire' : 'stale', reached, lagSec }; // tfSec null => NaN => stale
}

// S: LIMIT tại mức CISD, SL của Close. Khoảng SL dưới ARM_S_MIN_SL_ATR × ATR (gồm cả mức CISD nằm ngoài SL Close)
// thì lấy SL của Deep, trừ khi SL Deep còn gần hơn (nến râu dài)
function cisdLevelPlan(side, r, plans, tpR) {
  const { C, D } = plans;
  const dist = (sl) => (side === 'BUY' ? r.cisdLevel - sl : sl - r.cisdLevel); // âm = SL sai phía
  const short = dist(C.sl) < ARM_S_MIN_SL_ATR * r.atr;
  return makePlan(side, [r.cisdLevel], short && dist(D.sl) > dist(C.sl) ? D.sl : C.sl, tpR);
}

/**
 * Lệnh của từng kiểu entry trong hẹn, tính từ nến r với TP = tpR × khoảng SL (thuần). Chuỗi lệnh dựng bằng orderPlans/orderText
 * (với R, EXP, @id của hẹn) rồi qua parseCommand như lệnh gõ tay: SL/TP sai phía => error, không gửi.
 * S (CISD): entry = mức CISD (r.cisdLevel), SL của Close hoặc Deep (cisdLevelPlan).
 * Hẹn có sl: SL của mọi kiểu cách entry (Deep: entry 2) đúng số pips đó.
 * Trả [{ opt, text, cmd } | { opt, text, error }].
 */
export function armOrders(arm, r, tpR) {
  const plans = orderPlans(r, tpR)[arm.side];
  return arm.opts.map((opt) => {
    const base = opt === 'S' ? cisdLevelPlan(arm.side, r, plans, tpR) : plans[opt];
    const plan = arm.sl == null ? base : makePlan(arm.side, base.entries, slFromPips(arm.side, base.entries, arm.sl), tpR);
    const text = `${orderText(plan, arm.risk)}${arm.exp === null ? '' : ` EXP${arm.exp}`}${arm.target ? ` @${arm.target}` : ''}`;
    const cmd = parseCommand(text);
    return cmd && !cmd.error ? { opt, text, cmd } : { opt, text, error: cmd?.error ?? 'Không đọc được lệnh' };
  });
}

// Gửi lệnh từng kiểu entry của hẹn tới EA ngay (sendToEas đồng bộ),
// mỗi kiểu 1 tin báo chủ bot (vào hàng đợi)
function fire(arm, r) {
  const where = `${arm.side === 'BUY' ? 'trên' : 'dưới'} <code>${r.cisdLevel}</code>`;
  const head = (opt) =>
    `🤖 Tự vào lệnh <b>${ARM_OPTION_NAME[opt]}</b> theo ${CISD_NAME[arm.side]} ${TF_LABEL} (nến ${hhmm(new Date(r.time * 1000))}, đóng ${where})`;
  for (const o of armOrders(arm, r, arm.x ?? getTpR())) {
    if (o.error) {
      info(`${armTitle(arm)}: lệnh ${o.opt} không hợp lệ (${o.error}), không gửi: ${o.text}`);
      notifyOwner(`${head(o.opt)}\n⚠️ Lệnh không hợp lệ: ${esc(o.error)}\n<code>${esc(o.text)}</code>\nKHÔNG gửi EA.`);
      continue;
    }
    const sent = sendToEas(o.cmd);
    info(`${armTitle(arm)}: ${describeLine(o.cmd)} -> ${sent} EA`);
    const body = esc(describe(o.cmd));
    const warn = slWarning(o.cmd); // SL ngắn: chỉ nhắc, lệnh đã gửi
    const noEa = o.cmd.target ? `Không có EA @${esc(o.cmd.target)} nào đang kết nối` : 'Không có EA nào đang kết nối';
    const text = sent > 0 ? `${head(o.opt)}\n✅ ${body} → ${sent} EA` : `${head(o.opt)}\n⚠️ ${body}\n${noEa}: lệnh KHÔNG được gửi, vào tay bằng nút bên dưới.`;
    notifyOwner(
      warn ? `${text}\n${warn}` : text,
      { replyMarkup: orderKeyboard(o.cmd) }, // nút copy entry / TP / mức R / SL như khi gõ lệnh tay
    );
  }
}

/**
 * Gọi ở mỗi nến TradingView vừa đóng (src/session.js). Không bao giờ throw.
 * r: kết quả analyzeClosedCandle (null khi chưa đủ nến).
 */
export function onClosedCandle(r) {
  if (!r) return;
  try {
    lastClose = r.close;
    lastCandleTime = r.time;
    const now = Date.now();
    const marketOpen = isGoldMarketOpen(now);
    for (const side of SIDES) {
      const arm = arms[side];
      if (!arm) continue;
      const d = decide(arm, r, now, TF_SEC, marketOpen);
      if (d.action === 'expire') {
        expire(side, arm);
        continue;
      }
      if (d.action === 'fire') {
        setArm(side, null); // 1 lần: hủy và ghi file trước khi gửi, lỗi giữa chừng cũng không bắn lặp
        fire(arm, r);
        continue;
      }
      if (d.reached && !arm.reached) {
        arm.reached = true;
        save();
        info(`Giá đã chạm ${LEVEL_OP[side]} ${arm.level}: ${armTitle(arm)}`);
        notifyOwner(`📍 Giá đã chạm ${LEVEL_OP[side]} <code>${arm.level}</code>, hẹn ${armTitle(arm)} giờ chỉ chờ CISD`, { silent: true });
      }
      if (d.action === 'stale') {
        const late = Number.isFinite(d.lagSec) ? ` ${Math.round(d.lagSec / 60)} phút` : '';
        const why = d.closed ? 'đóng lúc thị trường nghỉ (nghỉ phiên hoặc cuối tuần)' : `báo trễ${late} (nghỉ phiên, cuối tuần hoặc mất kết nối TradingView)`;
        info(`${armTitle(arm)}: CISD nến ${why}, không vào lệnh`);
        notifyOwner(`⚠️ ${CISD_NAME[side]} ${TF_LABEL} (nến ${hhmm(new Date(r.time * 1000))}) ${why} nên KHÔNG tự vào lệnh, hẹn vẫn giữ.`);
      }
    }
  } catch (err) {
    console.error('[CISD] Lỗi xử lý hẹn:', err.message);
  }
}

// ===== Lệnh /cisd =====
const USAGE = [
  'Cú pháp hẹn (C = Close, G = Good, D = Deep, S = CISD):',
  '<code>/cisd buy g</code>: CISD tăng kế tiếp ➜ BUY Good',
  '<code>/cisd buy g d</code>: 2 kiểu cùng lúc, mỗi kiểu 1 R',
  `<code>/cisd buy s</code>: LIMIT đúng mức CISD, SL như Close (khoảng SL dưới ${ARM_S_MIN_SL_ATR} ATR thì lấy SL Deep)`,
  '<code>/cisd buy g x3</code>: TP 1:3 riêng cho hẹn này (mặc định theo /tpr)',
  `<code>/cisd buy g sl100</code>: SL cách entry 100 pips = ${pipsToPrice(100)} giá (Deep: tính từ entry 2)`,
  '<code>/cisd buy g 4120</code>: chỉ vào sau khi giá đã xuống chạm 4120 (SELL: lên chạm)',
  `<code>/cisd sell c R20 EXP60 2h @B</code>: R, hết hạn LIMIT, hẹn 2 giờ (mặc định ${ARM_DEFAULT_HOURS}h), chỉ EA @B`,
  '<code>/cisd off</code> · <code>/cisd off buy</code>: hủy hẹn',
].join('\n');

// Chi tiết 1 hẹn, nhiều dòng (HTML)
function armBlock(a) {
  const n = a.opts.length;
  const exp = a.exp === null ? `${expText(getExpMin())} (mặc định)` : expText(a.exp);
  const risk = n > 1 ? `${a.risk}$ mỗi kiểu (tổng ${round(a.risk * n, 2)}$)` : `${a.risk}$`;
  return [
    `⏰ ${CISD_NAME[a.side]} ${TF_LABEL} ➜ <b>${a.side} ${a.opts.map((o) => ARM_OPTION_NAME[o]).join(' + ')}</b>`,
    `${risk} · TP ${a.x === null ? `${getTpR()}R (mặc định)` : `${a.x}R`}${a.sl === null ? '' : ` · SL ${a.sl} pips (${pipsToPrice(a.sl)} giá)`} · LIMIT ${exp} · ${a.target ? `chỉ EA @${esc(a.target)}` : 'mọi EA'}`,
    a.level === null ? null : `Chỉ vào sau khi giá chạm ${LEVEL_OP[a.side]} <code>${a.level}</code> (${a.reached ? 'đã chạm' : 'chưa chạm'})`,
    `Tự hủy lúc ${fmtTime(a.until)}`,
  ]
    .filter((l) => l !== null)
    .join('\n');
}

// Nguồn nến TradingView: hiện nến cuối đã xử lý
function feedLine() {
  return lastCandleTime === null
    ? `📈 Nến TradingView ${esc(SYMBOL)} ${TF_LABEL}: chưa có nến mới đóng từ lúc bot chạy`
    : `📈 Nến TradingView ${esc(SYMBOL)} ${TF_LABEL} cuối: ${fmtTime(lastCandleTime * 1000)}`;
}

function statusText() {
  const list = SIDES.filter((s) => arms[s]).map((s) => armBlock(arms[s]));
  const n = countClients();
  return [
    list.length ? list.join('\n\n') : 'Không có hẹn CISD nào đang chờ.',
    n > 0 ? `🖥 ${n} EA đang kết nối` : '⚠️ Chưa có EA nào kết nối',
    feedLine(),
    '',
    USAGE,
  ].join('\n');
}

function disarm(text) {
  const [, side, extra] = text.toUpperCase().split(/\s+/);
  if (extra || (side && !SIDES.includes(side))) return '⚠️ Hủy hẹn: <code>/cisd off</code>, <code>/cisd off buy</code> hoặc <code>/cisd off sell</code>';
  const removed = (side ? [side] : SIDES).filter((s) => arms[s]).map((s) => {
    const a = arms[s];
    setArm(s, null);
    info(`Hủy hẹn ${armTitle(a)}`);
    return a;
  });
  return removed.length ? removed.map((a) => `🗑 Đã hủy hẹn ${armTitle(a)}`).join('\n') : 'Không có hẹn nào để hủy.';
}

/**
 * Trả lời lệnh /cisd (HTML). arg: phần sau /cisd; sentAtSec: message.date của tin lệnh.
 * Không tham số = xem hẹn; "off [buy|sell]" = hủy (luôn nhận, kể cả tin cũ); "buy|sell …" = hẹn mới.
 */
export function cisdCommand(arg, sentAtSec) {
  const text = String(arg ?? '').trim();
  if (!text) return statusText();
  if (/^OFF\b/i.test(text)) return disarm(text);
  if (TF_SEC === null) return `⚠️ Hẹn CISD chỉ dùng được khi TIMEFRAME là số phút (đang là ${esc(TIMEFRAME)}).`;

  const a = parseArm(text);
  if (a.error) return `⚠️ ${esc(a.error)}\nKHÔNG hẹn. Xem cú pháp: /cisd`;
  // Telegram giữ tin tới 24 giờ: bot vừa khởi động lại thì không nhận hẹn gửi từ lúc bot còn tắt
  const age = Number.isFinite(sentAtSec) ? Math.floor(Date.now() / 1000) - sentAtSec : 0;
  if (age > TRADE_MAX_AGE_SEC) {
    return `⚠️ Lệnh hẹn gửi lúc ${hhmm(new Date(sentAtSec * 1000))} đã quá cũ (bot vừa khởi động lại) nên KHÔNG hẹn.`;
  }

  const old = arms[a.side];
  const arm = {
    side: a.side,
    opts: a.opts,
    risk: a.risk,
    exp: a.exp,
    x: a.x,
    sl: a.sl,
    target: a.target,
    level: a.level,
    reached: a.level === null,
    until: Date.now() + a.hours * HOUR_MS,
  };
  setArm(a.side, arm);
  info(`Hẹn ${armTitle(arm)}${arm.level === null ? '' : ` sau khi chạm ${LEVEL_OP[arm.side]} ${arm.level}`}, tự hủy lúc ${fmtTime(arm.until)}`);

  const n = countClients(arm.target);
  const passed = arm.level !== null && lastClose !== null && (arm.side === 'BUY' ? lastClose <= arm.level : lastClose >= arm.level);
  return [
    `✅ Đã hẹn${old ? ` (thay hẹn cũ: ${armTitle(old)})` : ''}`,
    armBlock(arm),
    passed ? `ℹ️ Giá gần nhất <code>${lastClose}</code> đã ${arm.side === 'BUY' ? 'dưới' : 'trên'} mức này (gõ nhầm thì hẹn lại)` : null,
    n > 0
      ? `🖥 ${n} EA nhận lệnh đang kết nối`
      : `⚠️ Chưa có EA${arm.target ? ` @${esc(arm.target)}` : ''} nào kết nối: tới lúc có tín hiệu mà vẫn chưa có thì lệnh không được gửi`,
    `Hủy: /cisd off ${arm.side.toLowerCase()}`,
  ]
    .filter((l) => l !== null)
    .join('\n');
}

// ===== Đọc hẹn đã lưu (cuối file: mọi hằng/hàm ở trên đã sẵn sàng) =====
const validArm = (a, side) =>
  a?.side === side &&
  Array.isArray(a.opts) &&
  a.opts.length > 0 &&
  a.opts.every((o) => ARM_OPTIONS.includes(o)) &&
  a.risk > 0 &&
  (a.exp === null || validExp(a.exp)) &&
  (a.x == null || validTpR(a.x)) && // file cũ chưa có x
  (a.sl == null || validSlPips(a.sl)) && // file cũ chưa có sl
  (a.target === null || typeof a.target === 'string') &&
  (a.level === null || a.level > 0) &&
  typeof a.reached === 'boolean' &&
  Number.isFinite(a.until);

// Chưa có file hoặc file hỏng => readJson trả null => không có hẹn.
// try: dữ liệu lạ (sửa tay) không được làm sập process lúc khởi động
try {
  const saved = readJson(FILE) ?? {};
  let dropped = false;
  for (const side of SIDES) {
    const a = saved[side];
    if (!a) continue;
    if (!validArm(a, side)) {
      console.error(`[CISD] Bỏ hẹn ${side} không hợp lệ trong ${FILE}`);
      dropped = true;
    } else if (a.until <= Date.now()) {
      info(`Bỏ hẹn đã hết hạn lúc bot tắt: ${armTitle(a)}`);
      dropped = true;
    } else {
      arms[side] = { ...a, x: a.x ?? null, sl: a.sl ?? null };
      schedule(side);
      info(`Đang chờ: ${armTitle(a)}, tự hủy lúc ${fmtTime(a.until)}`);
    }
  }
  if (dropped) save();
} catch (err) {
  console.error(`[CISD] Bỏ hẹn đã lưu trong ${FILE}:`, err.message);
}
