import { toEaLines, describeLine } from './command.js';
import { broadcast, log } from './tcp.js';
import { scheduleAutoBe } from './autobe.js';

/**
 * Gửi 1 lệnh đã qua parseCommand tới EA (mọi EA, hoặc chỉ EA khớp cmd.target). Trả số EA nhận được.
 * Lệnh vào (BUY/SELL) tới ít nhất 1 EA thì hẹn tự BE (/autobe). Lệnh gõ tay (src/bot.js) và hẹn /cisd
 * (src/autotrade.js) đều gửi qua đây. autobe.js tự gửi BE của nó: import file này sẽ thành vòng import.
 */
export function sendToEas(cmd) {
  const lines = toEaLines(cmd);
  const sent = broadcast(lines, cmd.target ?? null);
  log(`${describeLine(cmd)} -> ${sent} EA`, JSON.stringify(lines));
  if (sent > 0 && cmd.kind === 'order') scheduleAutoBe(cmd); // /autobe bật => N phút sau tự gửi BE
  return sent;
}
