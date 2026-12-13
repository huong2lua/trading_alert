// Client REST tối giản cho Exness API (đối chiếu với src/docs/trading.public.yaml)
import { randomUUID } from 'node:crypto';
import { loadPrivateKey, signedHeaders } from './signer.js';

const TERMINAL = new Set(['confirmed', 'rejected', 'failed']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Giá gửi lên là chuỗi, không quá point_digits chữ số lẻ (tránh 3652.2470000000003).
// digits = null => giữ nguyên chuỗi/số như được truyền vào
export function fmtPrice(x, digits = null) {
  if (typeof x === 'string') return x;
  return digits == null ? String(x) : x.toFixed(digits);
}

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

  async #send(baseUrl, method, path, bodyObj, idempotencyKey = '') {
    const body = bodyObj ? JSON.stringify(bodyObj) : '';
    const headers = signedHeaders({
      apiKey: this.apiKey, key: this.key, method, pathWithQuery: path, body, idempotencyKey,
    });
    if (body) headers['Content-Type'] = 'application/json';

    const url = baseUrl + path;
    let res;
    try {
      res = await fetch(url, { method, headers, body: body || undefined, signal: AbortSignal.timeout(15000) });
    } catch (e) {
      // "fetch failed" không nói gì; lấy lỗi gốc (DNS, TLS, timeout...) để biết hỏng ở đâu
      const c = e.cause || e;
      throw new Error(`Không kết nối được ${url}\n  -> ${c.code || c.name}: ${c.message}`);
    }
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    if (!res.ok) {
      // ErrorResponse theo spec: { code, error_message }
      const code = data?.code ?? data?.error?.code;
      const msg = data?.error_message ?? data?.error?.message;
      const err = new Error(code ? `${method} ${path} -> ${res.status} ${code}${msg && msg !== code ? `: ${msg}` : ''}` : `${method} ${path} -> ${res.status}: ${text}`);
      err.status = res.status;
      err.code = code;
      throw err;
    }
    return data;
  }

  async getAccessPoint() {
    if (this.accessPoint) return this.accessPoint;
    const path = `/v1/trading/access-point?account_id=${encodeURIComponent(this.accountId)}`;
    const data = await this.#send(this.gatewayUrl, 'GET', path);
    if (typeof data?.access_point !== 'string' || !data.access_point) {
      throw new Error('Discovery không trả về access_point: ' + JSON.stringify(data));
    }
    this.accessPoint = data.access_point.replace(/\/$/, '');
    return this.accessPoint;
  }

  // GET bị 429 (giới hạn tính theo giây, vd snapshot/candles 2 req/s) thì đợi 1.1s thử lại 1 lần.
  // Lệnh ghi KHÔNG tự thử lại.
  async get(path) {
    const base = await this.getAccessPoint();
    try {
      return await this.#send(base, 'GET', path);
    } catch (err) {
      if (err.status !== 429) throw err;
      await sleep(1100);
      return this.#send(base, 'GET', path);
    }
  }

  // Lệnh ghi: mỗi request 1 idempotency key (hợp lệ theo spec 5..128 ký tự [A-Za-z0-9._~-]).
  // idem bỏ trống => UUID mới. Gửi lại đúng idem + đúng body thì Exness trả operation cũ, không chạy lần 2
  async #write(method, path, body, idem) {
    return this.#send(await this.getAccessPoint(), method, path, body, idem || randomUUID());
  }

  post(path, body, idem) { return this.#write('POST', path, body, idem); }

  acc(p) { return `/v1/${p.replace('{id}', encodeURIComponent(this.accountId))}`; }

  getAccount()     { return this.get(this.acc('configuration/accounts/{id}/account')); }
  getInstruments() { return this.get(this.acc('configuration/accounts/{id}/instruments')); }
  getLimits()      { return this.get(this.acc('configuration/accounts/{id}/limits')); }

  // Điều kiện giao dịch của 1 mã: volume_min/max/step, point_digits, contract_size...
  getConditions(instrument) {
    return this.get(this.acc(`configuration/accounts/{id}/instruments/${encodeURIComponent(instrument)}/conditions`));
  }

  // Lịch sử nến (getCandleHistory). from bao gồm, to không bao gồm (nhưng thực tế API vẫn trả nến đang chạy).
  // from/to phải là ISO 8601. Dùng from+to hoặc from+count. priceType: 'bid' | 'ask' | 'both'
  getCandles({ instrument, timeframe = 'M15', from, to, count, priceType = 'bid' }) {
    const q = new URLSearchParams({ instrument, timeframe, from: new Date(from).toISOString(), price_type: priceType });
    if (to != null) q.set('to', new Date(to).toISOString());
    if (count != null) q.set('count', String(count));
    return this.get(this.acc(`market-data/accounts/{id}/candles?${q}`));
  }

  // Chỉ trả về nến ĐÃ ĐÓNG trong [from, to): API thực tế trả cả nến đang chạy nên phải tự lọc.
  // digits: làm tròn giá (vàng = 3) để bỏ sai số kiểu 3652.2470000000003
  async getClosedCandles({ instrument, timeframe = 'M15', tfMs = 15 * 60 * 1000, from, to, priceType = 'bid', digits = 3 }) {
    const nowOpen = Math.floor(Date.now() / tfMs) * tfMs; // giờ mở nến đang chạy
    const end = Math.min(to, nowOpen);
    const data = await this.getCandles({ instrument, timeframe, from, to: end, priceType });
    const r = (x) => Number(x.toFixed(digits));
    return (data?.candles ?? [])
      .map((c) => ({ ...c, time: Date.parse(c.time), open: r(c.open), high: r(c.high), low: r(c.low), close: r(c.close) }))
      .filter((c) => c.time >= from && c.time < end);
  }

  // ===== Body request (tách riêng để DRY RUN in ra được mà không gửi) =====

  // OpenPositionRequest: lệnh thị trường. price BẮT BUỘC khi exec_mode = instant (bỏ qua với market);
  // deviation = độ trượt giá chấp nhận, tính bằng point (chỉ dùng khi instant + có price)
  static openPositionBody({ instrument, side, volume, price, deviation, sl, tp, digits, comment }) {
    const b = { instrument, side, volume: String(volume) };
    if (price != null) b.price = fmtPrice(price, digits);
    if (price != null && deviation != null) b.deviation = String(deviation);
    if (sl != null) b.stop_loss_price = fmtPrice(sl, digits);
    if (tp != null) b.take_profit_price = fmtPrice(tp, digits);
    if (comment) b.comment = comment;
    return b;
  }

  // NewLimitOrderRequest / NewStopOrderRequest
  static pendingBody({ type = 'limit', instrument, side, volume, price, sl, tp, digits, comment }) {
    const b = { type, instrument, side, volume: String(volume), price: fmtPrice(price, digits) };
    if (sl != null) b.stop_loss_price = fmtPrice(sl, digits);
    if (tp != null) b.take_profit_price = fmtPrice(tp, digits);
    if (comment) b.comment = comment;
    return b;
  }

  // NewSltpOrderRequest: gắn SL/TP cho position chưa có lệnh sltp
  static sltpBody({ positionId, sl, tp, digits }) {
    const b = { type: 'sltp', position_id: String(positionId) };
    if (sl != null) b.stop_loss_price = fmtPrice(sl, digits);
    if (tp != null) b.take_profit_price = fmtPrice(tp, digits);
    return b;
  }

  // ModifyOrderRequest: trường bỏ trống = không đổi, null = xoá SL/TP
  static modifyBody({ price, sl, tp, digits }) {
    const b = {};
    if (price != null) b.price = fmtPrice(price, digits);
    if (sl !== undefined) b.stop_loss_price = sl === null ? null : fmtPrice(sl, digits);
    if (tp !== undefined) b.take_profit_price = tp === null ? null : fmtPrice(tp, digits);
    return b;
  }

  // ===== Lệnh ghi (đều trả ACK { operation_id, status: 'accepted' }) =====

  // idem (tuỳ chọn) ở mọi lệnh ghi: xem #write
  openPosition(args, idem) {
    return this.post(this.acc('trading/accounts/{id}/positions'), ExnessClient.openPositionBody(args), idem);
  }

  // Lệnh chờ: type = 'limit' | 'stop'
  placePending(args, idem) {
    return this.post(this.acc('trading/accounts/{id}/orders'), ExnessClient.pendingBody(args), idem);
  }

  // Đặt SL/TP cho position bằng lệnh sltp mới
  setPositionSltp(args, idem) {
    return this.post(this.acc('trading/accounts/{id}/orders'), ExnessClient.sltpBody(args), idem);
  }

  // Sửa lệnh chờ hoặc lệnh sltp (PATCH)
  modifyOrder(orderId, args, idem) {
    return this.#write('PATCH', this.acc(`trading/accounts/{id}/orders/${encodeURIComponent(orderId)}`), ExnessClient.modifyBody(args), idem);
  }

  // Huỷ lệnh chờ hoặc lệnh sltp
  cancelOrder(orderId, idem) {
    return this.#write('DELETE', this.acc(`trading/accounts/{id}/orders/${encodeURIComponent(orderId)}`), undefined, idem);
  }

  // Query đóng position: volume (bỏ trống = đóng hết), price + deviation (point) cho exec_mode instant
  static closeQuery({ volume, price, deviation, digits } = {}) {
    const q = new URLSearchParams();
    if (volume != null) q.set('volume', String(volume));
    if (price != null) q.set('price', fmtPrice(price, digits));
    if (price != null && deviation != null) q.set('deviation', String(deviation));
    const s = q.toString();
    return s ? `?${s}` : '';
  }

  // Đóng position. Tham số nằm ở query, DELETE không có body
  closePosition(positionId, opts = {}, idem) {
    return this.#write('DELETE', this.acc(`trading/accounts/{id}/positions/${encodeURIComponent(positionId)}`) + ExnessClient.closeQuery(opts), undefined, idem);
  }

  getSnapshot() { return this.get(this.acc('trading/accounts/{id}/snapshot')); }

  // Trạng thái 1 operation: pending | confirmed | rejected | failed
  getOperation(operationId) {
    return this.get(this.acc(`trading/accounts/{id}/operations/${encodeURIComponent(operationId)}`));
  }

  // Query lịch sử: có cursor thì chỉ gửi cursor + limit (spec cấm kèm bộ lọc khác)
  static historyQuery({ from, to, cursor, limit, instrument, orderState, dealType } = {}) {
    const q = new URLSearchParams();
    if (cursor) q.set('cursor', cursor);
    else {
      if (from != null) q.set('from', new Date(from).toISOString());
      if (to != null) q.set('to', new Date(to).toISOString());
      if (instrument) q.set('instrument', instrument);
      if (orderState) q.set('order_state', orderState);
      if (dealType) q.set('deal_type', dealType);
    }
    if (limit != null) q.set('limit', String(limit));
    const s = q.toString();
    return s ? `?${s}` : '';
  }

  // Lệnh đã đóng (filled/cancelled/rejected): { items: [{ event_time, order }], next_cursor, has_more }
  getOrdersHistory(q) { return this.get(this.acc('history/accounts/{id}/orders') + ExnessClient.historyQuery(q)); }

  // Deal (open/close/balance/...): { items: [{ event_time, deal }], next_cursor, has_more }
  getDealsHistory(q) { return this.get(this.acc('history/accounts/{id}/deals') + ExnessClient.historyQuery(q)); }

  // WebSocket: stream = 'events' | 'ticks'. Handshake ký như GET, path ký phải đúng path WS (không query).
  // Ký mới mỗi lần kết nối vì timestamp phải sát giờ server
  async wsParams(stream) {
    const path = this.acc(`server-events/accounts/{id}/ws/${stream}`);
    const base = await this.getAccessPoint();
    const headers = signedHeaders({ apiKey: this.apiKey, key: this.key, method: 'GET', pathWithQuery: path });
    return { url: base.replace(/^http/i, 'ws') + path, headers };
  }

  // Trạng thái operation: pending -> confirmed | rejected | failed (kèm error_code, error_message)
  async waitOperation(operationId, { intervalMs = 1000, timeoutMs = 30000 } = {}) {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const op = await this.getOperation(operationId);
      if (TERMINAL.has(op?.status)) return op;
      if (Date.now() > end) throw new Error(`Hết thời gian chờ operation ${operationId}`);
      await sleep(intervalMs);
    }
  }
}
