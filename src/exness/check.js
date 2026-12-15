// Kiểm tra cấu hình Exness, CHỈ ĐỌC: node src/exness/check.js
// In access point và 5 nến đã đóng gần nhất của EXNESS_INSTRUMENT theo TIMEFRAME
import { EXNESS_INSTRUMENT, EXNESS_TIMEFRAME, TF_MS, HISTORY_CHUNK_MS } from '../config.js';
import { getClient } from './client.js';

try {
  const c = getClient();
  console.log('Access point:', await c.getAccessPoint());
  const to = Math.floor(Date.now() / TF_MS) * TF_MS;
  const list = await c.getClosedCandles({
    instrument: EXNESS_INSTRUMENT,
    timeframe: EXNESS_TIMEFRAME,
    tfMs: TF_MS,
    from: to - HISTORY_CHUNK_MS,
    to,
  });
  console.log(`${list.length} nến ${EXNESS_INSTRUMENT} ${EXNESS_TIMEFRAME} đã đóng, 5 nến cuối:`);
  for (const k of list.slice(-5)) {
    console.log(`${new Date(k.time).toISOString()} O ${k.open} H ${k.high} L ${k.low} C ${k.close}`);
  }
} catch (err) {
  console.error('Lỗi:', err.message);
  process.exitCode = 1;
}
