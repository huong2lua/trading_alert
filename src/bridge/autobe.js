import { TELEGRAM_OWNER_ID, BRIDGE_DEFAULT_SYMBOL } from '../config.js';
import { getAutoBeMin } from '../settings.js';
import { toEaLines, describe } from './command.js';
import { broadcast, log } from './tcp.js';
import { tagged } from '../log.js';
import { sendTelegram } from '../outputs/telegram.js';
import { esc, hhmm } from '../calendar/format.js';
import { readJson, writeJson } from '../storage.js';

// =====================
// Tự BE: bật bằng /autobe <N>. Mỗi lệnh BUY/SELL đã tới ít nhất 1 EA (gõ tay hoặc /cisd tự bắn) được hẹn N phút sau
// tự gửi BE cho đúng cặp và đúng EA (@id), y như chủ bot gõ "BE". Mỗi lệnh 1 hẹn, tính từ lúc gửi.
// EA chỉ BE position đang mở (LIMIT chưa khớp thì không có gì), bỏ qua khi giá đang ở phía lỗ và không kéo SL lùi lại,
// nên gửi muộn (bot vừa khởi động lại) vẫn an toàn.
// Lưu data/autobe.json để khởi động lại không mất hẹn.
// =====================
const FILE = 'data/autobe.json';
const MIN_MS = 60_000;
const STARTUP_GRACE_MS = 30_000; // vừa khởi động: chờ EA kết nối lại rồi mới gửi hẹn đã tới hạn

// hẹn = { id, sym, target, order, sentAt, due }: order = mô tả lệnh gốc (vd "BUY 4152.35"), target null = mọi EA
let pending = [];
const timers = new Map(); // id -> timeout
let seq = 0;

const info = tagged('[AUTOBE]'); // chỉ in khi LOG=1

let outbox = Promise.resolve(); // tin báo chủ bot gửi lần lượt cho đúng thứ tự
const notify = (text) => {
  if (!TELEGRAM_OWNER_ID) return;
  outbox = outbox.then(() => sendTelegram(text, { chatId: TELEGRAM_OWNER_ID, silent: true }));
};

function save() {
  try {
    writeJson(FILE, pending, 2);
  } catch (err) {
    console.error('[AUTOBE] Không ghi được', FILE, err.message);
  }
}

function arm(job) {
  timers.set(job.id, setTimeout(() => fire(job.id), Math.max(0, job.due - Date.now())).unref());
}

function fire(id) {
  timers.delete(id);
  const job = pending.find((j) => j.id === id);
  if (!job) return; // đã hủy
  pending = pending.filter((j) => j !== job);
  save();
  try {
    const cmd = { kind: 'BE', sym: job.sym, target: job.target };
    const lines = toEaLines(cmd);
    const sent = broadcast(lines, job.target);
    const what = describe(cmd);
    const from = `lệnh ${job.order} lúc ${hhmm(new Date(job.sentAt))}`;
    info(`${what} (${from}) -> ${sent} EA`);
    log(JSON.stringify(lines));
    const noEa = job.target ? `không có EA @${esc(job.target)} nào kết nối` : 'không có EA nào kết nối';
    notify(`🔒 Tự ${esc(what)} (${esc(from)}) → ${sent > 0 ? `${sent} EA` : `0 EA (${noEa})`}`);
  } catch (err) {
    console.error('[AUTOBE] Lỗi gửi BE:', err.message);
  }
}

/** Gọi sau khi lệnh vào (cmd.kind === 'order') đã tới ít nhất 1 EA. Tắt (/autobe off) thì không làm gì. Không throw. */
export function scheduleAutoBe(cmd) {
  try {
    const min = getAutoBeMin();
    if (!min || cmd?.kind !== 'order') return;
    const now = Date.now();
    const job = {
      id: `${now.toString(36)}.${seq++}`,
      sym: cmd.sym ?? BRIDGE_DEFAULT_SYMBOL,
      target: cmd.target ?? null,
      order: `${cmd.side} ${cmd.entries.join('-')}`,
      sentAt: now,
      due: now + min * MIN_MS,
    };
    pending.push(job);
    save();
    arm(job);
    info(`Hẹn BE ${job.sym}${job.target ? ` @${job.target}` : ''} sau ${min} phút (lệnh ${job.order})`);
  } catch (err) {
    console.error('[AUTOBE] Lỗi hẹn BE:', err.message);
  }
}

/** Hủy mọi hẹn đang chờ (khi /autobe off), trả số hẹn đã hủy */
export function cancelAllAutoBe() {
  const n = pending.length;
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  pending = [];
  if (n) {
    save();
    info(`Hủy ${n} hẹn BE`);
  }
  return n;
}

export const pendingAutoBe = () => pending.length;

// ===== Đọc hẹn đã lưu: quá hạn lúc bot tắt thì gửi sau STARTUP_GRACE_MS =====
const validJob = (j) =>
  typeof j?.id === 'string' &&
  typeof j.sym === 'string' &&
  (j.target === null || typeof j.target === 'string') &&
  typeof j.order === 'string' &&
  Number.isFinite(j.sentAt) &&
  Number.isFinite(j.due);

try {
  const saved = readJson(FILE, []);
  const list = Array.isArray(saved) ? saved : [];
  pending = list.filter(validJob);
  if (pending.length !== list.length) {
    console.error(`[AUTOBE] Bỏ ${list.length - pending.length} hẹn không hợp lệ trong ${FILE}`);
    save();
  }
  const earliest = Date.now() + STARTUP_GRACE_MS;
  for (const job of pending) arm({ ...job, due: Math.max(job.due, earliest) });
  if (pending.length) info(`Đang chờ ${pending.length} hẹn BE`);
} catch (err) {
  console.error(`[AUTOBE] Bỏ hẹn đã lưu trong ${FILE}:`, err.message);
}
