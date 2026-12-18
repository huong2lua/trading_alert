import { randomBytes } from 'node:crypto';

// Khung tin WebSocket của TradingView: mỗi tin gồm một hoặc nhiều khung `~m~<độ dài>~m~<nội dung>`.
// Độ dài tính theo string.length của JS (UTF-16). Nội dung là gói JSON { m: tên lệnh, p: tham số }
// hoặc heartbeat `~h~<id>` (client phải gửi trả lại nguyên khung).
const HEADER = '~m~';
const HEARTBEAT = '~h~';

// => { type: 'heartbeat', id } | { type: 'packet', packet } | { type: 'data', data } | { type: 'invalid', raw }
function decodePayload(raw) {
  if (raw.startsWith(HEARTBEAT)) {
    const id = Number(raw.slice(HEARTBEAT.length));
    return Number.isFinite(id) ? { type: 'heartbeat', id } : { type: 'invalid', raw };
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return { type: 'invalid', raw };
  }
  if (data && typeof data === 'object' && typeof data.m === 'string') {
    if (!Array.isArray(data.p)) data.p = []; // object vừa parse, sửa tại chỗ, không copy
    return { type: 'packet', packet: data };
  }
  return { type: 'data', data }; // vd tin chào đầu tiên { session_id, ... }
}

// Dự phòng khi khung hỏng: cắt theo header
const splitFrames = (input) => input.split(/~m~\d+~m~/).filter((part) => part.length > 0);

/** Tách một tin WebSocket thành các khung */
export function decodeFrames(input) {
  const payloads = [];
  let position = 0;
  while (position < input.length) {
    if (!input.startsWith(HEADER, position)) {
      payloads.push(...splitFrames(input.slice(position)));
      break;
    }
    const lengthStart = position + HEADER.length;
    const lengthEnd = input.indexOf(HEADER, lengthStart);
    const length = Number(input.slice(lengthStart, lengthEnd));
    if (lengthEnd < 0 || !Number.isInteger(length) || length < 0) {
      payloads.push(...splitFrames(input.slice(position)));
      break;
    }
    const start = lengthEnd + HEADER.length;
    payloads.push(input.slice(start, start + length));
    position = start + length;
  }
  return payloads.map(decodePayload);
}

function encodeFrame(payload) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return `${HEADER}${body.length}${HEADER}${body}`;
}

/** Đóng gói một lệnh gửi lên server */
export const encodePacket = (method, params = []) => encodeFrame({ m: method, p: params });

/** Khung trả lời heartbeat của server */
export const encodeHeartbeat = (id) => encodeFrame(`${HEARTBEAT}${id}`);

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** Id session ngẫu nhiên, vd `cs_Ab12Cd34Ef56` */
export function createSessionId(prefix) {
  let id = '';
  for (const byte of randomBytes(12)) id += ALPHABET[byte % ALPHABET.length];
  return `${prefix}_${id}`;
}
