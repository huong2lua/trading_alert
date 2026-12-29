import { getAutoBeMin } from '../settings.js';
import { broadcast, clientLabel, listClients } from './tcp.js';
import { tagged } from '../log.js';
import { notifyOwner } from '../outputs/telegram.js';
import { esc } from '../format.js';

// =====================
// Tự BE: bật bằng /autobe <N>. EA (mt5/service.mq5, hoặc bản EA cũ từ 6.50) tự làm: lệnh BUY/SELL mang theo beMin, beOffset
// (toEaLines trong command.js), EA đếm N phút từ lúc lệnh KHỚP rồi dời SL của đúng lệnh đó; đang lỗ thì chờ có lời.
// Server không hẹn giờ nên bot tắt hay EA mất kết nối thì BE vẫn chạy. File này chỉ lo phần trao đổi với EA:
// tắt hẹn đang chờ (/autobe off), báo chủ bot khi EA đã dời SL xong, và nhắc khi EA còn bản cũ.
// =====================
const REPORT_WINDOW_MS = 3_000; // nhiều position / nhiều EA BE gần như cùng lúc => gom 1 tin

const info = tagged('[AUTOBE]'); // chỉ in khi LOG=1

const OFF = { type: 'AUTOBE', min: 0 };

/** /autobe off: bảo EA bỏ hẹn đang chờ, trả số EA làm theo. EA đang mất kết nối nhận lệnh này khi nối lại (onEaReady) */
export function cancelAutoBe() {
  broadcast([OFF]); // EA bản cũ không hiểu, chỉ ghi log
  const n = listClients().filter((c) => c.autoBe).length;
  info(`Tắt -> ${n} EA`);
  return n;
}

/** Nhãn các EA đang kết nối mà không tự BE được (bản cũ) */
export const oldEas = () => listClients().filter((c) => !c.autoBe).map((c) => c.label);

const warned = new Set(); // EA bản cũ đã nhắc: EA nối lại liên tục cũng chỉ nhắc 1 lần mỗi lần bot chạy

/** EA vừa kết nối (tcp.js): đang tắt => bỏ hẹn còn sót; đang bật mà EA bản cũ => nhắc chủ bot */
export function onEaReady(client) {
  const min = getAutoBeMin();
  if (client.autoBe) {
    if (min === 0) broadcast([OFF], client.login);
    return;
  }
  const label = clientLabel(client);
  if (min === 0 || warned.has(label)) return;
  warned.add(label);
  notifyOwner(`⚠️ EA ${esc(label)} là bản cũ nên KHÔNG tự BE được. Gỡ nó khỏi chart rồi cài <code>mt5/service.mq5</code> trên MT5 đó.`);
}

// ===== Báo cáo BE_DONE của EA => tin cho chủ bot =====
let reports = [];

function flushReports() {
  const list = reports;
  reports = [];
  notifyOwner(list.length === 1 ? `🔒 Tự BE: ${list[0]}` : ['🔒 Tự BE:', ...list.map((s) => `• ${s}`)].join('\n'), { silent: true });
}

/** Dòng JSON EA gửi lên (tcp.js), vd {"type":"BE_DONE","sym":"XAUUSDm","side":"BUY","open":4152.35,"sl":4152.45,"age":47} */
export function onEaEvent(client, msg) {
  if (msg.type !== 'BE_DONE') return;
  const text = `${msg.side} ${msg.sym} ${msg.open} → SL ${msg.sl}, ${msg.age} phút sau khi khớp (EA ${clientLabel(client)})`;
  info(text);
  reports.push(esc(text));
  if (reports.length === 1) setTimeout(flushReports, REPORT_WINDOW_MS).unref();
}
