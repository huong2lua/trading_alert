// In cách parseCommand xử lý lệnh hợp lệ / sai. Không cần .env.
import { parseCommand, toEaLines, describe, orderKeyboard } from './src/bridge/command.js';

const cases = [
  'BUY 4152.35 SL 4146.15 TP 4164.75 R25',
  'sell 4155.45-4156.5 sl 4161.65 tp 4143.05 r25 exp60',
  'SL 4146.15',
  'BE',
  'CLOSE BUY',
  'BTC BUY 95000 SL 94200 TP 97000 R25',
  'btc sl 94500',
  'BTC BE',
  'EURUSD SELL 1.0852 SL 1.0870 R20',
  'EU BE',
  'UJ CLOSE',
  'GOLD CANCEL',
  'XYZ BUY 1 SL 0.5 R10',
  'BTC BUY 95000 SL 96000 R25',
  'ALL CLOSE',
  'all close sell',
  'ALL CANCEL',
  'ALL BE',
  'ALL SL 4000',
  'ALL BUY 1 SL 0.5 R10',
  'BUY 4152.35 SL 4146.15 TP 4164.75 R25 @b',
  'BTC SL 94500 @B',
  'ALL CLOSE @123456',
  'BE @',
  'BE @b!',
  'hello there @B',
  'hello there',
];

for (const c of cases) {
  const cmd = parseCommand(c);
  console.log(`\n> ${c}`);
  if (!cmd || cmd.error) { console.log('  ', cmd); continue; }
  if (cmd.target) console.log('   target:', cmd.target);
  console.log('   describe:', describe(cmd).replace(/\n/g, ' | '));
  for (const l of toEaLines(cmd, 'test')) console.log('   EA:', JSON.stringify(l));
  if (cmd.kind === 'order')
    console.log('   copy:', orderKeyboard(cmd).inline_keyboard.flat().map((b) => b.copy_text.text).join(' · '));
}
