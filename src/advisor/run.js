// Công cụ dòng lệnh cho mục đề xuất entry trong tin M15. Bot chính (npm start) đã tự tải nến và tính thống kê
// qua startAdvisor() (src/advisor/index.js), không cần process riêng. Chạy từ thư mục gốc project:
//   node src/advisor/run.js --selftest   kiểm tra mô phỏng lệnh trên vài chuỗi nến giả lập (không cần mạng)
//   node src/advisor/run.js --check      thống kê 6 nút theo nhóm trên toàn bộ lịch sử tải được, kèm khoảng tin cậy 90%
//       tuỳ chọn: --tf 60 (khung H1, lịch sử dài hơn; nên kèm --exp 480 = 8 nến như 120 phút trên M15)
//                 --spread 0.3 --tpr 3 --exp 120 (mặc định: ADVISOR_SPREAD, /tpr, /exp đang dùng)
//   node src/advisor/run.js --print [--at 2026-12-09T13:00Z]
//       in tin M15 (không gửi Telegram) cho nến vừa đóng, hoặc nến đóng lúc --at, kèm hàng nhãn và 6 nút với chuỗi copy.
//       Cần TELEGRAM_BOT_TOKEN trong .env (import outputs/telegram.js). Tag #T…#D… trong tin là giờ chạy lệnh.
import { CHANGE_MODE, HISTORY, SYMBOL, TIMEFRAME, ADVISOR_NEUTRAL_ATR, ADVISOR_TREND_EMA } from '../config.js';
import { analyzeClosedCandle } from '../analyze.js';
import { parseCommand } from '../bridge/command.js';
import { LEVEL_KEYS } from '../indicators/atr.js';
import { OPTIONS } from '../orders.js';
import { toPlainText } from '../range/message.js';
import { VN_TZ, pad2, zonedParts } from '../time.js';
import { GROUPS, GROUP_LABEL, adviseEntry } from './advice.js';
import { advisorParams, loadAdvisorData } from './index.js';
import { simulateOrder, simulatePlan } from './sim.js';
import { buildStats } from './stats.js';
import { prepareDaily, trendAt } from './trend.js';

const args = process.argv.slice(2);
const mode = ['selftest', 'check', 'print'].find((m) => args.includes(`--${m}`)) ?? null;
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const num = (name, def) => {
  const v = opt(name);
  if (v === undefined) return def;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error(`--${name} phải là số ≥ 0`);
  return n;
};

// Kết thúc lệnh chạy 1 lần (ép thoát nếu còn kết nối treo)
function finish(code) {
  process.exitCode = code;
  setTimeout(() => process.exit(code), 1000).unref();
}

const OPT_ICON = { C: '⚡', G: '✨', D: '⚠️' };
const OPT_NAME = { C: 'Close', G: 'Good ', D: 'Deep ' };
const signed = (x, d = 2) => {
  if (!Number.isFinite(x)) return '–';
  const v = Number(x.toFixed(d));
  return (v > 0 ? '+' : v < 0 ? '−' : ' ') + Math.abs(v).toFixed(d);
};
const pct = (x) => (Number.isFinite(x) ? `${Math.round(x * 100)}%` : '–');
const fmtTime = (sec) => {
  const p = zonedParts(sec * 1000, VN_TZ);
  return `${pad2(p.day)}/${pad2(p.month)}/${p.year} ${pad2(p.hour)}:${pad2(p.minute)}`;
};
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);

/* ---------------- --selftest ---------------- */

function selftest() {
  const T0 = 1_700_000_000;
  const mk = (rows) => rows.map(([open, high, low, close], i) => ({ time: T0 + i * 900, open, high, low, close }));
  const cases = [
    {
      name: 'BUY LIMIT khớp rồi chạm TP',
      run: () => simulateOrder(mk([[100, 101, 98, 100.5], [100.5, 104, 100, 103.5]]), 0, { side: 'BUY', entry: 99, sl: 97, tp: 103 }),
      want: { filled: true, R: 2 },
    },
    {
      name: 'LIMIT hết hạn trước khi giá tới entry',
      run: () =>
        simulateOrder(mk([[100, 101, 99, 100.5], [100.5, 101, 99.5, 100], [100, 101, 94, 95]]), 0, { side: 'BUY', entry: 95, sl: 93, tp: 99 }, { expSec: 1800 }),
      want: { filled: false, R: 0 },
    },
    {
      name: 'Giá đã qua entry => vào MARKET ở giá mở, lot theo giá khớp',
      run: () => simulateOrder(mk([[100, 104, 99.5, 103.8]]), 0, { side: 'BUY', entry: 101, sl: 99, tp: 103.5 }),
      want: { filled: true, R: 3.5 },
    },
    {
      name: 'MARKET mà giá đã qua SL => EA từ chối',
      run: () => simulateOrder(mk([[100, 104, 99.5, 103.8]]), 0, { side: 'BUY', entry: 101, sl: 100.5, tp: 103 }),
      want: { filled: false, R: 0 },
    },
    {
      name: 'SELL LIMIT khớp rồi chạm SL',
      run: () => simulateOrder(mk([[100, 102.5, 99.8, 102.2], [102.2, 104.5, 102, 104.2]]), 0, { side: 'SELL', entry: 102, sl: 104, tp: 98 }),
      want: { filled: true, R: -1 },
    },
    {
      name: 'Deep chỉ khớp entry 1 rồi chạm TP (mỗi entry nửa R)',
      run: () =>
        simulatePlan(mk([[100, 100.5, 98.5, 100.2], [100.2, 105.5, 100, 105]]), 0, { side: 'BUY', entries: [99, 98], sl: 96, tp: 105 }),
      want: { filled: true, R: 1 },
    },
    {
      name: 'SELL có spread 0.2: chạm SL khi bid = SL − spread',
      run: () =>
        simulateOrder(mk([[99.5, 100.3, 99.4, 100.1], [100.1, 101.85, 100, 101.5]]), 0, { side: 'SELL', entry: 100, sl: 102, tp: 96 }, { spread: 0.2 }),
      want: { filled: true, R: -1 },
    },
    {
      name: 'Gap qua SL => đóng ở giá mở nến sau',
      run: () => simulateOrder(mk([[100.5, 100.8, 99.9, 100.2], [96, 97, 95, 96.5]]), 0, { side: 'BUY', entry: 100, sl: 98, tp: 104 }),
      want: { filled: true, R: -2 },
    },
  ];
  let ok = 0;
  for (const c of cases) {
    const got = c.run();
    const pass = got.filled === c.want.filled && Math.abs(got.R - c.want.R) < 1e-9;
    if (pass) ok++;
    console.log(`${pass ? '✓' : '✗'} ${c.name}: ${got.filled ? `khớp, R ${signed(got.R)}` : 'không khớp'}${pass ? '' : ` (cần ${c.want.filled ? `khớp, R ${signed(c.want.R)}` : 'không khớp'})`}`);
  }
  console.log(`${ok}/${cases.length} đạt`);
  return ok === cases.length;
}

/* ---------------- --check ---------------- */

// Bộ sinh số ngẫu nhiên có seed (mulberry32) để khoảng tin cậy lặp lại được giữa các lần chạy
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Khoảng tin cậy 90% của giá trị trung bình, bootstrap theo phiên (các lệnh cùng phiên đi cùng nhau)
function bootCI(vals, sessions, B = 1000) {
  const by = new Map();
  vals.forEach((v, i) => {
    if (!by.has(sessions[i])) by.set(sessions[i], []);
    by.get(sessions[i]).push(v);
  });
  const groups = [...by.values()];
  if (groups.length < 5) return null;
  const rand = rng(12345);
  const out = [];
  for (let b = 0; b < B; b++) {
    let s = 0;
    let c = 0;
    for (let g = 0; g < groups.length; g++) {
      for (const v of groups[Math.floor(rand() * groups.length)]) {
        s += v;
        c++;
      }
    }
    out.push(s / c);
  }
  out.sort((x, y) => x - y);
  return [out[Math.floor(B * 0.05)], out[Math.floor(B * 0.95)]];
}
const ci = (vals, sessions) => {
  const c = bootCI(vals, sessions);
  return c ? `[${signed(c[0])}, ${signed(c[1])}]` : '';
};

async function check() {
  const timeframe = opt('tf') ?? TIMEFRAME;
  const base = advisorParams();
  const p = { ...base, tpR: num('tpr', base.tpR), expMin: num('exp', base.expMin), spread: num('spread', base.spread) };
  console.log(`Tải nến ${SYMBOL} khung ${timeframe} + D1 từ TradingView...`);
  const data = await loadAdvisorData({ timeframe });
  const s = await buildStats(data.bars, data.d1, { ...p, d1AsOf: data.fetchedAt / 1000, keepRecords: true });
  const recs = s.records;
  if (!recs.length) throw new Error(`Quá ít nến (${data.bars.length}) để thống kê`);
  const first = data.bars[0];
  const last = data.bars[data.bars.length - 1];
  console.log(
    `\nDữ liệu: ${data.bars.length} nến khung ${timeframe}, ${fmtTime(first.time)} → ${fmtTime(last.time)} (giờ VN), ` +
      `${s.days} phiên có tín hiệu · giá ${first.open} → ${last.close} (${signed(((last.close - first.open) / first.open) * 100, 1)}%)`,
  );
  console.log(
    `Thông số: TP ${p.tpR}R · LIMIT ${p.expMin ? `${p.expMin} phút` : 'GTC'} · spread ${p.spread} · ` +
      `D1 EMA${p.trendLen} ±${p.neutral} ATR · tính trong ${s.ms} ms`,
  );
  console.log('EV = R trung bình mỗi tín hiệu (không khớp = 0) · [..] = khoảng tin cậy 90%, bootstrap theo phiên');

  // Bảng nhóm × nút
  for (const g of GROUPS) {
    const rows = [];
    for (const rec of recs) for (const side of ['BUY', 'SELL']) if (rec.sides[side].group === g) rows.push({ session: rec.session, o: rec.sides[side] });
    if (!rows.length) continue;
    const sess = rows.map((x) => x.session);
    console.log(`\n${g} · ${GROUP_LABEL[g]} (${rows.length} tín hiệu)`);
    for (const o of OPTIONS) {
      const R = rows.map((x) => x.o[o].R);
      const fills = rows.filter((x) => x.o[o].filled);
      const wins = fills.filter((x) => x.o[o].R > 0).length;
      console.log(
        `  ${OPT_ICON[o]} ${OPT_NAME[o]} khớp ${pct(fills.length / rows.length).padStart(4)} · thắng ${pct(fills.length ? wins / fills.length : NaN).padStart(4)}` +
          ` · EV ${signed(mean(R))}R ${ci(R, sess)}`,
      );
    }
    const diff = (o) => {
      const d = rows.map((x) => x.o[o].R - x.o.C.R);
      return `${signed(mean(d))}R ${ci(d, sess)}`;
    };
    console.log(`  ${OPT_ICON.G}−${OPT_ICON.C} ${diff('G')} · ${OPT_ICON.D}−${OPT_ICON.C} ${diff('D')}`);
  }

  // % khớp theo giờ NY
  console.log('\nTỉ lệ khớp theo giờ NY lúc đặt lệnh (cả 2 chiều) ⚡ / ✨ / ⚠️:');
  s.fillByHour.forEach((h, b) => {
    const label = `${pad2(b * 3)}–${pad2(b * 3 + 3)}h`;
    console.log(`  ${label}  ${h ? `${OPTIONS.map((o) => pct(h[o]).padStart(4)).join(' / ')}  (${h.n} lệnh)` : 'ít mẫu'}`);
  });

  // So sánh cách chọn: mỗi tín hiệu vào 0 hoặc 1 lệnh
  const rules = [
    ['Đề xuất (A → ⚡, còn lại chờ)', (rec) => (rec.sides[rec.macd].group === 'A' ? rec.sides[rec.macd].C : null)],
    ...OPTIONS.map((o) => [`Luôn theo MACD ${OPT_ICON[o]} ${OPT_NAME[o].trim()}`, (rec) => rec.sides[rec.macd][o]]),
  ];
  console.log('\nSo sánh cách chọn (mỗi tín hiệu vào 0 hoặc 1 lệnh):');
  for (const [name, pickFn] of rules) {
    const R = [];
    const sess = [];
    let fills = 0;
    for (const rec of recs) {
      const res = pickFn(rec);
      if (!res) continue;
      R.push(res.R);
      sess.push(rec.session);
      if (res.filled) fills++;
    }
    const total = R.reduce((a, b) => a + b, 0);
    console.log(
      `  ${name.padEnd(30)} ${String(R.length).padStart(5)} lệnh · khớp ${pct(R.length ? fills / R.length : NaN).padStart(4)}` +
        ` · EV ${signed(mean(R))}R ${ci(R, sess)} · ${signed(total / s.days)}R/phiên`,
    );
  }
  console.log('');
}

/* ---------------- --print ---------------- */

async function print() {
  const { formatMessage0, buildKeyboard } = await import('../outputs/telegram.js'); // báo lỗi ngay nếu .env thiếu TELEGRAM_BOT_TOKEN
  const data = await loadAdvisorData();
  const { bars } = data;
  const tfSec = Number(data.timeframe) * 60;
  let i = bars.length - 1;
  const at = opt('at');
  if (at !== undefined) {
    const atSec = Date.parse(at) / 1000;
    if (!Number.isFinite(atSec)) throw new Error(`--at không hợp lệ: ${at} (vd 2026-12-09T13:00Z)`);
    while (i >= 0 && bars[i].time + tfSec > atSec) i--;
    if (i < 0) throw new Error(`Không có nến nào đóng trước ${at}`);
  }
  const closeSec = bars[i].time + tfSec;
  const r = analyzeClosedCandle(bars.slice(Math.max(0, i - HISTORY + 1), i + 1));
  if (!r) throw new Error('Chưa đủ nến để tính ATR');
  const p = advisorParams();
  const stats = await buildStats(bars, data.d1, { ...p, d1AsOf: data.fetchedAt / 1000 });
  const trend = trendAt(prepareDaily(data.d1, ADVISOR_TREND_EMA, data.fetchedAt / 1000), r.close, closeSec, ADVISOR_NEUTRAL_ATR);
  const advice = adviseEntry(r, { trend, stats });

  console.log(`Nến mở ${fmtTime(bars[i].time)}, đóng ${fmtTime(closeSec)} (giờ VN) · thống kê ${stats.days} phiên\n`);
  console.log(toPlainText(formatMessage0(r, { mode: CHANGE_MODE, advice })));
  console.log('\nNút (chuỗi copy, kiểm tra bằng parseCommand):');
  const [labels, ...rows] = buildKeyboard(r).inline_keyboard;
  // hàng nhãn cột: các số trong chuỗi copy phải đúng thứ tự với nến vừa đóng:
  // Close → giá đóng, Good → 6 mức lower… rồi 6 mức upper…, Deep → High, Low
  const nums = (s) => (s?.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
  const levels = (prefix) => LEVEL_KEYS.map((k) => r[prefix + k]);
  const want = [[r.close], [...levels('lower'), ...levels('upper')], [r.high, r.low]];
  let ok = labels.length === want.length && labels.every((b, j) => JSON.stringify(nums(b.copy_text?.text)) === JSON.stringify(want[j]));
  console.log(`  Nhãn cột (bấm để copy):  ${ok ? '✓' : '✗ số trong chuỗi copy không khớp nến'}`);
  for (const b of labels) {
    const copied = (b.copy_text?.text ?? '(không copy)').split('\n').join(`\n${' '.repeat(12)}`); // thẳng hàng dưới dòng đầu
    console.log(`    ${b.text.padEnd(5)} → ${copied}`);
  }
  for (const row of rows) {
    row.forEach((b, j) => {
      const cmd = parseCommand(b.copy_text.text);
      const valid = cmd && !cmd.error;
      if (!valid) ok = false;
      const name = OPT_NAME[OPTIONS[j]]; // nút chỉ hiện chấm + giá, cột 1/2/3 = Close/Good/Deep
      console.log(`  ${name} ${b.text} → ${b.copy_text.text}  ${valid ? '✓' : `✗ ${cmd?.error ?? 'không phải lệnh'}`}`);
    });
  }
  return ok;
}

async function main() {
  if (!mode) {
    console.log('Dùng: node src/advisor/run.js --selftest | --check [--tf 60] [--spread 0.2] [--tpr 2] [--exp 240] | --print [--at <ISO>]');
    console.log('Đề xuất trong tin M15 đã chạy sẵn trong bot chính (npm start).');
    return finish(1);
  }
  if (mode === 'selftest') return finish(selftest() ? 0 : 1);
  if (mode === 'check') {
    await check();
    return finish(0);
  }
  return finish((await print()) ? 0 : 1);
}

main().catch((err) => {
  console.error('[advisor]', [err?.code, err?.message ?? err].filter(Boolean).join(' '));
  finish(1);
});
