import { bot } from './outputs/telegram.js';
import { eventsToday, eventsThisWeek } from './calendar/queries.js';
import { todayMessage, weekMessage, esc } from './calendar/format.js';
import { TELEGRAM_OWNER_ID, BRIDGE_SYMBOLS } from './config.js';
import { parseCommand, toEaLines, describe, orderKeyboard } from './bridge/command.js';
import { broadcast, listClients, log } from './bridge/tcp.js';
import { getLiquidityLevels, formatLiqMessage } from './liquidity.js';
import { getTpR, setTpR, getExpMin, setExpMin } from './settings.js';
import { rangeNow } from './range/scheduler.js';

const handler = (build) => async (ctx) => {
  try {
    await ctx.reply(await build(), { parse_mode: 'HTML' });
  } catch (err) {
    console.error('Lệnh bot lỗi:', err.message);
    await ctx.reply('Chưa lấy được lịch ForexFactory, thử lại sau vài phút nhé.').catch(() => {});
  }
};

bot.command('today', handler(async () => todayMessage(await eventsToday())));
bot.command('week', handler(async () => weekMessage(await eventsThisWeek())));

// High/Low hôm qua, phiên NY hôm qua, tuần trước (bấm số để copy)
bot.command('liq', async (ctx) => {
  try {
    await ctx.reply(formatLiqMessage(await getLiquidityLevels()), { parse_mode: 'HTML' });
  } catch (err) {
    console.error('Lệnh /liq lỗi:', err.message);
    await ctx.reply('Chưa lấy được dữ liệu TradingView, thử lại sau nhé.').catch(() => {});
  }
});

// Biên độ ngày dự kiến của vàng (P25–P90, mốc Đỉnh/Đáy)
bot.command('range', async (ctx) => {
  await ctx.reply(await rangeNow(), { parse_mode: 'HTML' }).catch((err) => console.error('Lệnh /range lỗi:', err.message));
});

// ===== Bridge MT5: chỉ chủ bot, chỉ chat riêng =====
const isOwner = (ctx) => ctx.chat?.type === 'private' && TELEGRAM_OWNER_ID && ctx.from?.id === TELEGRAM_OWNER_ID;

const HELP = [
  'Cú pháp lệnh gửi EA:',
  '<code>BUY 4152.35 SL 4146.15 TP 4164.75 R25</code>',
  '<code>SELL 4155.45-4156.5 SL 4161.65 TP 4143.05 R25</code> (2 entry, chia đôi R)',
  '<code>BUY 4152.35 SL 4146.15 TP 4164.75 R25 EXP60</code> (LIMIT hết hạn sau 60 phút, EXP0 = GTC; không ghi = mặc định /exp)',
  '<code>SL 4146.15</code> · <code>TP 4164.75</code> · <code>BE</code> · <code>CANCEL</code>',
  '<code>CLOSE</code> · <code>CLOSE BUY</code> · <code>CLOSE SELL</code> (đóng lệnh đang mở)',
  `Cặp khác vàng: thêm tiền tố, vd <code>BTC BUY 95000 SL 94200 R25</code> · <code>EU SL 1.0830</code> · <code>BTC CLOSE</code> (${Object.keys(BRIDGE_SYMBOLS).join(', ')})`,
  'Gửi riêng 1 MT5: thêm <code>@id</code> cuối lệnh, vd <code>BUY 4146 SL 4140 R25 @B</code> (id = EA_ID hoặc số tài khoản, không ghi = mọi EA)',
  '/ea: xem EA đang kết nối · /exp: xem/đổi expired lệnh',
].join('\n');

bot.command('ea', async (ctx) => {
  if (!isOwner(ctx)) return;
  const list = listClients();
  await ctx.reply(list.length ? `🖥 EA đang kết nối:\n${list.map((s) => `• ${esc(s)}`).join('\n')}` : 'Không có EA nào đang kết nối.', {
    parse_mode: 'HTML',
  });
});

// /tpr: xem TP_R; /tpr 2.5: đổi TP_R (chỉ chủ bot)
bot.command('tpr', async (ctx) => {
  if (!TELEGRAM_OWNER_ID || ctx.from?.id !== TELEGRAM_OWNER_ID) return;
  const arg = String(ctx.match ?? '').trim().replace(',', '.');
  try {
    if (!arg) return void (await ctx.reply(`🎯 TP_R hiện tại: <code>${getTpR()}</code>\nĐổi: <code>/tpr 2.5</code>`, { parse_mode: 'HTML' }));
    const old = getTpR();
    const v = setTpR(Number(arg));
    await ctx.reply(`✅ Đã đổi TP_R: ${old} ➜ <b>${v}</b>`, { parse_mode: 'HTML' });
  } catch (err) {
    await ctx.reply(`⚠️ ${esc(err.message)}`, { parse_mode: 'HTML' }).catch(() => {});
  }
});

// /exp: xem thời hạn LIMIT mặc định; /exp 90: đổi; /exp 0: GTC (chỉ chủ bot)
const expText = (v) => (v > 0 ? `${v} phút` : 'GTC (không hết hạn)');

bot.command('exp', async (ctx) => {
  if (!TELEGRAM_OWNER_ID || ctx.from?.id !== TELEGRAM_OWNER_ID) return;
  const arg = String(ctx.match ?? '').trim();
  try {
    if (!arg) {
      return void (await ctx.reply(
        `⏳ Thời hạn LIMIT mặc định: <code>${expText(getExpMin())}</code>\nĐổi: <code>/exp 90</code> · GTC: <code>/exp 0</code>`,
        { parse_mode: 'HTML' },
      ));
    }
    const old = getExpMin();
    const v = setExpMin(/^\d+$/.test(arg) ? Number(arg) : NaN);
    await ctx.reply(`✅ Đã đổi thời hạn LIMIT mặc định: ${expText(old)} ➜ <b>${expText(v)}</b>`, { parse_mode: 'HTML' });
  } catch (err) {
    await ctx.reply(`⚠️ ${esc(err.message)}`, { parse_mode: 'HTML' }).catch(() => {});
  }
});

// Đăng ký sau các command để /today, /week, /ea không bị nuốt
bot.on('message:text', async (ctx) => {
  if (!isOwner(ctx)) return;
  const text = ctx.message.text;
  if (text.startsWith('/')) return;

  try {
    const cmd = parseCommand(text);
    if (!cmd) return void (await ctx.reply(HELP, { parse_mode: 'HTML' }));
    if (cmd.error) return void (await ctx.reply(`⚠️ ${esc(cmd.error)}\nLệnh KHÔNG được gửi.`, { parse_mode: 'HTML' }));

    const lines = toEaLines(cmd);
    const sent = broadcast(lines, cmd.target ?? null);
    log(`${describe(cmd)} -> ${sent} EA`, JSON.stringify(lines));

    await ctx.reply(
      sent > 0
        ? `✅ ${esc(describe(cmd))} → ${sent} EA`
        : cmd.target
          ? `Không có EA nào có id <b>@${esc(cmd.target)}</b> đang kết nối.`
          : 'Không có EA nào đang kết nối.',
      {
        parse_mode: 'HTML',
        reply_parameters: { message_id: ctx.message.message_id },
        // lệnh vào: kèm nút copy entry / TP / mức R / SL (hiện cả khi 0 EA để vào tay)
        reply_markup: cmd.kind === 'order' ? orderKeyboard(cmd) : undefined,
      },
    );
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
