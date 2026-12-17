import { Bot } from 'grammy';
import { autoRetry } from '@grammyjs/auto-retry';
import { TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, TELEGRAM_OWNER_ID } from '../config.js';
import { getTpR } from '../settings.js';
import { VN_TZ, pad2, zonedParts } from '../time.js';
import { OPTIONS, OPTION_NAME, SIDES, orderPlans, orderText } from '../orders.js';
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
const SIDE_ICON = { BUY: '🟢', SELL: '🔴' }; // chấm tín hiệu trên nút giá
const label = (map, k) => map[k] ?? '⚪ N/A';

// Đổi trạng thái MACD theo mode: 'color' = đổi 1 trong 4 màu, 'signal' = đổi BUY <-> SELL (giống session.js)
const stateChanged = (r, mode) => (mode === 'signal' ? r.signalChanged : r.macdChanged);

// Số tín hiệu của nến vừa đóng (0–3): đổi trạng thái MACD, CISD, RSI quạt mở. Chạm mức PDH/PDL/NYH/NYL không tính.
// > 0 đúng khi session.js forward tin sang FORWARD_CHAT_ID
const signalCount = (r, mode) => [stateChanged(r, mode), r.cisd, r.rsiFan].filter(Boolean).length;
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

// Các dòng giữa tin (CISD, RSI, chạm mức) không có emoji, chỉ dòng đầu và dòng 🕯️ cuối có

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

// Tag giờ gửi tin (giờ VN), vd #T0715 #D09122026
function timeTags() {
  const p = zonedParts(Date.now(), VN_TZ);
  return `#T${pad2(p.hour)}${pad2(p.minute)} #D${pad2(p.day)}${pad2(p.month)}${p.year}`;
}

// ===== Bàn phím: hàng nhãn và 6 nút copy (lệnh dựng ở src/orders.js) =====
// 6 mức close ∓ m·ATR (indicators/atr.js) cho 1 chiều, đúng dạng dòng thông số cuối tin cũ: "buy: … - … - …"
const levelLine = (r, name, prefix) => `${name}: ${LEVEL_KEYS.map((k) => r[prefix + k]).join(' - ')}`;
// Nút nhãn cột: bấm copy thông tin nến vừa đóng
const LABEL_COPY = {
  C: (r) => String(r.close), // giá đóng
  G: (r) => `${levelLine(r, 'buy', 'lower')}\n${levelLine(r, 'sell', 'upper')}`, // 6 mức ATR 2 chiều, 2 dòng (~140 ký tự, Telegram cho tối đa 256)
  D: (r) => `High: ${r.high}, Low: ${r.low}`,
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
    '',
    candleLine(r),
  ]
    .filter((line) => line !== null) // giữ dòng trống '' làm ngăn cách
    .join('\n');
}

// replyTo: message_id để trả lời (tin gốc đã bị xoá thì vẫn gửi như tin thường)
export async function sendTelegram(text, { chatId = TELEGRAM_CHAT_ID, replyMarkup, silent = false, replyTo } = {}) {
  try {
    return await bot.api.sendMessage(chatId, text, {
      parse_mode: 'HTML',
      reply_markup: replyMarkup,
      disable_notification: silent,
      reply_parameters: replyTo ? { message_id: replyTo, allow_sending_without_reply: true } : undefined,
    });
  } catch (err) {
    // Không để lỗi Telegram làm sập phiên TradingView
    console.error('Gửi Telegram thất bại:', err.message);
    return null;
  }
}

// Tin riêng cho chủ bot (hẹn /cisd, tự BE): 1 hàng đợi chung nên tới đúng thứ tự gọi.
// sendTelegram không throw => chuỗi không bao giờ đứt. Không có TELEGRAM_OWNER_ID thì bỏ
let ownerQueue = Promise.resolve();
export function notifyOwner(text, { replyMarkup, silent = false } = {}) {
  if (!TELEGRAM_OWNER_ID) return;
  ownerQueue = ownerQueue.then(() => sendTelegram(text, { chatId: TELEGRAM_OWNER_ID, replyMarkup, silent }));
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
      OPTIONS.map((o) => ({ text: OPTION_NAME[o], copy_text: { text: LABEL_COPY[o](r) } })),
      ...SIDES.map((side) =>
        OPTIONS.map((o) => ({
          text: `${SIDE_ICON[side]} ${Math.round(plans[side][o].entries[0])}`, // chữ trên nút: số nguyên; copy giữ giá đầy đủ
          copy_text: { text: orderText(plans[side][o]) },
        })),
      ),
    ],
  };
}
