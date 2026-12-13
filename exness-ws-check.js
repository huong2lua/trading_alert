// Kiểm tra CHỈ ĐỌC 2 WebSocket của Exness (events, ticks): node exness-ws-check.js [số giây, mặc định 30]
// In limits.websocket, rồi mỗi luồng in tối đa 20 gói đầu và tự thoát. Không đặt lệnh nào.
// Dùng để xác nhận cách ký handshake và dạng gói tin trước khi tin vào src/webtrade/upstream.js
import WebSocket from 'ws';
import { randomUUID } from 'node:crypto';
import { getClient, tradingInstrument } from './src/exness/trader.js';

const SECONDS = Number(process.argv[2]) || 30;
const MAX_PRINT = 20;

function probe(stream, subscribes) {
  return new Promise((resolve) => {
    let count = 0;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      resolve(count);
    };

    getClient().wsParams(stream).then(({ url, headers }) => {
      console.log(`[${stream}] Kết nối ${url}`);
      const ws = new WebSocket(url, { headers, handshakeTimeout: 15_000 });
      const timer = setTimeout(() => ws.close(1000), SECONDS * 1000);

      // Handshake không ra 101: in mã HTTP + body lỗi để biết sai ở đâu (ký, quyền, IP...)
      ws.on('unexpected-response', (req, res) => {
        let body = '';
        res.on('data', (d) => (body += d));
        res.on('end', () => {
          console.error(`[${stream}] Handshake bị từ chối: HTTP ${res.statusCode} ${body.slice(0, 500)}`);
          clearTimeout(timer);
          req.destroy();
          finish();
        });
      });
      ws.on('open', () => {
        console.log(`[${stream}] Đã mở`);
        for (const sub of subscribes) {
          const msg = JSON.stringify({ id: randomUUID(), subscribe: sub });
          console.log(`[${stream}] >> ${msg}`);
          ws.send(msg);
        }
      });
      ws.on('ping', () => count === 0 && console.log(`[${stream}] (server gửi ping)`));
      ws.on('message', (data) => {
        count++;
        if (count <= MAX_PRINT) console.log(`[${stream}] << ${data.toString().slice(0, 2000)}`);
        if (count === MAX_PRINT) console.log(`[${stream}] (đủ ${MAX_PRINT} gói, không in tiếp)`);
      });
      ws.on('error', (err) => console.error(`[${stream}] Lỗi: ${err.message}`));
      ws.on('close', (code, reason) => {
        clearTimeout(timer);
        console.log(`[${stream}] Đóng ${code} ${reason}, nhận ${count} gói`);
        finish();
      });
    }).catch((err) => {
      console.error(`[${stream}] Không lấy được tham số kết nối: ${err.message}`);
      finish();
    });
  });
}

(async () => {
  const c = getClient();
  console.log('Access point:', await c.getAccessPoint());
  const limits = await c.getLimits().catch((err) => ({ error: err.message }));
  console.log('limits.websocket:', JSON.stringify(limits?.limits?.websocket ?? limits, null, 2));
  await Promise.all([
    probe('events', [{ event: 'transactions' }, { event: 'account_state' }]),
    probe('ticks', [{ event: 'ticks', instruments: [tradingInstrument()] }]),
  ]);
})().catch((e) => {
  console.error('Lỗi:', e.message);
  process.exit(1);
});
