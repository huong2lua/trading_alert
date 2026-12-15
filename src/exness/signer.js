// Ký request theo kiểu Exness API (Ed25519, sign_version 1)
import { createHash, createPrivateKey, sign } from 'node:crypto';

// Nhận private key dạng 128 ký tự hex hoặc PEM (PKCS#8)
export function loadPrivateKey(raw) {
  const s = raw.trim();
  if (s.includes('BEGIN')) return createPrivateKey(s);
  if (!/^[0-9a-fA-F]{128}$/.test(s)) throw new Error('EXNESS_PRIVATE_KEY phải là 128 ký tự hex hoặc PEM');
  // 32 byte đầu là seed; bọc vào khung PKCS#8 của Ed25519
  const seed = Buffer.from(s.slice(0, 64), 'hex');
  const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]);
  return createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
}

export function signedHeaders({ apiKey, key, method, pathWithQuery, body = '', idempotencyKey = '' }) {
  const timestamp = Date.now();
  const bodyHash = createHash('sha256').update(body, 'utf8').digest('base64url');
  const payload = Buffer.from(JSON.stringify({
    api_key: apiKey,
    idempotency_key: idempotencyKey,
    timestamp,
    sign_version: 1,
    method,
    path: pathWithQuery,
    body_hash: bodyHash,
  }), 'utf8');

  return {
    'EXN-API-KEY': apiKey,
    'EXN-IDEMPOTENCY-KEY': idempotencyKey,
    'EXN-TIMESTAMP': String(timestamp),
    'EXN-SIGN-VERSION': '1',
    'EXN-DATA': payload.toString('base64url'),
    'EXN-SIGN': sign(null, payload, key).toString('base64url'),
  };
}
