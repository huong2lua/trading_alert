import { BRIDGE_DEFAULT_SYMBOL } from '../config.js';
import { getAutoBeMin } from '../settings.js';
import { describe } from './command.js';
import { execute } from '../exness/trader.js';
import { tagged } from '../log.js';
import { notifyOwner } from '../outputs/telegram.js';
import { esc, hhmm } from '../calendar/format.js';
import { readJson, tryWriteJson } from '../storage.js';

// =====================
// Tự BE: bật bằng /autobe <N>. Mỗi lệnh BUY/SELL đã đặt được trên Exness (gõ tay hoặc /cisd tự bắn) được hẹn N phút sau
// tự BE cho đúng cặp, y như chủ bot gõ "BE". Mỗi lệnh 1 hẹn, tính từ lúc gửi.
// BE chỉ dời SL position đang mở (LIMIT chưa khớp thì không có gì), bỏ qua khi giá chưa đủ lời và không kéo SL lùi lại,
// nên chạy muộn (bot vừa khởi động lại) vẫn an toàn.
// Lưu data/autobe.json để khởi động lại không mất hẹn.
// BE gọi thẳng execute() của trader, không qua sendOrder (dispatch.js import file này => sẽ thành vòng import).
// =====================
const FILE = 'data/autobe.json';
const MIN_MS = 60_000;
const STARTUP_GRACE_MS = 30_000; // vừa khởi động: chờ kết nối Exness (discovery, stream giá) rồi mới chạy hẹn đã tới hạn

// hẹn = { id, sym, order, sentAt, due }: order = mô tả lệnh gốc (vd "BUY 4152.35")
let pending = [];
const timers = new Map(); // id -> timeout
let seq = 0;

const info = tagged('[AUTOBE]'); // chỉ in khi LOG=1

function save() {
  tryWriteJson(FILE, pending, 2);
}

function arm(job) {
  timers.set(job.id, setTimeout(() => fire(job.id), Math.max(0, job.due - Date.now())).unref());
}

async function fire(id) {
  timers.delete(id);
  const job = pending.find((j) => j.id === id);
  if (!job) return; // đã hủy
  pending = pending.filter((j) => j !== job);
  save();
  try {
    const cmd = { kind: 'BE', sym: job.sym };
    const res = await execute(cmd); // không throw, chạy chung hàng đợi với lệnh gõ tay
    const what = describe(cmd);
    const from = `lệnh ${job.order} lúc ${hhmm(job.sentAt)}`;
    info(`${what} (${from}) -> ${res.lines.join(' | ')}`);
    // tin chủ bot đi chung hàng với tin /cisd (notifyOwner) nên đúng thứ tự; lỗi thì có chuông
    notifyOwner(`🔒 Tự ${esc(what)} (${esc(from)})\n${res.lines.map(esc).join('\n')}`, { silent: res.ok });
  } catch (err) {
    console.error('[AUTOBE] Lỗi BE:', err.message);
  }
}

/** Gọi sau khi lệnh vào (cmd.kind === 'order') đã đặt được trên Exness. Tắt (/autobe off) thì không làm gì. Không throw. */
export function scheduleAutoBe(cmd) {
  try {
    const min = getAutoBeMin();
    if (!min || cmd?.kind !== 'order') return;
    const now = Date.now();
    const job = {
      id: `${now.toString(36)}.${seq++}`,
      sym: cmd.sym ?? BRIDGE_DEFAULT_SYMBOL,
      order: `${cmd.side} ${cmd.entries.join('-')}`,
      sentAt: now,
      due: now + min * MIN_MS,
    };
    pending.push(job);
    save();
    arm(job);
    info(`Hẹn BE ${job.sym} sau ${min} phút (lệnh ${job.order})`);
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
  typeof j.order === 'string' &&
  Number.isFinite(j.sentAt) &&
  Number.isFinite(j.due);

try {
  const saved = readJson(FILE, []);
  const list = Array.isArray(saved) ? saved : [];
  pending = list.filter(validJob).map(({ target: _old, ...j }) => j); // file cũ có target (@id EA), bỏ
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
