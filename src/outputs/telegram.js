import { Bot } from 'grammy';
import { autoRetry } from '@grammyjs/auto-retry';
import { TELEGRAM_BOT_TOKEN, TELEGRAM_OWNER_ID } from '../config.js';

if (!TELEGRAM_BOT_TOKEN) {
  throw new Error('Thiếu TELEGRAM_BOT_TOKEN trong .env');
}

export const bot = new Bot(TELEGRAM_BOT_TOKEN);
bot.api.config.use(autoRetry({ maxRetryAttempts: 3, maxDelaySeconds: 10 }));

// Gửi tin HTML; lỗi chỉ log, trả null (không làm hỏng vòng lấy nến hay xử lý hẹn)
export async function sendTelegram(text, { chatId, replyMarkup, silent = false } = {}) {
  try {
    return await bot.api.sendMessage(chatId, text, {
      parse_mode: 'HTML',
      reply_markup: replyMarkup,
      disable_notification: silent,
    });
  } catch (err) {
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
