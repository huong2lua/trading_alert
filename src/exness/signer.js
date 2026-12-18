import crypto from 'node:crypto';

// =====================
// Ký request Exness Trader API (Ed25519), theo https://www.exness-api.com/authentication/request-signing.
// Chuyển từ src/signer.js của huong2lua/exness-api-terminal (đã chạy thật), khớp test vector trong tài liệu Exness.
// =====================
const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
export const EMPTY_BODY_HASH = '47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU';

/**
 * Private key: 128 ký tự hex do Exness tạo (seed 32 byte + public key 32 byte) hoặc PEM PKCS#8 không mã hoá.
 * Key hex thì kiểm tra nửa public key có khớp seed không (dán thiếu/sai ký tự là biết ngay).
 */
export function loadPrivateKey(text) {
  const input = String(text || '').trim();
  let key;
  if (input.startsWith('-----BEGIN PRIVATE KEY-----')) {
    key = crypto.createPrivateKey(input);
  } else {
    const hex = input.replace(/\s+/g, '');
    if (!/^[0-9a-fA-F]{128}$/.test(hex)) {
      throw new Error('EXN_PRIVATE_KEY phải là 128 ký tự hex (key Exness tạo) hoặc PEM PKCS#8 Ed25519');
    }
    const raw = Buffer.from(hex, 'hex');
    key = crypto.createPrivateKey({
      key: Buffer.concat([PKCS8_ED25519_PREFIX, raw.subarray(0, 32)]),
      format: 'der',
      type: 'pkcs8',
    });
    const x = crypto.createPublicKey(key).export({ format: 'jwk' }).x;
    if (!Buffer.from(x, 'base64url').equals(raw.subarray(32))) {
      throw new Error('EXN_PRIVATE_KEY không hợp lệ: nửa public key không khớp');
    }
  }
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Key phải là Ed25519');
  return key;
}

export function bodyHash(bodyBuf) {
  if (!bodyBuf || bodyBuf.length === 0) return EMPTY_BODY_HASH;
  return crypto.createHash('sha256').update(bodyBuf).digest('base64url');
}

// 5..128 ký tự [A-Za-z0-9._~-] theo spec
export function newIdempotencyKey(prefix = 'fx') {
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(8).toString('hex')}`;
}

/**
 * 6 header EXN-*. path: path + query đúng như gửi đi; body: đúng các byte gửi đi;
 * idempotencyKey: '' cho GET, khác rỗng cho lệnh ghi; timestamp: ms.
 */
export function signHeaders({ apiKey, privateKey, method, path, body, idempotencyKey = '', timestamp = Date.now() }) {
  const payload = Buffer.from(
    JSON.stringify({
      api_key: apiKey,
      idempotency_key: idempotencyKey,
      timestamp,
      sign_version: 1,
      method: method.toUpperCase(),
      path,
      body_hash: bodyHash(body),
    }),
    'utf8',
  );
  return {
    'EXN-API-KEY': apiKey,
    'EXN-IDEMPOTENCY-KEY': idempotencyKey,
    'EXN-TIMESTAMP': String(timestamp),
    'EXN-SIGN-VERSION': '1',
    'EXN-DATA': payload.toString('base64url'),
    'EXN-SIGN': crypto.sign(null, payload, privateKey).toString('base64url'),
  };
}
