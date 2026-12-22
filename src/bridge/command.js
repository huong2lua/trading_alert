import { round } from '../utils.js';
import { getExpMin, getAutoBeMin, validExp, normExp, EXP_MAX } from '../settings.js';
import { BRIDGE_SYMBOLS, BRIDGE_DEFAULT_SYMBOL, SL_MAX_PIPS } from '../config.js';
import { validSlPips, slFromPips, SL_PIPS_HINT } from '../orders.js';

// Cú pháp lệnh gửi vào bot (không phân biệt hoa/thường):
//   BUY 4152.35 SL 4146.15 TP 4164.75 R25
//   BUY 4152.35 SL 4146.15 R25                      (TP không bắt buộc)
//   BUY 4152.35 SL100 R25                          (chỉ vàng: SL ≤ SL_MAX_PIPS là số pips, tính từ entry xa hơn)
//   SELL 4155.45-4156.5 SL 4161.65 TP 4143.05 R25   (tối đa 2 entry, chia đều risk)
//   BUY 4152.35 SL 4146.15 TP 4164.75 R25 EXP60     (LIMIT hết hạn sau 60 phút, EXP0 = GTC;
//                                                    không ghi => lấy mặc định /exp)
//   SL 4146.15 | TP 4164.75 | BE | CANCEL | CLOSE [BUY|SELL]
// Tiền tố cặp (tuỳ chọn, xem BRIDGE_SYMBOLS trong config): không ghi = vàng.
//   BTC BUY 95000 SL 94200 TP 97000 R25 | EURUSD SELL 1.0852 SL 1.087 R20 | BTC SL 94500 | EU CLOSE BUY
//   XAG BUY 31.255 SL 31.05 R25 | SILVER BE                (bạc: XAG, SILVER hoặc XAGUSD)
// Tiền tố ALL = mọi cặp trên tài khoản, chỉ dùng với CLOSE [BUY|SELL], CANCEL, BE:
//   ALL CLOSE | ALL CLOSE SELL | ALL CANCEL | ALL BE   (BE dùng beOffset riêng từng cặp)
// Hậu tố @<id> (tuỳ chọn) = chỉ gửi tới EA có EA_ID hoặc số tài khoản trùng; không ghi = mọi EA:
//   BUY 4152.35 SL 4146.15 R25 @B | BTC SL 94500 @B | ALL CLOSE @B
const NUM = '(\\d+(?:\\.\\d+)?)';

// Regex dựng sẵn 1 lần (không cờ g nên dùng lại an toàn)
const keyNum = (key) => new RegExp(`\\b${key} ?${NUM}\\b`); // "SL 4146.15", "R25", "EXP60"
const SL_RE = keyNum('SL');
const TP_RE = keyNum('TP');
const R_RE = keyNum('R');
const EXP_RE = keyNum('EXP');
const LEVEL_RE = new RegExp(`^(SL|TP) ${NUM}$`);
const entryRe = (side) => new RegExp(`^${side} ${NUM}(?: ?- ?${NUM})?(?= |$)`); // "BUY 4152.35" hoặc "BUY 4147.47-4146.15"
const ENTRY_RE = { BUY: entryRe('BUY'), SELL: entryRe('SELL') };
const KEYWORD = /^(BUY|SELL|SL|TP|BE|CANCEL|CLOSE)\b/;

const pick = (text, re) => {
  const m = text.match(re);
  return m ? Number(m[1]) : null;
};

const ALL_SYMBOL = 'ALL';
const ALL_KINDS = ['CLOSE', 'CANCEL', 'BE'];

// Tên đầy đủ hoặc alias -> key trong BRIDGE_SYMBOLS (tên thật ưu tiên hơn alias trùng)
const SYMBOL_BY_NAME = new Map(Object.keys(BRIDGE_SYMBOLS).map((k) => [k, k]));
for (const [k, { aliases }] of Object.entries(BRIDGE_SYMBOLS))
  for (const a of aliases) if (!SYMBOL_BY_NAME.has(a)) SYMBOL_BY_NAME.set(a, k);

// Tiền tố ngắn để ghi trên nút copy (alias đầu tiên), vàng thì không cần
const symPrefix = (sym) => (sym === BRIDGE_DEFAULT_SYMBOL ? '' : `${BRIDGE_SYMBOLS[sym].aliases[0] ?? sym} `);
const symDigits = (sym) => BRIDGE_SYMBOLS[sym]?.digits ?? 2;

// Trả về null nếu không phải lệnh, { error } nếu sai, còn lại là lệnh đã kiểm tra
// (luôn có sym, có target khi lệnh kết thúc bằng @<id>)
export function parseCommand(raw) {
  const text = String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/(\d),(\d)/g, '$1.$2') // 4146,15 -> 4146.15
    .replace(/\s+/g, ' ');
  if (!text) return null;

  const at = text.match(/^(.*?) ?@(\S*)$/);
  if (!at) return parseTargetless(text);
  const cmd = parseTargetless(at[1]);
  if (!cmd || cmd.error) return cmd;
  if (!/^[A-Z0-9_-]{1,32}$/.test(at[2])) return { error: `Id EA không hợp lệ: @${at[2]} (chỉ chữ/số, vd @B)` };
  return { ...cmd, target: at[2] };
}

function parseTargetless(text) {
  let sym = BRIDGE_DEFAULT_SYMBOL;
  if (!KEYWORD.test(text)) {
    const [first, ...rest] = text.split(' ');
    const restText = rest.join(' ');
    if (!KEYWORD.test(restText)) return null; // không phải lệnh
    if (first === ALL_SYMBOL) {
      const cmd = parseBody(restText, ALL_SYMBOL);
      if (!cmd || cmd.error) return cmd;
      if (!ALL_KINDS.includes(cmd.kind)) return { error: 'ALL chỉ dùng với CLOSE [BUY|SELL], CANCEL, BE' };
      return { ...cmd, sym: ALL_SYMBOL };
    }
    sym = SYMBOL_BY_NAME.get(first);
    if (!sym) return { error: `Không hỗ trợ cặp ${first} (có: ${Object.keys(BRIDGE_SYMBOLS).join(', ')})` };
    text = restText;
  }

  const cmd = parseBody(text, sym);
  return cmd && !cmd.error ? { ...cmd, sym } : cmd;
}

// Vàng: số SL nhỏ thế này không thể là giá => là số pips
const isSlPips = (sym, sl) => sym === BRIDGE_DEFAULT_SYMBOL && sl <= SL_MAX_PIPS;

function parseBody(text, sym) {
  if (text === 'BE') return { kind: 'BE' };
  if (text === 'CANCEL') return { kind: 'CANCEL' };

  const close = text.match(/^CLOSE(?: (BUY|SELL))?$/);
  if (close) return { kind: 'CLOSE', side: close[1] ?? null };

  const level = text.match(LEVEL_RE);
  // SL đứng riêng dời SL mọi lệnh tới 1 giá: "SL 100" mà gửi đi là đặt SL ở giá 100, coi như mất SL
  if (level?.[1] === 'SL' && isSlPips(sym, Number(level[2])))
    return { error: `SL ${level[2]}: lệnh dời SL phải ghi giá (vd: SL 4146.15), số pips chỉ dùng trong lệnh BUY/SELL` };
  if (level) return { kind: level[1], price: Number(level[2]) };

  const side = text.match(/^(BUY|SELL)\b/)?.[1];
  return side ? parseOrder(side, text, sym) : null;
}

function parseOrder(side, text, sym) {
  const entryMatch = text.match(ENTRY_RE[side]);
  if (!entryMatch) return { error: `Thiếu entry (vd: ${side} 4152.35 hoặc ${side} 4147.47-4146.15)` };

  const entries = [entryMatch[1], entryMatch[2]].filter(Boolean).map(Number);
  const slRaw = pick(text, SL_RE);
  const tp = pick(text, TP_RE);
  const risk = pick(text, R_RE);

  if (slRaw === null) return { error: 'Thiếu SL' };
  const slPips = isSlPips(sym, slRaw) ? slRaw : null;
  if (slPips !== null && !validSlPips(slPips)) return { error: `SL ${slPips} không hợp lệ: ghi giá SL hoặc ${SL_PIPS_HINT}` };
  const sl = slPips === null ? slRaw : slFromPips(side, entries, slPips);
  if (risk === null) return { error: 'Thiếu R (vd: R25 = rủi ro 25$)' };
  if (!(risk > 0)) return { error: 'R phải > 0' };

  const exp = pick(text, EXP_RE);
  if (exp === null && /\bEXP\b/.test(text)) return { error: 'EXP phải là số phút (vd: EXP60, EXP0 = GTC)' };
  if (exp !== null && !validExp(exp)) return { error: `EXP phải là số phút nguyên từ 0 đến ${EXP_MAX}` };

  const isBuy = side === 'BUY';
  for (const e of entries) {
    if (isBuy ? sl >= e : sl <= e) return { error: `SL ${sl} nằm sai phía entry ${e}` };
    if (tp !== null && (isBuy ? tp <= e : tp >= e)) return { error: `TP ${tp} nằm sai phía entry ${e}` };
  }

  return { kind: 'order', side, entries, sl, tp, risk, exp: exp === null ? null : normExp(exp), slPips };
}

// Id lệnh gửi EA (EA chỉ dùng để ghi log): thời điểm gửi (ms, hệ 36), thêm ".N" khi nhiều lệnh cùng 1 ms
// (/cisd buy g d bắn 2 kiểu liền nhau) để không trùng id
let idMs = 0;
let idSeq = 0;
function newOrderId() {
  const ms = Date.now();
  idSeq = ms === idMs ? idSeq + 1 : 0;
  idMs = ms;
  return idSeq ? `${ms.toString(36)}.${idSeq}` : ms.toString(36);
}

// Mỗi phần tử là một dòng JSON phẳng gửi EA. id: chỉ để test, bỏ trống thì tự tạo
export function toEaLines(cmd, id) {
  const sym = cmd.sym ?? BRIDGE_DEFAULT_SYMBOL;
  if (cmd.kind === 'order') {
    const base = id ?? newOrderId();
    const risk = round(cmd.risk / cmd.entries.length, 2);
    const exp = cmd.exp ?? getExpMin(); // không ghi EXP => server điền mặc định
    const beMin = getAutoBeMin(); // /autobe bật: EA tự BE lệnh này beMin phút sau khi khớp
    const be = beMin > 0 ? { beMin, beOffset: BRIDGE_SYMBOLS[sym]?.beOffset ?? 0 } : {};
    return cmd.entries.map((entry, i) => ({
      id: `${base}-${i + 1}`,
      sym,
      type: cmd.side,
      entry,
      sl: cmd.sl,
      tp: cmd.tp ?? 0, // 0 = không đặt TP (EA bỏ qua)
      risk,
      exp, // phút, 0 = GTC
      ...be,
    }));
  }
  if (cmd.kind === 'SL' || cmd.kind === 'TP') return [{ sym, type: cmd.kind, price: cmd.price }];
  if (cmd.kind === 'CLOSE') return [{ sym, type: 'CLOSE', side: cmd.side ?? 'ALL' }];
  if (cmd.kind === 'BE' && sym === ALL_SYMBOL) {
    // JSON phẳng: danh sách cặp + offset từng cặp (off_<CẶP>), EA tự chọn theo symbol của position
    const line = { sym, type: 'BE', bases: Object.keys(BRIDGE_SYMBOLS).join(',') };
    for (const [k, v] of Object.entries(BRIDGE_SYMBOLS)) line[`off_${k}`] = v.beOffset;
    return [line];
  }
  if (cmd.kind === 'BE') return [{ sym, type: 'BE', offset: BRIDGE_SYMBOLS[sym]?.beOffset ?? 0 }];
  return [{ sym, type: cmd.kind }];
}

// Mô tả ngắn để bot trả lời
export function describe(cmd) {
  const sym = cmd.sym && cmd.sym !== BRIDGE_DEFAULT_SYMBOL ? `${cmd.sym} ` : '';
  const target = cmd.target ? ` → @${cmd.target}` : '';
  return sym + describeBody(cmd) + target;
}

// describe trên 1 dòng, để ghi log
export const describeLine = (cmd) => describe(cmd).replace(/\n/g, ' | ');

function describeBody(cmd) {
  if (cmd.kind === 'order') {
    const n = cmd.entries.length;
    const tp = cmd.tp === null ? ' · X TP' : '';
    const expVal = cmd.exp ?? getExpMin();
    const exp = `${expVal > 0 ? `Hết hạn: ${expVal}p` : 'GTC'}${cmd.exp === null ? ' (mặc định)' : ''}`;
    return `${cmd.side} ${cmd.entries.join(' - ')}${n > 1 ? ` (${n} lệnh)` : ''} · SL ${cmd.sl}${cmd.slPips ? ` (${cmd.slPips} pips)` : ''}${tp} · ${cmd.risk}$\n${exp}`;
  }
  if (cmd.kind === 'SL' || cmd.kind === 'TP') return `${cmd.kind} all ${cmd.price}`;
  if (cmd.kind === 'CLOSE') return cmd.side ? `CLOSE ${cmd.side}` : cmd.sym === ALL_SYMBOL ? 'CLOSE' : 'CLOSE all';
  return cmd.kind;
}

// Nút copy dưới câu trả lời lệnh BUY/SELL: entry, TP, các mức R và SL.
// Chuỗi copy "TP x" / "SL x" dán lại vào bot = dời TP/SL mọi lệnh.
const R_LEVELS = [1, 2, 3, 5];

export function orderKeyboard(cmd) {
  const suf = cmd.target ? ` @${cmd.target}` : ''; // dán lại vẫn chỉ tới đúng EA
  const copy = (text, value) => ({ text, copy_text: { text: String(value) } });
  const cmdCopy = (text, value) => copy(text, `${value}${suf}`);
  const dir = cmd.side === 'BUY' ? 1 : -1;
  const sym = cmd.sym ?? BRIDGE_DEFAULT_SYMBOL;
  const pre = symPrefix(sym); // "BTC " => dán lại vẫn đúng cặp
  const d = symDigits(sym);
  const rows = [];

  cmd.entries.forEach((entry, i) => {
    const dist = Math.abs(entry - cmd.sl);
    const [r1, r2, r3, r5] = R_LEVELS.map((n) => round(entry + dir * n * dist, d));
    const first = [copy(`📥 E${i + 1} ${entry}`, entry)];
    if (cmd.tp !== null) first.push(cmdCopy(`🎯 TP ${cmd.tp}`, `${pre}TP ${cmd.tp}`));
    rows.push(
      first,
      [cmdCopy(`1R ${r1}`, `${pre}TP ${r1}`), cmdCopy(`2R ${r2}`, `${pre}TP ${r2}`)],
      [cmdCopy(`3R ${r3}`, `${pre}TP ${r3}`), cmdCopy(`5R ${r5}`, `${pre}TP ${r5}`)],
    );
  });

  rows.push([cmdCopy(`🛑 SL ${cmd.sl}`, `${pre}SL ${cmd.sl}`)]);
  return { inline_keyboard: rows };
}
