import { describe } from './command.js';
import { sendToEas } from './dispatch.js';
import { notifyOwner } from '../outputs/telegram.js';
import { esc, hhmm } from '../format.js';
import { tagged } from '../log.js';

// Hẹn BE: "BE 30" => 30 phút sau mới gửi BE cho EA (y như gõ "BE" lúc đó).
// Mỗi cặp + @id giữ 1 hẹn; hẹn mới cùng key ghi đè hẹn cũ. Chỉ trong RAM: bot khởi động lại là mất hẹn.
const log = tagged('[BE]');
const pending = new Map(); // key -> { timer, dueAt }

const keyOf = (cmd) => `${cmd.sym ?? ''}|${cmd.target ?? ''}`;

// Bỏ hẹn cùng key. Trả dueAt (ms) của hẹn vừa bỏ, hoặc null nếu không có
export function cancelBe(cmd) {
  const key = keyOf(cmd);
  const p = pending.get(key);
  if (!p) return null;
  clearTimeout(p.timer);
  pending.delete(key);
  log(`Bỏ hẹn ${key}`);
  return p.dueAt;
}

// Đặt hẹn (ghi đè hẹn cũ cùng key). Trả { dueAt, replaced } (ms; replaced = null nếu không có hẹn cũ)
function scheduleBe(cmd) {
  const replaced = cancelBe(cmd);
  const key = keyOf(cmd);
  const { delayMin, ...now } = cmd; // lệnh gửi lúc tới giờ = BE thường
  const dueAt = Date.now() + delayMin * 60_000;
  const timer = setTimeout(() => {
    pending.delete(key);
    let sent = 0;
    try {
      sent = sendToEas(now);
    } catch (err) {
      console.error('[BE] Gửi BE hẹn giờ lỗi:', err.message);
    }
    const what = esc(describe(now));
    notifyOwner(
      sent > 0
        ? `🔒 Đã gửi ${what} (hẹn ${delayMin}p) → ${sent} EA`
        : `⚠️ Tới giờ hẹn ${what} (${delayMin}p) nhưng không có EA nào${now.target ? ` có id <b>@${esc(now.target)}</b>` : ''} đang kết nối.`,
    );
  }, delayMin * 60_000);
  pending.set(key, { timer, dueAt });
  log(`Hẹn ${key} sau ${delayMin}p`);
  return { dueAt, replaced };
}

// Câu trả lời cho "BE <phút>" (đặt hẹn) và "BE OFF" (hủy hẹn); lệnh khác, kể cả BE gửi ngay => null
export function beDelayReply(cmd) {
  const isDelay = cmd.kind === 'BE' && cmd.delayMin;
  if (!isDelay && cmd.kind !== 'BE_OFF') return null;

  const who = esc(describe({ ...cmd, kind: 'BE', delayMin: undefined }));
  if (!isDelay) {
    const old = cancelBe(cmd);
    return old ? `✅ Đã hủy hẹn ${who} lúc ${hhmm(old)}` : `Không có hẹn ${who} nào đang chờ.`;
  }
  const { dueAt, replaced } = scheduleBe(cmd);
  const over = replaced ? `\n(ghi đè hẹn lúc ${hhmm(replaced)})` : '';
  return `⏳ Hẹn ${who} sau ${cmd.delayMin}p (lúc ${hhmm(dueAt)})${over}`;
}
