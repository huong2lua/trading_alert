// Kiểm tra kết nối Exness Trader API, CHỈ ĐỌC (không đặt / sửa / hủy lệnh nào):
//   node src/exness/check.js
// In: access point (discovery + chữ ký), tài khoản, giới hạn tần suất, tên cặp dò được, thông số vàng, snapshot,
// nến M1 (giá dự phòng), 3 message đầu của stream ticks (handshake + subprotocol). Không import Telegram.
// Bước này chưa qua thì chưa chạy bot.
import { BRIDGE_SYMBOLS, BRIDGE_DEFAULT_SYMBOL, EXN_DISCOVERY_BASE_URL, EXN_API_BASE_URL, EXN_WS_SUBPROTOCOL } from '../config.js';
import { getClient, hasExnessConfig, errText } from './client.js';
import { findInstrument, specOf } from './instruments.js';

let failed = 0;
async function step(name, fn) {
  try {
    const r = await fn();
    console.log(`✅ ${name}${r ? `: ${r}` : ''}`);
    return true;
  } catch (err) {
    failed++;
    console.log(`❌ ${name}: ${errText(err)}`);
    return false;
  }
}

const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

// Mở stream ticks, subscribe 1 cặp, in 3 message đầu (thô). Thị trường đóng cửa thì thường chỉ có tick cuối cùng.
function checkTicks(client, instrument) {
  return new Promise((resolve, reject) => {
    const ws = client.openStream('ticks');
    const got = [];
    const end = (fn) => {
      clearTimeout(timer);
      try {
        ws.terminate();
      } catch {}
      fn();
    };
    const timer = setTimeout(
      () => end(() => (got.length ? resolve(`${got.length} message trong 15 s`) : reject(new Error('15 s không có message nào (thị trường đóng cửa?)')))),
      15_000,
    );
    ws.on('open', () => {
      console.log(`   đã kết nối (subprotocol server chọn: ${ws.protocol || 'không có'}), subscribe ${instrument}`);
      ws.send(JSON.stringify({ id: 'check-1', subscribe: { event: 'ticks', instruments: [instrument], 'send-last-ticks-on-subscribe': true } }));
    });
    ws.on('message', (buf) => {
      const text = buf.toString();
      console.log(`   ← ${text.slice(0, 200)}`);
      got.push(text);
      if (got.length >= 3) end(() => resolve('nhận được 3 message'));
    });
    ws.on('unexpected-response', (req, res) => {
      let body = '';
      res.on('data', (c) => {
        if (body.length < 1000) body += c;
      });
      res.on('end', () => {
        const hint = EXN_WS_SUBPROTOCOL ? ' ⇒ thử đặt EXN_WS_SUBPROTOCOL= (để trống) trong .env' : '';
        end(() => reject(new Error(`handshake bị từ chối HTTP ${res.statusCode}: ${body.slice(0, 300)}${hint}`)));
      });
    });
    ws.on('error', (err) => {
      if (!/before the connection was established/.test(err.message)) end(() => reject(err));
    });
  });
}

if (!hasExnessConfig()) {
  console.log('❌ Thiếu EXN_API_KEY / EXN_PRIVATE_KEY / EXN_ACCOUNT_ID / EXN_DISCOVERY_BASE_URL (hoặc EXN_API_BASE_URL) trong .env');
  process.exit(1);
}

let client;
try {
  client = getClient();
} catch (err) {
  console.log(`❌ Cấu hình: ${err.message}`);
  process.exit(1);
}
console.log(
  `Tài khoản ${client.accountId} · discovery ${EXN_DISCOVERY_BASE_URL || '-'} · access point điền sẵn ${EXN_API_BASE_URL || '-'} · ` +
    `subprotocol ${EXN_WS_SUBPROTOCOL || '(không gửi)'}`,
);

const discovered = await step('Access point (discovery + chữ ký)', () => client.discover());
if (!discovered) {
  console.log(
    '   ⇒ Sửa EXN_DISCOVERY_BASE_URL theo host trong DNS widget của Key Management, ' +
      'hoặc điền EXN_API_BASE_URL = access point mà web terminal đang dùng (bỏ qua discovery).',
  );
  process.exit(1);
}

let acc = null;
await step('Tài khoản', async () => {
  acc = await client.account();
  const s = acc?.settings ?? {};
  const usd = String(s.currency).toUpperCase() === 'USD' ? '' : '  ⚠️ không phải USD: bot sẽ từ chối lệnh vào';
  return (
    `${acc?.account_name ?? ''} · currency ${s.currency}, leverage ${s.leverage}, trade_mode ${s.trade_mode}, ` +
    `account_status ${s.account_status}, execution_mode ${s.execution_mode}${usd}`
  );
});

await step('Giới hạn tần suất', async () => {
  const l = await client.limits();
  const rest = l?.limits?.rest;
  if (!rest) throw new Error(`không đọc được limits.rest: ${JSON.stringify(l).slice(0, 200)}`);
  client.limiter.configure(rest);
  const g = rest.global_account_rate;
  const ops = (rest.methods ?? []).map((m) => `${m.api_operation_id} ${m.rate_limit?.limit}/${m.rate_limit?.window_seconds ?? 1}s`);
  const ws = l?.limits?.websocket?.global_account_limits;
  return `toàn tài khoản ${g?.limit}/${g?.window_seconds ?? 1}s; WS tối đa ${ws?.max_active_connections ?? '?'} kết nối; ${ops.join(', ')}`;
});

let names = [];
await step('Danh sách cặp', async () => {
  names = (await client.instruments(true))?.instruments ?? [];
  const map = Object.keys(BRIDGE_SYMBOLS).map((b) => `${b} → ${findInstrument(names, b) ?? '❌ không có'}`);
  return `${names.length} cặp\n   ${map.join('\n   ')}`;
});

const gold = findInstrument(names, BRIDGE_DEFAULT_SYMBOL);
if (gold) {
  await step(`Thông số ${gold}`, async () => {
    const c = await client.conditions(gold);
    const s = specOf(c, acc?.settings?.execution_mode);
    return (
      `point_digits ${c.point_digits}, contract_size ${c.contract_size}, volume ${c.volume_min}–${c.volume_max} bước ${c.volume_step}, ` +
      `exec_mode ${c.exec_mode} (gửi giá + deviation: ${s.instant ? 'có' : 'không'}), ${c.base_currency}/${c.quote_currency}, trade_mode ${c.trade_mode}`
    );
  });
}

await step('Snapshot', async () => {
  const snap = await client.snapshot();
  const st = snap?.account_state ?? {};
  return `balance ${st.balance}, equity ${st.equity}, margin ${st.used_margin} · ${(snap?.positions ?? []).length} position, ${(snap?.orders ?? []).length} lệnh (kể cả sltp)`;
});

if (gold) {
  await step(`Nến M1 ${gold} (giá dự phòng khi stream chưa có tick)`, async () => {
    const r = await client.candles({ instrument: gold, timeframe: 'M1', price_type: 'both', from: iso(Date.now() - 5 * 60_000), count: 10 });
    const c = r?.candles?.at(-1);
    return c ? `${c.time} · bid ${c.bid?.close} · ask ${c.ask?.close}` : 'không có nến trong 5 phút gần nhất (thị trường đóng cửa?)';
  });
  await step(`Stream ticks ${gold}`, () => checkTicks(client, gold));
} else {
  failed++;
  console.log(`❌ Không thấy cặp ${BRIDGE_DEFAULT_SYMBOL} trên tài khoản, bỏ qua thông số / nến / stream ticks`);
}

console.log(failed ? `\n${failed} bước lỗi, xem ở trên.` : '\nTất cả đều ổn: có thể chạy bot.');
process.exit(failed ? 1 : 0);
