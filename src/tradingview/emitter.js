// Bộ phát sự kiện nhỏ dùng chung cho client và chart.
// Khác EventEmitter của Node: 'error' không có ai nghe thì chỉ console.error (không throw),
// và listener ném lỗi (kể cả async) không làm sập process.
export class Emitter {
  #listeners = new Map();

  /** Thêm listener, trả về hàm gỡ nó */
  on(event, listener) {
    let set = this.#listeners.get(event);
    if (!set) this.#listeners.set(event, (set = new Set()));
    set.add(listener);
    return () => this.off(event, listener);
  }

  off(event, listener) {
    this.#listeners.get(event)?.delete(listener);
  }

  hasListeners(event) {
    return (this.#listeners.get(event)?.size ?? 0) > 0;
  }

  emit(event, ...args) {
    const set = this.#listeners.get(event);
    if (!set?.size) {
      if (event === 'error') console.error('[tradingview]', ...args);
      return;
    }
    for (const listener of [...set]) {
      try {
        const result = listener(...args);
        if (result && typeof result.then === 'function') {
          result.then(undefined, (err) => console.error('[tradingview] Listener lỗi:', err));
        }
      } catch (err) {
        console.error('[tradingview] Listener lỗi:', err);
      }
    }
  }
}
