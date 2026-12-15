import { Bot } from 'grammy';
import { autoRetry } from '@grammyjs/auto-retry';
import { TELEGRAM_BOT_TOKEN } from '../config.js';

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
