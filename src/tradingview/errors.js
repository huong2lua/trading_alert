// Mọi lỗi của module là TradingViewError, phân loại bằng `code`:
// TIMEOUT, CONNECTION_ERROR, AUTH_ERROR, HTTP_ERROR, PROTOCOL_ERROR, DISCONNECTED,
// SYMBOL_ERROR, SERIES_ERROR, CRITICAL_ERROR, NO_DATA, INVALID_ARGUMENT, INVALID_STATE, CALLBACK_ERROR, ABORTED
export class TradingViewError extends Error {
  name = 'TradingViewError';

  constructor(code, message, { cause, details } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.code = code;
    this.details = details; // dữ liệu thô server gửi (nếu có)
  }
}

/** Đổi mọi giá trị bị throw thành TradingViewError */
export function toTvError(err, fallbackCode = 'CONNECTION_ERROR') {
  if (err instanceof TradingViewError) return err;
  if (err instanceof Error) {
    if (err.name === 'AbortError') return new TradingViewError('ABORTED', err.message || 'Đã huỷ', { cause: err });
    return new TradingViewError(fallbackCode, err.message, { cause: err });
  }
  return new TradingViewError(fallbackCode, String(err), { details: err });
}
