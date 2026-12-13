// Hàm tính thuần dùng chung trình duyệt và server (src/webtrade/trade.js kiểm tra lại mọi lệnh bằng chính các hàm này).
// Không dùng DOM hay API riêng của Node. info = thông số mã đã chuẩn hoá (market.js normalizeInfo)
const EPS = 1e-9;

export const roundTo = (x, d) => Number(Number(x).toFixed(d));
export const fmtVolume = (v, info) => Number(v).toFixed(info.volDecimals);
export const fmtPrice = (p, info) => Number(p).toFixed(info.digits);
export const pointOf = (info) => 10 ** -info.digits;

// Giá mở lệnh / đóng lệnh theo chiều: mua mở ở Ask, đóng ở Bid; bán ngược lại. t = { bid, ask }
export const openPriceOf = (side, t) => (side === 'buy' ? t.ask : t.bid);
export const closePriceOf = (side, t) => (side === 'buy' ? t.bid : t.ask);

// Lỗi khối lượng (câu tiếng Việt) hoặc null. maxVolume = trần lot của server (EXNESS_MAX_VOLUME), null = bỏ qua
export function volumeError(v, info, maxVolume = null) {
  if (!Number.isFinite(v) || v <= 0) return 'Khối lượng không hợp lệ';
  if (v < info.volMin - EPS) return `Khối lượng tối thiểu ${fmtVolume(info.volMin, info)}`;
  if (v > info.volMax + EPS) return `Khối lượng tối đa ${fmtVolume(info.volMax, info)}`;
  if (maxVolume != null && v > maxVolume + EPS) return `Vượt trần ${maxVolume} lot mỗi lệnh`;
  const steps = (v - info.volMin) / info.volStep;
  if (Math.abs(steps - Math.round(steps)) > 1e-6) return `Khối lượng phải theo bước ${fmtVolume(info.volStep, info)}`;
  return null;
}

// Lot theo rủi ro, cùng công thức calcLot của /ex (src/exness/trader.js):
// risk / (khoảng cách SL × contract_size × tỷ giá quote -> tiền tài khoản), làm tròn XUỐNG theo volume_step tính từ volume_min.
// Trả { lot, raw, actual } (actual = số tiền mất thật nếu chạm SL với lot đã làm tròn) hoặc { error }
export function lotForRisk(risk, dist, info, rate = 1, maxVolume = null) {
  if (!(risk > 0)) return { error: 'Rủi ro $ phải lớn hơn 0' };
  if (!(dist > 0)) return { error: 'Cần SL để tính lot theo rủi ro' };
  if (!(rate > 0)) return { error: 'Chưa có tỷ giá quy đổi sang tiền tài khoản' };
  const raw = risk / (dist * info.contractSize * rate);
  if (!(raw >= info.volMin - EPS)) {
    return { error: `Rủi ro quá nhỏ: cần ${raw.toFixed(4)} lot, tối thiểu ${fmtVolume(info.volMin, info)}`, raw };
  }
  const steps = Math.floor((raw - info.volMin) / info.volStep + 1e-9);
  const lot = roundTo(Math.min(info.volMin + steps * info.volStep, info.volMax), info.volDecimals);
  if (maxVolume != null && lot > maxVolume + EPS) return { error: `Lot ${fmtVolume(lot, info)} vượt trần ${maxVolume} lot mỗi lệnh`, raw };
  return { lot, raw, actual: lot * dist * info.contractSize * rate };
}

// Tỷ giá đổi tiền định giá (quote) sang tiền tài khoản. conv: { rate } | { pair, invert } | null (market.js resolveConv).
// tickOf(mã) -> { bid, ask } | null. Không đổi được => null
export function convRate(conv, tickOf) {
  if (!conv) return null;
  if (conv.rate) return conv.rate;
  const t = tickOf(conv.pair);
  if (!t || !(t.bid > 0) || !(t.ask > 0)) return null;
  const mid = (t.bid + t.ask) / 2;
  return conv.invert ? 1 / mid : mid;
}

// Lãi/lỗ theo giá (chưa gồm swap, phí), tính bằng tiền tài khoản. rate null => null
export function profit(side, volume, open, close, info, rate) {
  if (rate == null || !Number.isFinite(open) || !Number.isFinite(close)) return null;
  const diff = side === 'buy' ? close - open : open - close;
  return diff * volume * info.contractSize * rate;
}

// SL/TP so với giá tham chiếu: lệnh thị trường và sửa vị thế dùng giá ĐÓNG hiện tại (mua: Bid, bán: Ask),
// lệnh chờ dùng giá đặt. sl/tp null = không đặt. Trả câu lỗi hoặc null
export function stopsError(side, ref, sl, tp, digits = null) {
  if (sl != null && !(sl > 0)) return 'SL không hợp lệ';
  if (tp != null && !(tp > 0)) return 'TP không hợp lệ';
  const f = (x) => (digits == null ? String(x) : Number(x).toFixed(digits));
  if (side === 'buy') {
    if (sl != null && sl >= ref) return `Lệnh mua: SL phải thấp hơn ${f(ref)}`;
    if (tp != null && tp <= ref) return `Lệnh mua: TP phải cao hơn ${f(ref)}`;
  } else {
    if (sl != null && sl <= ref) return `Lệnh bán: SL phải cao hơn ${f(ref)}`;
    if (tp != null && tp >= ref) return `Lệnh bán: TP phải thấp hơn ${f(ref)}`;
  }
  return null;
}

// Giá lệnh chờ so với thị trường: Mua Limit dưới Ask, Bán Limit trên Bid, Mua Stop trên Ask, Bán Stop dưới Bid.
// Chưa có giá thị trường (t null) => để Exness kiểm
export function pendingPriceError(type, side, price, t, digits = null) {
  if (!(price > 0)) return 'Giá đặt không hợp lệ';
  if (!t) return null;
  const f = (x) => (digits == null ? String(x) : Number(x).toFixed(digits));
  if (type === 'limit') {
    if (side === 'buy' && price >= t.ask) return `Mua Limit phải đặt dưới giá Ask ${f(t.ask)}`;
    if (side === 'sell' && price <= t.bid) return `Bán Limit phải đặt trên giá Bid ${f(t.bid)}`;
  } else {
    if (side === 'buy' && price <= t.ask) return `Mua Stop phải đặt trên giá Ask ${f(t.ask)}`;
    if (side === 'sell' && price >= t.bid) return `Bán Stop phải đặt dưới giá Bid ${f(t.bid)}`;
  }
  return null;
}

// ===== Phiên giao dịch (trade_sessions: giờ UTC hằng tuần, dạng "Mon, 10:00:00") =====
const DAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
function weekMinute(s) {
  const m = /^([A-Za-z]{3}),?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(String(s ?? '').trim());
  if (!m) return null;
  const day = DAYS[m[1][0].toUpperCase() + m[1].slice(1, 3).toLowerCase()];
  if (day == null) return null;
  return day * 1440 + Number(m[2]) * 60 + Number(m[3]) + (Number(m[4]) || 0) / 60;
}

// true/false = đang trong/ngoài phiên; null = không có dữ liệu phiên (coi như không biết)
export function sessionOpen(info, now = Date.now()) {
  if (info?.tradeMode === 'trading_disabled') return false;
  const list = info?.sessions;
  if (!list?.length) return null;
  const d = new Date(now);
  const t = d.getUTCDay() * 1440 + d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60;
  let known = false;
  for (const s of list) {
    const a = s.week_start_time ? weekMinute(s.week_start_time) : 0;
    const b = s.week_end_time ? weekMinute(s.week_end_time) : 7 * 1440;
    if (a == null || b == null) continue;
    known = true;
    if (s.trade_mode && s.trade_mode !== 'enabled') continue;
    if (a <= b ? t >= a && t < b : t >= a || t < b) return true;
  }
  return known ? false : null;
}
