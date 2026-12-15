// Client REST tối giản cho Exness Trader API, chỉ đọc nến (lấy từ nhánh feat/exness, bỏ phần đặt lệnh).
// Đã kiểm chứng chạy thật: from/to PHẢI là chuỗi ISO 8601 (epoch bị lỗi 3004), API trả cả nến đang chạy dù `to`
// là exclusive, tối đa 1000 nến/request, candles 2 req/s (vượt => 429 code 3015).
import { loadPrivateKey, signedHeaders } from './signer.js';
import {
  EXNESS_GATEWAY_URL,
  EXNESS_API_KEY,
  EXNESS_PRIVATE_KEY,
  EXNESS_ACCOUNT_ID,
} from '../config.js';
import { sleep } from '../utils.js';

export class ExnessClient {
  constructor({ gatewayUrl, apiKey, privateKey, accountId }) {
    if (!gatewayUrl || !apiKey || !privateKey || !accountId) {
      throw new Error('Thiếu EXNESS_GATEWAY_URL / EXNESS_API_KEY / EXNESS_PRIVATE_KEY / EXNESS_ACCOUNT_ID');
    }
    this.gatewayUrl = gatewayUrl.replace(/\/$/, '');
    this.apiKey = apiKey;
    this.key = loadPrivateKey(privateKey);
    this.accountId = accountId;
    this.accessPoint = null; // cache, vì discovery bị giới hạn tần suất
  }

  async #send(baseUrl, path) {
    const headers = signedHeaders({ apiKey: this.apiKey, key: this.key, method: 'GET', pathWithQuery: path });
    const url = baseUrl + path;
    let res;
    try {
      res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
    } catch (e) {
      // "fetch failed" không nói gì; lấy lỗi gốc (DNS, TLS, timeout...) để biết hỏng ở đâu
      const c = e.cause || e;
      throw new Error(`Không kết nối được ${url}\n  -> ${c.code || c.name}: ${c.message}`);
    }
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    if (!res.ok) {
      // ErrorResponse theo spec: { code, error_message }
      const code = data?.code ?? data?.error?.code;
      const msg = data?.error_message ?? data?.error?.message;
      const err = new Error(code ? `GET ${path} -> ${res.status} ${code}${msg && msg !== code ? `: ${msg}` : ''}` : `GET ${path} -> ${res.status}: ${text}`);
      err.status = res.status;
      err.code = code;
      throw err;
    }
    return data;
  }

  async getAccessPoint() {
    if (this.accessPoint) return this.accessPoint;
    const path = `/v1/trading/access-point?account_id=${encodeURIComponent(this.accountId)}`;
    const data = await this.#send(this.gatewayUrl, path);
    if (typeof data?.access_point !== 'string' || !data.access_point) {
      throw new Error('Discovery không trả về access_point: ' + JSON.stringify(data));
    }
    this.accessPoint = data.access_point.replace(/\/$/, '');
    return this.accessPoint;
  }

  // Bị 429 (giới hạn tính theo giây, vd candles 2 req/s) thì đợi 1.1s thử lại 1 lần
  async get(path) {
    const base = await this.getAccessPoint();
    try {
      return await this.#send(base, path);
    } catch (err) {
      if (err.status !== 429) throw err;
      await sleep(1100);
      return this.#send(base, path);
    }
  }

  acc(p) {
    return `/v1/${p.replace('{id}', encodeURIComponent(this.accountId))}`;
  }

  // Lịch sử nến (getCandleHistory). from bao gồm, to không bao gồm (nhưng thực tế API vẫn trả nến đang chạy).
  // from/to (ms hoặc Date) được gửi dạng ISO 8601. priceType: 'bid' | 'ask' | 'both'
  getCandles({ instrument, timeframe = 'M15', from, to, count, priceType = 'bid' }) {
    const q = new URLSearchParams({ instrument, timeframe, from: new Date(from).toISOString(), price_type: priceType });
    if (to != null) q.set('to', new Date(to).toISOString());
    if (count != null) q.set('count', String(count));
    return this.get(this.acc(`market-data/accounts/{id}/candles?${q}`));
  }

  // Chỉ trả về nến ĐÃ ĐÓNG trong [from, to) (time = giờ mở nến, ms), cũ -> mới. API trả cả nến đang chạy nên phải tự lọc.
  // digits: làm tròn giá (vàng = 3) để bỏ sai số kiểu 3652.2470000000003
  async getClosedCandles({ instrument, timeframe = 'M15', tfMs = 15 * 60_000, from, to, priceType = 'bid', digits = 3 }) {
    const nowOpen = Math.floor(Date.now() / tfMs) * tfMs; // giờ mở nến đang chạy
    const end = Math.min(to, nowOpen);
    if (end <= from) return [];
    const data = await this.getCandles({ instrument, timeframe, from, to: end, priceType });
    const r = (x) => Number(x.toFixed(digits));
    return (data?.candles ?? [])
      .map((c) => ({ ...c, time: Date.parse(c.time), open: r(c.open), high: r(c.high), low: r(c.low), close: r(c.close) }))
      .filter((c) => c.time >= from && c.time < end);
  }
}

let client = null;

// Client dùng chung, đọc EXNESS_* trong config (thiếu biến => throw)
export function getClient() {
  client ??= new ExnessClient({
    gatewayUrl: EXNESS_GATEWAY_URL,
    apiKey: EXNESS_API_KEY,
    privateKey: EXNESS_PRIVATE_KEY,
    accountId: EXNESS_ACCOUNT_ID,
  });
  return client;
}
