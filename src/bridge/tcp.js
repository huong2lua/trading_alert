import net from 'node:net';
import { SOCKET_TOKEN, BRIDGE_HOST, BRIDGE_PORT } from '../config.js';
import { tagged } from '../log.js';

// Log chi tiết (lệnh, kết nối/ngắt EA): chỉ in khi LOG=1
export const log = tagged('[BRIDGE]');

// TCP server cho EA MT5. Giao thức theo dòng (\n):
//   EA -> server: {"type":"HELLO","token":"...","login":123,"server":"...","id":"B","autobe":1} rồi PING định kỳ,
//                 và báo cáo {"type":"BE_DONE",...} (src/bridge/autobe.js). autobe = EA tự BE được (bản 6.50 trở lên)
//   server -> EA: AUTH_OK | AUTH_FAILED | PING | PONG | một dòng JSON cho mỗi lệnh
const AUTH_TIMEOUT_MS = 5_000;
const HEARTBEAT_MS = 30_000;
const IDLE_KICK_MS = 90_000;
const MAX_BUFFER = 1024 * 1024;

const clients = new Set();
let hooks = {}; // { onReady(client), onEvent(client, msg) } truyền vào startBridge

// Hook chạy trong sự kiện socket: lỗi chỉ log, không được làm sập process
function callHook(name, ...args) {
  try {
    hooks[name]?.(...args);
  } catch (err) {
    console.error(`[BRIDGE] Lỗi ${name}:`, err.message);
  }
}

function sendLine(socket, line) {
  if (socket.destroyed || !socket.writable) return false;
  return socket.write(`${line}\n`);
}

// Từ chối EA: end() gửi hết AUTH_FAILED rồi mới đóng (destroy() ngay có thể làm EA không nhận được);
// EA không tự đóng thì 2 s sau huỷ hẳn
function reject(socket) {
  if (socket.destroyed || !socket.writable) return;
  socket.end('AUTH_FAILED\n');
  setTimeout(() => socket.destroy(), 2_000).unref();
}

function handleLine(client, line) {
  if (line === 'PING') return sendLine(client.socket, 'PONG');
  if (line === 'PONG') return;

  let msg = null;
  try {
    msg = JSON.parse(line);
  } catch {}

  if (client.authenticated) {
    if (msg?.type) callHook('onEvent', client, msg);
    return;
  }

  if (msg?.type !== 'HELLO' || msg.token !== SOCKET_TOKEN) return reject(client.socket);

  client.authenticated = true;
  client.login = String(msg.login ?? '?');
  client.server = String(msg.server ?? '?');
  client.id = String(msg.id ?? '').trim().toUpperCase();
  client.autoBe = msg.autobe === 1;
  clearTimeout(client.authTimer);
  log(`EA ${clientLabel(client)} đã kết nối`);
  sendLine(client.socket, 'AUTH_OK');
  callHook('onReady', client);
}

function onConnection(socket) {
  socket.setEncoding('utf8');
  socket.setKeepAlive(true, 15_000);
  socket.setNoDelay(true);

  const client = { socket, authenticated: false, buffer: '', login: null, server: null, id: '', autoBe: false, lastSeenAt: Date.now() };
  client.authTimer = setTimeout(() => !client.authenticated && reject(socket), AUTH_TIMEOUT_MS);
  clients.add(client);

  socket.on('data', (chunk) => {
    client.lastSeenAt = Date.now();
    client.buffer += chunk;
    if (client.buffer.length > MAX_BUFFER) return socket.destroy();

    let i;
    while ((i = client.buffer.indexOf('\n')) >= 0) {
      const line = client.buffer.slice(0, i).trim();
      client.buffer = client.buffer.slice(i + 1);
      if (line) handleLine(client, line);
    }
  });

  socket.on('error', (err) => console.error('[BRIDGE] Lỗi socket:', err.message));
  socket.on('close', () => {
    clearTimeout(client.authTimer);
    clients.delete(client);
    if (client.authenticated) log(`EA ${clientLabel(client)} ngắt kết nối`);
  });
}

// onReady(client): EA vừa xác thực xong. onEvent(client, msg): dòng JSON EA đã xác thực gửi lên
export function startBridge({ onReady, onEvent } = {}) {
  hooks = { onReady, onEvent };
  if (!SOCKET_TOKEN) {
    console.warn('[BRIDGE] Thiếu SOCKET_TOKEN trong .env, không bật bridge MT5');
    return;
  }

  const server = net.createServer(onConnection);
  server.on('error', (err) => console.error('[BRIDGE] Lỗi server:', err.message));
  server.listen(BRIDGE_PORT, BRIDGE_HOST, () => console.log(`[BRIDGE] Chờ EA tại ${BRIDGE_HOST}:${BRIDGE_PORT}`));

  // EA im lặng quá lâu => coi như chết, để EA tự kết nối lại
  setInterval(() => {
    const now = Date.now();
    for (const c of clients) {
      if (now - c.lastSeenAt > IDLE_KICK_MS) c.socket.destroy();
      else if (c.authenticated) sendLine(c.socket, 'PING');
    }
  }, HEARTBEAT_MS).unref();
}

// EA khớp target (id EA_ID hoặc số tài khoản), không có target = mọi EA
const matches = (c, target) => !target || c.id === target || c.login === target;

// Gửi các dòng lệnh tới mọi EA đã xác thực (hoặc chỉ EA khớp target). Trả về số EA nhận được.
export function broadcast(lines, target = null) {
  const payload = lines.map((l) => `${typeof l === 'string' ? l : JSON.stringify(l)}\n`).join(''); // stringify 1 lần cho mọi EA
  let delivered = 0;
  for (const c of clients) {
    if (!c.authenticated || c.socket.destroyed || !c.socket.writable || !matches(c, target)) continue;
    c.socket.write(payload); // trả false chỉ là đầy buffer, dữ liệu vẫn được xếp hàng gửi
    delivered++;
  }
  return delivered;
}

// Số EA đã xác thực khớp target (không có target = mọi EA), để báo trước khi hẹn /cisd
export function countClients(target = null) {
  let n = 0;
  for (const c of clients) if (c.authenticated && matches(c, target)) n++;
  return n;
}

// "[B] 12345678@Broker-Server"
export const clientLabel = (c) => `${c.id ? `[${c.id}] ` : ''}${c.login}@${c.server}`;

// EA đang kết nối: [{ label, autoBe }], autoBe false = bản EA cũ, không tự BE được
export function listClients() {
  return [...clients].filter((c) => c.authenticated).map((c) => ({ label: clientLabel(c), autoBe: c.autoBe }));
}
