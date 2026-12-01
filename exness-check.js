// Chạy thử CHỈ ĐỌC: node --env-file=.env exness-check.js
import { getClient } from './src/exness/trader.js';

(async () => {
  const c = getClient();
  console.log('Access point:', await c.getAccessPoint());
  console.log('Account:', JSON.stringify(await c.getAccount(), null, 2));
  const inst = await c.getInstruments();
  const list = Array.isArray(inst) ? inst : inst?.instruments ?? [];
  console.log('Instrument có chữ XAU:', JSON.stringify(
    list.filter((i) => JSON.stringify(i).includes('XAU')), null, 2));
  console.log('Limits:', JSON.stringify(await c.getLimits(), null, 2));
})().catch((e) => { console.error('Lỗi:', e.message); process.exit(1); });
