import { FORECAST_HOURS } from '../config.js';
import { getTpR } from '../settings.js';
import { VN_TZ, pad2, zonedParts } from '../time.js';
import { OPTIONS, OPTION_NAME, SIDES, orderPlans, orderText } from '../orders.js';
import { priceRun } from '../forecast.js';
import { touchedLevels } from '../indicators/levels.js';

// Dựng chữ và bàn phím của tin M15 cho nến vừa đóng r (kết quả analyzeClosedCandle). Chỉ dựng, gửi ở outputs/telegram.js

const STATE_LABEL = {
  UP_STRONG: 'Mua mạnh',
  UP_WEAK: 'Mua yếu',
  DOWN_WEAK: 'Bán yếu',
  DOWN_STRONG: 'Bán mạnh',
};
const SIGNAL_LABEL = { BUY: '🟢 BUY', SELL: '🔴 SELL' };
const SIDE_ICON = { BUY: '🟢', SELL: '🔴' }; // chấm tín hiệu trên nút giá
const label = (map, k) => map[k] ?? '⚪ N/A';

// Đổi trạng thái MACD theo mode: 'color' = đổi 1 trong 4 màu, 'signal' = đổi BUY <-> SELL (session.js dùng để bật chuông)
export const stateChanged = (r, mode) => (mode === 'signal' ? r.signalChanged : r.macdChanged);

// Số tín hiệu của nến vừa đóng (0–3): đổi trạng thái MACD, CISD, RSI quạt mở. Chạm mức PDH/PDL/NYH/NYL không tính.
// > 0 thì tin có ⭐️ và session.js forward tin sang FORWARD_CHAT_ID
export const signalCount = (r, mode) => [stateChanged(r, mode), r.cisd, r.rsiFan].filter(Boolean).length;
const keycap = (n) => `${n}\uFE0F\u20E3`; // 2 => 2️⃣

// Dòng đầu tin sau phần sao: "tín hiệu | trạng thái"
// color: giữ => "🔴 SELL | Mua yếu – nến thứ 3" (số nến liên tiếp cùng màu), đổi => "🔴 SELL | Mua mạnh ➜ <b>Mua yếu</b>"
function statusText(r, mode) {
  const signal = label(SIGNAL_LABEL, r.macdSignal);
  const state = label(STATE_LABEL, r.macdState);
  if (mode === 'signal') {
    return r.signalChanged
      ? `<b>${signal}</b> | đổi từ ${label(SIGNAL_LABEL, r.macdPrevSignal)} · ${state}`
      : `${signal} | nến thứ ${r.signalStreak} · ${state}`;
  }
  return r.macdChanged
    ? `${signal} | ${label(STATE_LABEL, r.macdPrevState)} ➜ <b>${state}</b>`
    : `${signal} | ${state} – nến thứ ${r.colorStreak}`;
}

// Các dòng giữa tin (CISD, RSI, chạm mức, dự đoán) không có emoji, chỉ dòng đầu và dòng 🕯️ cuối có

// Dòng CISD, chỉ có khi nến vừa đóng tạo CISD (xem indicators/cisd.js)
function cisdLine(r) {
  if (!r.cisd) return null;
  return r.cisd === 'BUY'
    ? `#CISD <b>TĂNG</b>: đóng trên <code>${r.cisdLevel}</code>`
    : `#CISD <b>GIẢM</b>: đóng dưới <code>${r.cisdLevel}</code>`;
}

// Dòng RSI quạt mở, chỉ có ở nến quạt đầu tiên sau khi RSI cắt qua cả EMA lẫn WMA (xem indicators/rsi.js)
function rsiLine(r) {
  if (!r.rsiFan) return null;
  return `#RSI <b>${r.rsiFan === 'BUY' ? 'TĂNG' : 'GIẢM'}</b>: ${r.rsi}`;
}

// Mức thanh khoản phiên D1 trước (PDH/NYH/NYL/PDL, xem indicators/levels.js) mà High–Low nến vừa đóng chạm tới,
// mỗi mức 1 dòng từ cao xuống thấp: nến đóng trên hay dưới mức. Không chạm mức nào => không có dòng
const CLOSE_SIDE = { above: 'đóng trên', below: 'đóng dưới', at: 'đóng đúng mức' };
const levelLines = (r) =>
  touchedLevels(r).map((t) => `Chạm ${t.names.join('/')} <code>${t.level}</code>: ${CLOSE_SIDE[t.side]}`);

// Chiều kèo của tin có ⭐️: theo CISD, không có thì theo RSI quạt mở, không có nữa thì theo MACD
const signalSide = (r) => r.cisd ?? r.rsiFan ?? r.macdSignal;

// Dự đoán giá đi thêm từ mỗi entry theo chiều kèo (xem forecast.js), chỉ gọi cho tin có ⭐️. "Close 8–18":
// một nửa số kèo đi được ít nhất 8 giá trước khi chạm SL, 1 trong 4 kèo đi được 18 giá. Thiếu dữ liệu => không có dòng
function forecastLines(r) {
  const side = signalSide(r);
  const run = priceRun(r, side);
  if (!run) return [];
  const columns = OPTIONS.map((o) => `${OPTION_NAME[o]} ${run[o].map(Math.round).join('–')}`);
  return [`Dự đoán ${side} ${FORECAST_HOURS}h, giá đi thêm:`, columns.join(' · ')];
}

// Tag giờ gửi tin (giờ VN), vd #T0715 #D09122026
function timeTags() {
  const p = zonedParts(Date.now(), VN_TZ);
  return `#T${pad2(p.hour)}${pad2(p.minute)} #D${pad2(p.day)}${pad2(p.month)}${p.year}`;
}

// ===== Bàn phím: hàng nhãn và 6 nút copy (lệnh dựng ở src/orders.js) =====
// Nút nhãn cột: Close copy giá đóng. Good / Deep copy "SL <giá>" với SL của lệnh Deep BUY / Deep SELL,
// dán vào bot = dời SL mọi lệnh vàng đang mở (EA bỏ qua lệnh mà mức này nằm sai phía so với giá hiện tại)
const LABEL_COPY = {
  C: (r) => String(r.close),
  G: (r, plans) => `SL ${plans.BUY.D.sl}`,
  D: (r, plans) => `SL ${plans.SELL.D.sl}`,
};

// Dòng cuối: độ lớn nến vừa đóng (High − Low) theo ATR, ATR (làm tròn 1 chữ số chỉ để hiển thị) và tag giờ gửi
const fixed1 = (v) => (Number.isFinite(v) ? v.toFixed(1) : '–');
const candleLine = (r) => `🕯️${fixed1(r.rangeATR2)}x_ATR(${fixed1(r.atr)}) ${timeTags()}`;

// Dòng đầu: "N️⃣⭐️ " (N = số tín hiệu, không có tín hiệu thì bỏ) + "tín hiệu | trạng thái"
export function formatMessage0(r, { mode = 'color' } = {}) {
  const n = signalCount(r, mode);
  return [
    `${n > 0 ? `${keycap(n)}⭐️ ` : ''}${statusText(r, mode)}`,
    cisdLine(r),
    rsiLine(r),
    ...levelLines(r),
    ...(n > 0 ? forecastLines(r) : []),
    '',
    candleLine(r),
  ]
    .filter((line) => line !== null) // giữ dòng trống '' làm ngăn cách
    .join('\n');
}

// Bàn phím dưới tin, cùng lưới nên nhãn luôn thẳng cột:
// - hàng nhãn Close / Good / Deep: bấm copy giá đóng / SL của lệnh Deep BUY / SL của lệnh Deep SELL (LABEL_COPY);
// - 2 hàng nút copy lệnh, chữ trên nút là chấm 🟢 (BUY) hoặc 🔴 (SELL) rồi entry đầu làm tròn tới số nguyên.
// Chuỗi copy lệnh giữ giá đầy đủ, đúng cú pháp lệnh bot (src/orders.js, TP_R đổi bằng /tpr).
export function buildKeyboard(r) {
  const plans = orderPlans(r, getTpR());
  return {
    inline_keyboard: [
      OPTIONS.map((o) => ({ text: OPTION_NAME[o], copy_text: { text: LABEL_COPY[o](r, plans) } })),
      ...SIDES.map((side) =>
        OPTIONS.map((o) => ({
          text: `${SIDE_ICON[side]} ${Math.round(plans[side][o].entries[0])}`, // chữ trên nút: số nguyên; copy giữ giá đầy đủ
          copy_text: { text: orderText(plans[side][o]) },
        })),
      ),
    ],
  };
}
