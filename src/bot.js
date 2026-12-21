import { bot } from './outputs/telegram.js';
import { getFFEvents } from './calendar/store.js';
import { todayMessage, weekMessage, esc, hhmm } from './calendar/format.js';
import { TELEGRAM_OWNER_ID, BRIDGE_SYMBOLS, TRADE_MAX_AGE_SEC } from './config.js';
import { parseCommand, describe, describeLine, orderKeyboard } from './bridge/command.js';
import { listClients } from './bridge/tcp.js';
import { sendToEas } from './bridge/dispatch.js';
import { getLiquidityLevels, formatLiqMessage } from './liquidity.js';
import { getTpR, setTpR, getExpMin, setExpMin, getAutoBeMin, setAutoBeMin } from './settings.js';
import { cancelAutoBe, oldEas } from './bridge/autobe.js';
import { rangeNow } from './range/scheduler.js';
import { cisdCommand } from './autotrade.js';
import { slWarning } from './slwarn.js';
import { scheduleBe, cancelBe } from './bridge/bedelay.js';

const HTML = { parse_mode: 'HTML' };

// Lệnh tải dữ liệu (có thể mất 15–30 s): chạy nền, KHÔNG await. grammY xử lý update tuần tự,
// await ở đây thì lệnh trade gửi ngay sau đó phải chờ lệnh này xong.
const slow = (logPrefix, build, failText) => (ctx) => {
  (async () => {
    try {
      await ctx.reply(await build(), HTML);
    } catch (err) {
      console.error(logPrefix, err.message);
      if (failText) await ctx.reply(failText).catch(() => {});
    }
  })();
};

const FF_FAIL = 'Chưa lấy được lịch ForexFactory, thử lại sau vài phút nhé.';
bot.command('today', slow('Lệnh bot lỗi:', async () => todayMessage(await getFFEvents()), FF_FAIL));
bot.command('week', slow('Lệnh bot lỗi:', async () => weekMessage(await getFFEvents()), FF_FAIL));

// High/Low hôm qua, phiên NY hôm qua, tuần trước (bấm số để copy)
bot.command('liq', slow('Lệnh /liq lỗi:', async () => formatLiqMessage(await getLiquidityLevels()), 'Chưa lấy được dữ liệu TradingView, thử lại sau nhé.'));

// Biên độ ngày dự kiến của vàng (P25–P90, mốc Đỉnh/Đáy); rangeNow không throw
bot.command('range', slow('Lệnh /range lỗi:', rangeNow));

// ===== Bridge MT5: chỉ chủ bot, chỉ chat riêng =====
const isOwner = (ctx) => ctx.chat?.type === 'private' && TELEGRAM_OWNER_ID && ctx.from?.id === TELEGRAM_OWNER_ID;

const HELP = [
  'Cú pháp lệnh gửi EA:',
  '<code>BUY 4152.35 SL 4146.15 TP 4164.75 R25</code>',
  '<code>SELL 4155.45-4156.5 SL 4161.65 TP 4143.05 R25</code> (2 entry, chia đôi R)',
  '<code>BUY 4152.35 SL 4146.15 TP 4164.75 R25 EXP60</code> (LIMIT hết hạn sau 60 phút, EXP0 = GTC; không ghi = mặc định /exp)',
  '<code>SL 4146.15</code> · <code>TP 4164.75</code> · <code>BE</code> · <code>CANCEL</code>',
  '<code>BE 30</code> (30 phút sau mới BE, gõ lại thì ghi đè hẹn cũ) · <code>BE OFF</code> (hủy hẹn)',
  '<code>CLOSE</code> · <code>CLOSE BUY</code> · <code>CLOSE SELL</code> (đóng lệnh đang mở)',
  `Cặp khác vàng: thêm tiền tố, vd <code>BTC BUY 95000 SL 94200 R25</code> · <code>EU SL 1.0830</code> · <code>BTC CLOSE</code> · <code>XAG CLOSE</code> (${Object.keys(BRIDGE_SYMBOLS).join(', ')})`,
  'Gửi riêng 1 MT5: thêm <code>@id</code> cuối lệnh, vd <code>BUY 4146 SL 4140 R25 @B</code> (id = EA_ID hoặc số tài khoản, không ghi = mọi EA)',
  '/ea: xem EA đang kết nối · /exp: xem/đổi expired lệnh',
  '/autobe: tự BE mỗi lệnh N phút sau khi khớp, vd <code>/autobe 30</code> · tắt: <code>/autobe off</code>',
  '/cisd: hẹn tự vào lệnh khi có CISD, vd <code>/cisd buy g</code> (gõ <code>/cisd</code> để xem cú pháp)',
].join('\n');

bot.command('ea', async (ctx) => {
  if (!isOwner(ctx)) return;
  const list = listClients().map((c) => `• ${esc(c.label)}${c.autoBe ? '' : ' (bản cũ, chưa tự BE được)'}`);
  await ctx.reply(list.length ? `🖥 EA đang kết nối:\n${list.join('\n')}` : 'Không có EA nào đang kết nối.', HTML);
});

// /cisd: xem / đặt / hủy hẹn tự vào lệnh khi nến vừa đóng tạo CISD (src/autotrade.js), chỉ chat riêng
bot.command('cisd', async (ctx) => {
  if (!isOwner(ctx)) return;
  try {
    await ctx.reply(cisdCommand(ctx.match, ctx.msg?.date), HTML);
  } catch (err) {
    console.error('Lệnh /cisd lỗi:', err.message);
  }
});

// Cài đặt chủ bot đổi được (ở chat nào cũng được): /lệnh = xem, /lệnh <giá trị> = đổi
function settingCommand(name, { parse, get, set, show, changed }) {
  bot.command(name, async (ctx) => {
    if (!TELEGRAM_OWNER_ID || ctx.from?.id !== TELEGRAM_OWNER_ID) return;
    const arg = String(ctx.match ?? '').trim();
    try {
      if (!arg) return void (await ctx.reply(show(get()), HTML));
      const old = get();
      await ctx.reply(changed(old, set(parse(arg))), HTML);
    } catch (err) {
      await ctx.reply(`⚠️ ${esc(err.message)}`, HTML).catch(() => {});
    }
  });
}

// /tpr: xem TP_R; /tpr 2.5: đổi TP_R
settingCommand('tpr', {
  parse: (arg) => Number(arg.replace(',', '.')),
  get: getTpR,
  set: setTpR,
  show: (v) => `🎯 TP_R hiện tại: <code>${v}</code>\nĐổi: <code>/tpr 2.5</code>`,
  changed: (old, v) => `✅ Đã đổi TP_R: ${old} ➜ <b>${v}</b>`,
});

// /exp: xem thời hạn LIMIT mặc định; /exp 90: đổi; /exp 0: GTC
const expText = (v) => (v > 0 ? `${v} phút` : 'GTC (không hết hạn)');
settingCommand('exp', {
  parse: (arg) => (/^\d+$/.test(arg) ? Number(arg) : NaN),
  get: getExpMin,
  set: setExpMin,
  show: (v) => `⏳ Thời hạn LIMIT mặc định: <code>${expText(v)}</code>\nĐổi: <code>/exp 90</code> · GTC: <code>/exp 0</code>`,
  changed: (old, v) => `✅ Đã đổi thời hạn LIMIT mặc định: ${expText(old)} ➜ <b>${expText(v)}</b>`,
});

// /autobe: xem; /autobe 30: EA tự BE mỗi lệnh 30 phút sau khi khớp; /autobe off (hoặc 0): tắt, EA bỏ hẹn đang chờ
const autoBeText = (v) => (v > 0 ? `BE ${v} phút sau khi khớp` : 'Tắt');
const oldEaText = () => {
  const list = oldEas();
  return list.length ? `\n⚠️ EA bản cũ, chưa tự BE được: ${esc(list.join(', '))}` : '';
};
settingCommand('autobe', {
  parse: (arg) => (/^off$/i.test(arg) ? 0 : /^\d+$/.test(arg) ? Number(arg) : NaN),
  get: getAutoBeMin,
  set: setAutoBeMin,
  show: (v) =>
    [
      `🔒 Tự BE: <b>${autoBeText(v)}</b>`,
      'Đủ phút mà lệnh đang lỗ thì chờ có lời rồi mới dời SL. Chỉ dời SL của đúng lệnh đó.',
      'Bật/đổi: <code>/autobe 30</code> · Tắt: <code>/autobe off</code>',
    ].join('\n') + (v > 0 ? oldEaText() : ''),
  changed: (old, v) =>
    v === 0
      ? `✅ Đã tắt tự BE. ${cancelAutoBe()} EA đang kết nối đã bỏ hẹn đang chờ, EA khác sẽ bỏ khi nối lại.`
      : `✅ Tự BE: ${autoBeText(old)} ➜ <b>${autoBeText(v)}</b>\nÁp dụng cho lệnh đặt từ bây giờ, lệnh đã đặt giữ nguyên.${oldEaText()}`,
});

// Đăng ký sau các command để /today, /week, /ea không bị nuốt
bot.on('message:text', async (ctx) => {
  if (!isOwner(ctx)) return;
  const text = ctx.message.text;
  if (text.startsWith('/')) return;
  const replyTo = { reply_parameters: { message_id: ctx.message.message_id } };

  try {
    const cmd = parseCommand(text);
    if (!cmd) return void (await ctx.reply(HELP, HTML));
    if (cmd.error) return void (await ctx.reply(`⚠️ ${esc(cmd.error)}\nLệnh KHÔNG được gửi.`, HTML));

    // Telegram giữ tin tới 24 giờ: bot vừa khởi động lại thì không bắn lệnh gửi từ lúc bot còn tắt
    const age = Math.floor(Date.now() / 1000) - ctx.message.date;
    if (age > TRADE_MAX_AGE_SEC) {
      console.warn(`[BRIDGE] Bỏ lệnh cũ ${age}s: ${describeLine(cmd)}`);
      const at = hhmm(ctx.message.date * 1000);
      return void (await ctx.reply(`⚠️ Lệnh gửi lúc ${at} đã quá cũ (bot vừa khởi động lại) nên KHÔNG gửi EA.`, { ...HTML, ...replyTo }));
    }

    const who = esc(describe({ ...cmd, kind: 'BE', delayMin: undefined }));
    // Hẹn BE: chưa gửi EA, tới giờ bedelay.js tự gửi và báo
    if (cmd.kind === 'BE' && cmd.delayMin) {
      const { dueAt, replaced } = scheduleBe(cmd);
      const over = replaced ? `\n(ghi đè hẹn lúc ${hhmm(replaced)})` : '';
      return void (await ctx.reply(`⏳ Hẹn ${who} sau ${cmd.delayMin}p (lúc ${hhmm(dueAt)})${over}`, { ...HTML, ...replyTo }));
    }
    if (cmd.kind === 'BE_OFF') {
      const old = cancelBe(cmd);
      return void (await ctx.reply(old ? `✅ Đã hủy hẹn ${who} lúc ${hhmm(old)}` : `Không có hẹn ${who} nào đang chờ.`, { ...HTML, ...replyTo }));
    }
    const dropped = cmd.kind === 'BE' ? cancelBe(cmd) : null; // BE ngay => bỏ hẹn cùng cặp + @id

    const sent = sendToEas(cmd);

    const result =
      sent > 0
        ? `✅ ${esc(describe(cmd))} → ${sent} EA`
        : cmd.target
          ? `Không có EA nào có id <b>@${esc(cmd.target)}</b> đang kết nối.`
          : 'Không có EA nào đang kết nối.';
    const warn = slWarning(cmd); // lệnh Close/Good có SL ngắn: chỉ nhắc, lệnh đã gửi
    const extra = [warn, dropped ? `(đã bỏ hẹn BE lúc ${hhmm(dropped)})` : null].filter(Boolean);

    await ctx.reply(
      [result, ...extra].join('\n'),
      {
        ...HTML,
        ...replyTo,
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
      { command: 'cisd', description: 'Hẹn tự vào lệnh khi có CISD' },
      { command: 'autobe', description: 'Tự BE N phút sau khi khớp' },
      { command: 'ea', description: 'EA MT5 đang kết nối' },
    ])
    .catch((err) => console.error('setMyCommands lỗi:', err.message));

  if (!TELEGRAM_OWNER_ID) console.warn('[BRIDGE] Thiếu TELEGRAM_OWNER_ID, bot sẽ bỏ qua mọi lệnh trade');

  bot
    .start({ onStart: (me) => console.log(`Bot @${me.username} đang nhận lệnh`) })
    .catch((err) => console.error('Bot dừng:', err.message));
}
