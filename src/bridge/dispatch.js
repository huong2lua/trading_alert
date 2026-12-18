import { describeLine } from './command.js';
import { scheduleAutoBe } from './autobe.js';
import { execute } from '../exness/trader.js';
import { tagged } from '../log.js';

const log = tagged('[BRIDGE]'); // chỉ in khi LOG=1

/**
 * Thực thi 1 lệnh đã qua parseCommand trên tài khoản Exness. Trả { ok, placed, lines } của trader (không throw).
 * Lệnh vào (BUY/SELL) đặt được ít nhất 1 lệnh (kể cả chưa rõ kết quả) thì hẹn tự BE (/autobe). Lệnh gõ tay (src/bot.js)
 * và hẹn /cisd (src/autotrade.js) đều đi qua đây. autobe.js tự gọi execute cho BE của nó: import file này sẽ thành vòng import.
 */
export async function sendOrder(cmd) {
  const res = await execute(cmd);
  log(`${describeLine(cmd)} -> ${res.ok ? 'OK' : 'LỖI'}`, res.lines.join(' | '));
  if (res.placed > 0 && cmd.kind === 'order') scheduleAutoBe(cmd); // /autobe bật => N phút sau tự BE
  return res;
}
