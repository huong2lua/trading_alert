import { bot } from './outputs/telegram.js';
import { hhmm } from './calendar/format.js';
import { TELEGRAM_OWNER_ID, TRADE_MAX_AGE_SEC } from './config.js';
import { parseCommand, describe } from './bridge/command.js';
import { HELP, INFO, SETTINGS, eaText, settingReply, sendTrade, invalidReply } from './commands.js';

// Câu trả lời của các lệnh nằm ở src/commands.js (dùng chung với web vào lệnh); file này chỉ nối chúng vào Telegram
const HTML = { parse_mode: 'HTML' };

// Lệnh tải dữ liệu (có thể mất 15–30 s): chạy nền, KHÔNG await. grammY xử lý update tuần tự,
// await ở đây thì lệnh trade gửi ngay sau đó phải chờ lệnh này xong.
const slow = ({ run, logPrefix, fail }) => (ctx) => {
  (async () => {
    try {
      await ctx.reply(await run(), HTML);
    } catch (err) {
      console.error(logPrefix, err.message);
      if (fail) await ctx.reply(fail).catch(() => {});
    }
  })();
};

// /today, /week: tin USD đỏ · /liq: level thanh khoản · /range: biên độ ngày dự kiến
for (const [name, info] of Object.entries(INFO)) bot.command(name, slow(info));

// ===== Bridge MT5: chỉ chủ bot, chỉ chat riêng =====
const isOwner = (ctx) => ctx.chat?.type === 'private' && TELEGRAM_OWNER_ID && ctx.from?.id === TELEGRAM_OWNER_ID;

bot.command('ea', async (ctx) => {
  if (!isOwner(ctx)) return;
  await ctx.reply(eaText(), HTML);
});

// Cài đặt chủ bot đổi được (ở chat nào cũng được): /tpr, /exp = xem; /tpr 2.5, /exp 90 = đổi
for (const name of Object.keys(SETTINGS)) {
  bot.command(name, async (ctx) => {
    if (!TELEGRAM_OWNER_ID || ctx.from?.id !== TELEGRAM_OWNER_ID) return;
    await ctx.reply(settingReply(name, ctx.match), HTML).catch((err) => console.error(`Lệnh /${name} lỗi:`, err.message));
  });
}

// Đăng ký sau các command để /today, /week, /ea không bị nuốt
bot.on('message:text', async (ctx) => {
  if (!isOwner(ctx)) return;
  const text = ctx.message.text;
  if (text.startsWith('/')) return;
  const replyTo = { reply_parameters: { message_id: ctx.message.message_id } };

  try {
    const cmd = parseCommand(text);
    if (!cmd) return void (await ctx.reply(HELP, HTML));
    if (cmd.error) return void (await ctx.reply(invalidReply(cmd.error), HTML));

    // Telegram giữ tin tới 24 giờ: bot vừa khởi động lại thì không bắn lệnh gửi từ lúc bot còn tắt
    const age = Math.floor(Date.now() / 1000) - ctx.message.date;
    if (age > TRADE_MAX_AGE_SEC) {
      console.warn(`[BRIDGE] Bỏ lệnh cũ ${age}s: ${describe(cmd).replace(/\n/g, ' | ')}`);
      const at = hhmm(new Date(ctx.message.date * 1000));
      return void (await ctx.reply(`⚠️ Lệnh gửi lúc ${at} đã quá cũ (bot vừa khởi động lại) nên KHÔNG gửi EA.`, { ...HTML, ...replyTo }));
    }

    const { html, keyboard } = sendTrade(cmd, 'tg');
    await ctx.reply(html, { ...HTML, ...replyTo, reply_markup: keyboard });
  } catch (err) {
    console.error('Lệnh trade lỗi:', err.message);
  }
});

bot.catch((err) => console.error('Bot error:', err.message));

export function startBot() {
  // hiện menu lệnh trong Telegram
  bot.api
    .setMyCommands([
      { command: 'today', description: 'Tin USD đỏ hôm nay' },
      { command: 'week', description: 'Tin USD đỏ cả tuần' },
      { command: 'liq', description: 'Level thanh khoản' },
      { command: 'range', description: 'Biên độ ngày dự kiến của vàng' },
      { command: 'tpr', description: 'Xem/đổi RR' },
      { command: 'exp', description: 'Xem/đổi expired limit (phút)' },
      { command: 'ea', description: 'EA MT5 đang kết nối' },
    ])
    .catch((err) => console.error('setMyCommands lỗi:', err.message));

  if (!TELEGRAM_OWNER_ID) console.warn('[BRIDGE] Thiếu TELEGRAM_OWNER_ID, bot sẽ bỏ qua mọi lệnh trade');

  bot
    .start({ onStart: (me) => console.log(`Bot @${me.username} đang nhận lệnh`) })
    .catch((err) => console.error('Bot dừng:', err.message));
}
