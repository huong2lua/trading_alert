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
  #candles = new Map(); // time -> nến
  #symbolInfo;
  #seriesCount = 0;
  #seriesCreated = false;
  #turnaround = 0;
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

  /** Nến đã tải { time (Unix giây), open, high, low, close, volume }, cũ -> mới; phần tử cuối là nến đang chạy */
  get candles() {
    return [...this.#candles.values()].sort((a, b) => a.time - b.time);
  }

  get symbolInfo() {
    return this.#symbolInfo;
  }

  /** Tải mã, vd setMarket('OANDA:XAUUSD', { timeframe: '15', count: 300 }) (timeframe: '1', '15', '60', 'D', 'W'...) */
  setMarket(symbol, { timeframe = 'D', count = 100 } = {}) {
    this.#assertAlive();
    if (!symbol) throw new TradingViewError('INVALID_ARGUMENT', 'Thiếu symbol');
    this.#candles.clear();
    this.#symbolInfo = undefined;
    this.#seriesCount += 1;
    const series = `ser_${this.#seriesCount}`;
    this.client.send('resolve_symbol', [this.id, series, `=${JSON.stringify({ symbol, adjustment: 'splits' })}`]);
    this.#turnaround += 1;
    // modify_series chỉ nhận range rỗng (giữ số nến cũ)
    this.client.send(this.#seriesCreated ? 'modify_series' : 'create_series', [
      this.id, '$prices', `s${this.#turnaround}`, series, timeframe, this.#seriesCreated ? '' : count,
    ]);
    this.#seriesCreated = true;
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
        this.#symbolInfo = { series_id: target, ...packet.p[2] };
        this.emit('symbolLoaded', this.#symbolInfo);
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

  // Mỗi nến server gửi: { i: chỉ số, v: [time, open, high, low, close, volume] }; nến cùng time thì ghi đè (nến đang chạy)
  #updateCandles(prices) {
    for (const bar of prices.s ?? []) {
      const [time, open, high, low, close, volume] = bar.v;
      this.#candles.set(time, { time, open, high, low, close, volume: volume ?? 0 });
    }
  }
}
