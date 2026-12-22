import { Bot } from 'grammy';
import { autoRetry } from '@grammyjs/auto-retry';
import { TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, TELEGRAM_OWNER_ID } from '../config.js';

// Bot Telegram dùng chung và các hàm gửi tin. Nội dung tin M15 dựng ở outputs/signal.js

if (!TELEGRAM_BOT_TOKEN) {
  throw new Error('Thiếu TELEGRAM_BOT_TOKEN trong .env');
}

export const bot = new Bot(TELEGRAM_BOT_TOKEN);
bot.api.config.use(autoRetry({ maxRetryAttempts: 3, maxDelaySeconds: 10 }));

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
