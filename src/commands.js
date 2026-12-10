import { getFFEvents } from './calendar/store.js';
import { todayMessage, weekMessage, esc } from './calendar/format.js';
import { BRIDGE_SYMBOLS } from './config.js';
import { toEaLines, describe, orderKeyboard } from './bridge/command.js';
import { broadcast, listClients, log } from './bridge/tcp.js';
import { getLiquidityLevels, formatLiqMessage } from './liquidity.js';
import { getTpR, setTpR, getExpMin, setExpMin } from './settings.js';
import { rangeNow } from './range/scheduler.js';

// Phần trả lời lệnh dùng chung cho bot Telegram (src/bot.js) và web vào lệnh (src/web/server.js).
// Mọi câu trả lời là HTML kiểu Telegram (<b>, <i>, <code>, xuống dòng bằng \n).

// Lệnh tra cứu (có thể mất 15–30 s). fail: câu trả lời khi lỗi, null = chỉ log
const FF_FAIL = 'Chưa lấy được lịch ForexFactory, thử lại sau vài phút nhé.';
export const INFO = {
  today: { run: async () => todayMessage(await getFFEvents()), logPrefix: 'Lệnh bot lỗi:', fail: FF_FAIL },
  week: { run: async () => weekMessage(await getFFEvents()), logPrefix: 'Lệnh bot lỗi:', fail: FF_FAIL },
  // High/Low hôm qua, phiên NY hôm qua, tuần trước (bấm số để copy)
  liq: {
    run: async () => formatLiqMessage(await getLiquidityLevels()),
    logPrefix: 'Lệnh /liq lỗi:',
    fail: 'Chưa lấy được dữ liệu TradingView, thử lại sau nhé.',
  },
  // Biên độ ngày dự kiến của vàng (P25–P90, mốc Đỉnh/Đáy); rangeNow không throw
  range: { run: rangeNow, logPrefix: 'Lệnh /range lỗi:', fail: null },
};

export const HELP = [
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

// Lệnh sai cú pháp/sai giá: không gửi EA
export const invalidReply = (error) => `⚠️ ${esc(error)}\nLệnh KHÔNG được gửi.`;

// /ea: EA đang kết nối
export function eaText() {
  const list = listClients();
  return list.length ? `🖥 EA đang kết nối:\n${list.map((s) => `• ${esc(s)}`).join('\n')}` : 'Không có EA nào đang kết nối.';
}

// Cài đặt chủ bot đổi được lúc chạy: /lệnh = xem, /lệnh <giá trị> = đổi (lưu data/settings.json, xem src/settings.js)
const expText = (v) => (v > 0 ? `${v} phút` : 'GTC (không hết hạn)');
export const SETTINGS = {
  // /tpr: xem TP_R; /tpr 2.5: đổi TP_R
  tpr: {
    parse: (arg) => Number(arg.replace(',', '.')),
    get: getTpR,
    set: setTpR,
    show: (v) => `🎯 TP_R hiện tại: <code>${v}</code>\nĐổi: <code>/tpr 2.5</code>`,
    changed: (old, v) => `✅ Đã đổi TP_R: ${old} ➜ <b>${v}</b>`,
  },
  // /exp: xem thời hạn LIMIT mặc định; /exp 90: đổi; /exp 0: GTC
  exp: {
    parse: (arg) => (/^\d+$/.test(arg) ? Number(arg) : NaN),
    get: getExpMin,
    set: setExpMin,
    show: (v) => `⏳ Thời hạn LIMIT mặc định: <code>${expText(v)}</code>\nĐổi: <code>/exp 90</code> · GTC: <code>/exp 0</code>`,
    changed: (old, v) => `✅ Đã đổi thời hạn LIMIT mặc định: ${expText(old)} ➜ <b>${expText(v)}</b>`,
  },
};

// Trả lời 1 lệnh cài đặt; giá trị sai => "⚠️ lỗi", không throw
export function settingReply(name, arg) {
  const s = SETTINGS[name];
  const value = String(arg ?? '').trim();
  try {
    if (!value) return s.show(s.get());
    const old = s.get();
    return s.changed(old, s.set(s.parse(value)));
  } catch (err) {
    return `⚠️ ${esc(err.message)}`;
  }
}

/**
 * Gửi lệnh trade đã qua parseCommand (không lỗi) tới EA. source: 'tg' | 'web', chỉ để log.
 * Trả { sent, html, keyboard }: sent = số EA nhận, html = câu trả lời,
 * keyboard = nút copy entry / TP / mức R / SL khi là lệnh vào (hiện cả khi 0 EA để vào tay), còn lại undefined.
 */
export function sendTrade(cmd, source) {
  const lines = toEaLines(cmd);
  const sent = broadcast(lines, cmd.target ?? null);
  log(`${source === 'web' ? 'web: ' : ''}${describe(cmd)} -> ${sent} EA`, JSON.stringify(lines));

  const html =
    sent > 0
      ? `✅ ${esc(describe(cmd))} → ${sent} EA`
      : cmd.target
        ? `Không có EA nào có id <b>@${esc(cmd.target)}</b> đang kết nối.`
        : 'Không có EA nào đang kết nối.';
  return { sent, html, keyboard: cmd.kind === 'order' ? orderKeyboard(cmd) : undefined };
}
