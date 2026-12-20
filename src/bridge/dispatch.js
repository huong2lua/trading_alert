import { toEaLines, describeLine } from './command.js';
import { broadcast, log } from './tcp.js';

/**
 * Gửi 1 lệnh đã qua parseCommand tới EA (mọi EA, hoặc chỉ EA khớp cmd.target). Trả số EA nhận được.
 * Lệnh gõ tay (src/bot.js) và hẹn /cisd (src/autotrade.js) đều gửi qua đây.
 */
export function sendToEas(cmd) {
  const lines = toEaLines(cmd);
  const sent = broadcast(lines, cmd.target ?? null);
  log(`${describeLine(cmd)} -> ${sent} EA`, JSON.stringify(lines));
  return sent;
}
