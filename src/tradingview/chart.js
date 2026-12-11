import { Emitter } from './emitter.js';
import { TradingViewError } from './errors.js';
import { createSessionId } from './protocol.js';

/**
 * Một chart (một mã + một khung thời gian) trên TradingViewClient; tạo bằng client.createChart().
 * Sự kiện:
 * - 'symbolLoaded' (thông tin mã: pro_name, pricescale, timezone...)
 * - 'update' (mảng khoá vừa đổi; '$prices' = nến)
 * - 'seriesCompleted' ({ status, dataCompleted, raw }): server gửi xong một đợt nến
 * - 'error' (TradingViewError: SYMBOL_ERROR, SERIES_ERROR, CRITICAL_ERROR, DISCONNECTED)
 */
export class ChartSession extends Emitter {
  id = createSessionId('cs');
  client;
  #bars = []; // nến đã đóng băng (Object.freeze), cũ -> mới
  #maxBars = Infinity; // setMarket({ maxBars }): chỉ giữ chừng ấy nến mới nhất
  #marketSet = false;
  #deleted = false;

  constructor(client) {
    super();
    this.client = client;
    client.registerSession(this.id, {
      onPacket: (packet) => this.#onPacket(packet),
      onClose: (error, expected) => this.#onClientClose(error, expected),
    });
    client.send('chart_create_session', [this.id]);
  }

  /** Bản sao danh sách nến { time (Unix giây), open, high, low, close, volume }, cũ -> mới; phần tử cuối là nến đang chạy */
  get candles() {
    return this.#bars.slice();
  }

  /** Nến mới nhất (nến đang chạy nếu thị trường mở), chưa có thì undefined. Không copy cả mảng */
  get lastCandle() {
    return this.#bars.at(-1);
  }

  get candleCount() {
    return this.#bars.length;
  }

  /**
   * Tải mã, gọi 1 lần cho mỗi chart, vd setMarket('OANDA:XAUUSD', { timeframe: '15', count: 300 }) (timeframe: '1', '15', '60', 'D', 'W'...).
   * maxBars (tùy chọn): chỉ giữ chừng ấy nến mới nhất, nến cũ hơn bị bỏ sau mỗi gói tin => chart chạy nhiều tuần không phình mảng.
   * Không dùng chung với fetchMore (nến cũ vừa xin thêm sẽ bị cắt ngay).
   */
  setMarket(symbol, { timeframe = 'D', count = 100, maxBars = Infinity } = {}) {
    this.#assertAlive();
    if (!symbol) throw new TradingViewError('INVALID_ARGUMENT', 'Thiếu symbol');
    if (maxBars !== Infinity && !(Number.isInteger(maxBars) && maxBars > 0)) {
      throw new TradingViewError('INVALID_ARGUMENT', 'maxBars phải là số nguyên dương');
    }
    if (this.#marketSet) throw new TradingViewError('INVALID_STATE', 'setMarket chỉ gọi 1 lần cho mỗi chart');
    this.#marketSet = true;
    this.#maxBars = maxBars;
    this.client.send('resolve_symbol', [this.id, 'ser_1', `=${JSON.stringify({ symbol, adjustment: 'splits' })}`]);
    this.client.send('create_series', [this.id, '$prices', 's1', 'ser_1', timeframe, count]);
  }

  /** Xin thêm `count` nến cũ hơn */
  fetchMore(count = 1) {
    this.#assertAlive();
    this.client.send('request_more_data', [this.id, '$prices', count]);
  }

  /** Xoá chart trên server. Gọi nhiều lần không sao */
  delete() {
    if (this.#deleted) return;
    if (!this.client.isClosed) this.client.send('chart_delete_session', [this.id]);
    this.#dispose();
  }

  #dispose() {
    this.#deleted = true;
    this.client.unregisterSession(this.id);
  }

  // Kết nối đóng: báo lỗi DISCONNECTED, trừ khi do chính mình gọi client.close()
  #onClientClose(error, expected) {
    if (this.#deleted) return;
    this.#dispose();
    if (!expected) this.emit('error', error);
  }

  #assertAlive() {
    if (this.#deleted) throw new TradingViewError('INVALID_STATE', 'Chart đã bị xoá');
  }

  #onPacket(packet) {
    const [, target] = packet.p;
    switch (packet.m) {
      case 'symbol_resolved':
        this.emit('symbolLoaded', { series_id: target, ...packet.p[2] });
        return;
      case 'timescale_update':
      case 'du': {
        const data = packet.p[1] ?? {};
        if (data.$prices) this.#updateCandles(data.$prices);
        this.emit('update', Object.keys(data));
        return;
      }
      case 'series_completed': {
        const details = packet.p[4] ?? {};
        this.emit('seriesCompleted', { status: String(packet.p[2] ?? ''), dataCompleted: details.data_completed, raw: packet.p });
        return;
      }
      case 'symbol_error':
        this.emit('error', new TradingViewError('SYMBOL_ERROR', `(${String(target)}) Lỗi mã: ${String(packet.p[2])}`, { details: packet.p }));
        return;
      case 'series_error':
        this.emit('error', new TradingViewError('SERIES_ERROR', `Lỗi series: ${String(packet.p[3])}`, { details: packet.p }));
        return;
      case 'critical_error':
        this.emit('error', new TradingViewError('CRITICAL_ERROR', `Lỗi nghiêm trọng: ${String(packet.p[1])}`, { details: packet.p }));
        return;
      default:
    }
  }

  // Mỗi nến server gửi: { i: chỉ số, v: [time, open, high, low, close, volume] }; cùng time thì bản sau ghi đè.
  // Thường chỉ thêm nến mới hoặc thay nến cuối (nến đang chạy). Có nến cũ hơn (fetchMore, server gửi lại cả chuỗi)
  // thì sắp xếp lại 1 lần cho cả gói.
  #updateCandles(prices) {
    const bars = this.#bars;
    let unsorted = false;
    for (const { v } of prices.s ?? []) {
      const [time, open, high, low, close, volume] = v;
      const bar = Object.freeze({ time, open, high, low, close, volume: volume ?? 0 });
      const last = bars.at(-1);
      if (!last || time > last.time) bars.push(bar);
      else if (time === last.time) bars[bars.length - 1] = bar;
      else {
        bars.push(bar);
        unsorted = true;
      }
    }
    // Map giữ bản ghi sau cùng của mỗi time
    if (unsorted) this.#bars = [...new Map(bars.map((b) => [b.time, b])).values()].sort((a, b) => a.time - b.time);
    // maxBars: bỏ nến cũ nhất, giữ đúng cửa sổ mới nhất như lúc vừa kết nối tải về
    const extra = this.#bars.length - this.#maxBars;
    if (extra > 0) this.#bars.splice(0, extra);
  }
}
