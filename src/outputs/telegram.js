import { Bot } from 'grammy';
import { autoRetry } from '@grammyjs/auto-retry';
import { TELEGRAM_BOT_TOKEN, DEFAULT_RISK_USD } from '../config.js';
import { getTpR } from '../settings.js';
import { round } from '../utils.js';

if (!TELEGRAM_BOT_TOKEN) {
  throw new Error('Thiếu TELEGRAM_BOT_TOKEN trong .env');
}

export const bot = new Bot(TELEGRAM_BOT_TOKEN);
bot.api.config.use(autoRetry({ maxRetryAttempts: 3, maxDelaySeconds: 10 }));

// TP = entry đầu ± TP_R × khoảng cách tới SL (TP_R đổi được bằng /tpr)
const tpFrom = (side, entry, sl) => {
  const k = getTpR();
  return round(side === 'BUY' ? entry + k * (entry - sl) : entry - k * (sl - entry));
};

// Chuỗi copy đúng cú pháp lệnh bot (xem src/bridge/command.js)
const orderText = (side, entries, sl) =>
  `${side} ${entries.join('-')} SL ${sl} TP ${tpFrom(side, entries[0], sl)} R${DEFAULT_RISK_USD}`;

// Nút copy lệnh từ các mức ATR (r: close/high/low + lower/upper0382…2000).
// Nhánh này không còn tín hiệu M15 nên chưa có nơi gọi; giữ lại để dùng với /tpr.
export function buildKeyboard(r) {
  const copy = (label, value) => ({
    text: label,
    copy_text: { text: value },
  });
  const stopBuy  = Math.min(r.lower1000, r.low);
  const stopSell = Math.max(r.upper1000, r.high);

  return {
    inline_keyboard: [
      [
        copy('🟢⚡ Close', orderText('BUY', [r.close], stopBuy)),
        copy('✨ Good', orderText('BUY', [r.lower0382], stopBuy)),
        copy('⚠️ Deep', orderText('BUY', [r.lower0786, r.lower1000], r.lower2000)),
      ],
      [
        copy('🔴⚡ Close', orderText('SELL', [r.close], stopSell)),
        copy('✨ Good', orderText('SELL', [r.upper0382], stopSell)),
        copy('⚠️ Deep', orderText('SELL', [r.upper0786, r.upper1000], r.upper2000)),
      ],
    ],
  };
}
