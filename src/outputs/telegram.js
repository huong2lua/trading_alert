import { Bot } from 'grammy';
import { autoRetry } from '@grammyjs/auto-retry';
import { TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID } from '../config.js';
import { getTpR } from '../settings.js';
import { VN_TZ, pad2, zonedParts } from '../time.js';
import { OPTIONS, SIDES, orderPlans, orderText } from '../orders.js';
import { LEVEL_KEYS } from '../indicators/atr.js';
import { touchedLevels } from '../indicators/levels.js';

if (!TELEGRAM_BOT_TOKEN) {
  throw new Error('Thiếu TELEGRAM_BOT_TOKEN trong .env');
}

export const bot = new Bot(TELEGRAM_BOT_TOKEN);
bot.api.config.use(autoRetry({ maxRetryAttempts: 3, maxDelaySeconds: 10 }));

const STATE_LABEL = {
  UP_STRONG: 'Mua mạnh',
  UP_WEAK: 'Mua yếu',
  DOWN_WEAK: 'Bán yếu',
  DOWN_STRONG: 'Bán mạnh',
};
const SIGNAL_LABEL = { BUY: '🟢 BUY', SELL: '🔴 SELL' };
const label = (map, k) => map[k] ?? '⚪ N/A';

// Dòng đầu tin: khác nhau giữa đổi / không đổi trạng thái
// mode: 'color' | 'signal'
// Trả về [trạng thái ngắn đặt cạnh tag, dòng chi tiết "tín hiệu | trạng thái" bên dưới]
function headerParts(r, mode) {
  const signal = label(SIGNAL_LABEL, r.macdSignal);
  const state = label(STATE_LABEL, r.macdState);
  if (mode === 'signal') {
    return r.signalChanged
      ? ['🔄 <b>ĐỔI TÍN HIỆU</b>', `<b>${signal}</b> | đổi từ ${label(SIGNAL_LABEL, r.macdPrevSignal)} · ${state}`]
      : ['⏸️ Giữ', `${signal} | nến thứ ${r.signalStreak} · ${state}`];
  }
  return r.macdChanged
    ? ['🔄 <b>ĐỔI MÀU</b>', `${signal} | ${label(STATE_LABEL, r.macdPrevState)} ➜ <b>${state}</b>`]
    : ['⏸️ Giữ', `${signal} | ${state} – nến thứ ${r.colorStreak}`];
}

// Dòng CISD, chỉ có khi nến vừa đóng tạo CISD (xem indicators/cisd.js)
function cisdLine(r) {
  if (!r.cisd) return null;
  return r.cisd === 'BUY'
    ? `🔃 #CISD 🟢 <b>TĂNG</b>: đóng trên <code>${r.cisdLevel}</code>`
    : `🔃 #CISD 🔴 <b>GIẢM</b>: đóng dưới <code>${r.cisdLevel}</code>`;
}

// Mức thanh khoản phiên D1 trước (PDH/NYH/NYL/PDL, xem indicators/levels.js) mà High–Low nến vừa đóng chạm tới,
// mỗi mức 1 dòng từ cao xuống thấp: nến đóng trên hay dưới mức. Không chạm mức nào => không có dòng
const CLOSE_SIDE = { above: 'đóng trên', below: 'đóng dưới', at: 'đóng đúng mức' };
const levelLines = (r) =>
  touchedLevels(r).map((t) => `💧 Chạm ${t.names.join('/')} <code>${t.level}</code>: ${CLOSE_SIDE[t.side]}`);

// Tag giờ gửi tin (giờ VN), vd #T0715 #D09122026
function timeTags() {
  const p = zonedParts(Date.now(), VN_TZ);
  return `#T${pad2(p.hour)}${pad2(p.minute)} #D${pad2(p.day)}${pad2(p.month)}${p.year}`;
}

// ===== Mục đề xuất (src/advisor) và 6 nút copy (lệnh dựng ở src/orders.js) =====
const SIDE_ICON = { BUY: '🟢', SELL: '🔴' }; // chấm trên nút giá
const OPT_NAME = { C: 'Close', G: 'Good', D: 'Deep' };
// 6 mức close ∓ m·ATR (indicators/atr.js) cho 1 chiều, đúng dạng dòng thông số cuối tin cũ: "buy: … - … - …"
const levelLine = (r, name, prefix) => `${name}: ${LEVEL_KEYS.map((k) => r[prefix + k]).join(' - ')}`;
// Nút nhãn cột: bấm copy thông tin nến vừa đóng
const LABEL_COPY = {
  C: (r) => String(r.close), // giá đóng
  G: (r) => `${levelLine(r, 'buy', 'lower')}\n${levelLine(r, 'sell', 'upper')}`, // 6 mức ATR 2 chiều, 2 dòng (~140 ký tự, Telegram cho tối đa 256)
  D: (r) => `High: ${r.high}, Low: ${r.low}`,
};
const WAIT_REASON = { X: 'MACD ngược xu hướng D1', N: 'D1 đi ngang' }; // nhóm của chiều MACD, xem advisor/advice.js

const signed = (x) => {
  const v = Number(x.toFixed(2));
  return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2);
};

// Mục ĐỀ XUẤT, chỉ có chữ, không emoji (advice từ getAdvice trong src/advisor/index.js); không có advice => bỏ cả mục
function adviceLines(a, r) {
  if (!a) return [];
  const L = [];
  if (a.pick) {
    const { side, opt } = a.pick;
    const entry = orderPlans(r, getTpR())[side][opt].entries[0]; // cùng entry với nút copy
    L.push(`<b>ĐỀ XUẤT: ${side} ${OPT_NAME[opt]}</b> <code>${entry}</code>`);
  } else if (WAIT_REASON[a.group]) L.push(`<b>ĐỀ XUẤT: CHỜ</b> – ${WAIT_REASON[a.group]}`);
  else L.push('<b>ĐỀ XUẤT:</b> chưa đủ dữ liệu (D1/MACD)');

  // EV trên lịch sử của 3 nút trong đúng nhóm hiện tại (xem src/advisor/README.md),
  // thứ tự Close / Good / Deep = thứ tự 3 cột nút
  const g = a.groupStats;
  if (g?.days > 0) {
    const ev = (o) => (Number.isFinite(g[o]?.ev) ? `${signed(g[o].ev)}R` : '–');
    L.push(`${g.days} phiên: ${OPTIONS.map(ev).join(' / ')}`);
  }
  return L;
}

// ATR và độ lớn nến vừa đóng (High − Low) tính theo ATR
const candleLine = (r) => `Nến: ${r.rangeATR2 ?? '–'} x.ATR(${r.atr})`;

// advice: kết quả getAdvice (src/advisor/index.js), null => không có mục đề xuất
export function formatMessage0(r, { mode = 'color', advice = null } = {}) {
  const [status, detail] = headerParts(r, mode);
  const adv = adviceLines(advice, r);
  return [
    `${timeTags()} ${status}`,
    detail,
    cisdLine(r),
    ...levelLines(r),
    '',
    ...adv,
    candleLine(r),
  ]
    .filter((line) => line !== null) // giữ dòng trống '' làm ngăn cách
    .join('\n');
}

export async function sendTelegram(text, { chatId = TELEGRAM_CHAT_ID, replyMarkup, silent = false } = {}) {
  try {
    return await bot.api.sendMessage(chatId, text, {
      parse_mode: 'HTML',
      reply_markup: replyMarkup,
      disable_notification: silent,
    });
  } catch (err) {
    // Không để lỗi Telegram làm sập phiên TradingView
    console.error('Gửi Telegram thất bại:', err.message);
    return null;
  }
}

// Forward 1 tin đã gửi sang kênh khác; lỗi chỉ log, không ném ra
export async function forwardTelegram(fromChatId, messageId, toChatId) {
  try {
    return await bot.api.forwardMessage(toChatId, fromChatId, messageId);
  } catch (err) {
    console.error('Forward Telegram thất bại:', err.message);
    return null;
  }
}

// Bàn phím dưới tin, cùng lưới nên nhãn luôn thẳng cột:
// - hàng nhãn Close / Good / Deep: bấm copy giá đóng / 6 mức ATR 2 chiều / High, Low của nến vừa đóng (LABEL_COPY);
// - 2 hàng nút copy lệnh, chữ trên nút là chấm 🟢 (BUY) hoặc 🔴 (SELL) rồi entry đầu làm tròn tới số nguyên.
// Chuỗi copy lệnh giữ giá đầy đủ, đúng cú pháp lệnh bot (src/orders.js, TP_R đổi bằng /tpr).
export function buildKeyboard(r) {
  const plans = orderPlans(r, getTpR());
  return {
    inline_keyboard: [
      OPTIONS.map((o) => ({ text: OPT_NAME[o], copy_text: { text: LABEL_COPY[o](r) } })),
      ...SIDES.map((side) =>
        OPTIONS.map((o) => ({
          text: `${SIDE_ICON[side]} ${Math.round(plans[side][o].entries[0])}`, // chữ trên nút: số nguyên; copy giữ giá đầy đủ
          copy_text: { text: orderText(plans[side][o]) },
        })),
      ),
    ],
  };
}
