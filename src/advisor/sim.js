// Mô phỏng lệnh của nút copy trên nến lịch sử, theo đúng cách EA đặt lệnh (PlaceSignalOrder trong mt5/ea.mq5).
// Hàm thuần, không gọi mạng.
//
// Giả định:
// - Lệnh được đặt ở giá mở của nến j0 (bot gửi tin ngay khi nến mới mở).
// - Giá TradingView là bid, ask = bid + spread.
//   BUY khớp khi ask ≤ entry, chạm SL khi bid ≤ SL, chạm TP khi bid ≥ TP.
//   SELL khớp khi bid ≥ entry, chạm SL khi ask ≥ SL, chạm TP khi ask ≤ TP.
// - Như EA: giá đã qua entry theo hướng có lợi (BUY: entry > ask, SELL: entry < bid) thì vào MARKET, lot tính theo
//   giá khớp; còn lại đặt LIMIT, hết hạn sau expSec giây (Infinity = GTC).
// - Trong 1 nến giá đi O→L→H→C nếu nến tăng (close ≥ open), O→H→L→C nếu nến giảm. Khoảng trống giữa 2 nến
//   (cuối tuần, nghỉ 17–18h NY) khớp ở giá mở nến sau.
// - Đã khớp mà sau maxHold nến chưa chạm SL/TP (hoặc hết dữ liệu) thì tính theo giá đóng nến cuối.
//
// R = lãi/lỗ theo rủi ro của lệnh (lot tính từ khoảng cách entry–SL như CalcLotForRisk): chạm SL = −1, chạm TP = +TP_R.

const NOT_FILLED = Object.freeze({ filled: false, R: 0 });

/** Một lệnh: { side: 'BUY' | 'SELL', entry, sl, tp }. Trả { filled, R } */
export function simulateOrder(bars, j0, { side, entry, sl, tp }, { spread = 0, expSec = Infinity, maxHold = 400 } = {}) {
  if (j0 >= bars.length) return NOT_FILLED;
  const buy = side === 'BUY';
  const fillAt = buy ? entry - spread : entry; // mức bid làm LIMIT khớp
  const slAt = buy ? sl : sl - spread; // mức bid chạm SL
  const tpAt = buy ? tp : tp - spread; // mức bid chạm TP
  const expireAt = bars[j0].time + expSec;
  let filled = false;
  let fillPx = 0; // giá khớp (BUY: ask, SELL: bid)
  let risk = 0; // khoảng cách giá dùng để tính lot
  let fillBar = -1;
  let k = j0;

  const close = (bid) => ({ filled: true, R: (buy ? bid - fillPx : fillPx - (bid + spread)) / risk });

  const open = bars[j0].open;
  if (buy ? entry > open + spread : entry < open) {
    fillPx = buy ? open + spread : open;
    if (buy ? sl >= fillPx : sl <= fillPx) return NOT_FILLED; // EA từ chối: giá đã chạm/vượt SL
    filled = true;
    fillBar = j0;
    risk = Math.abs(fillPx - sl);
  }

  // Giá đi từ a tới b (gap = nhảy giữa 2 nến, khớp ở b). Trả kết quả khi lệnh đóng, null nếu chưa
  const move = (a, b, gap) => {
    if (a === b) return null;
    const down = b < a;
    if (!filled) {
      if (buy ? !down || b > fillAt : down || b < fillAt) return null;
      filled = true;
      fillBar = k;
      fillPx = gap ? (buy ? Math.min(entry, b + spread) : Math.max(entry, b)) : entry;
      risk = Math.abs(entry - sl); // lot đã tính theo entry lúc đặt LIMIT
      // phần còn lại của đoạn giá có thể chạm SL luôn
      return (buy ? b <= slAt : b >= slAt) ? close(gap ? b : slAt) : null;
    }
    if (buy ? down && b <= slAt : !down && b >= slAt) return close(gap ? b : slAt);
    if (buy ? !down && b >= tpAt : down && b <= tpAt) return close(gap ? b : tpAt);
    return null;
  };

  let px = open;
  for (; k < bars.length; k++) {
    const c = bars[k];
    if (!filled && c.time >= expireAt) return NOT_FILLED;
    if (filled && k - fillBar > maxHold) return close(bars[k - 1].close);
    if (k > j0) {
      const done = move(px, c.open, true);
      if (done) return done;
      px = c.open;
    }
    for (const p of c.close >= c.open ? [c.low, c.high, c.close] : [c.high, c.low, c.close]) {
      const done = move(px, p, false);
      if (done) return done;
      px = p;
    }
  }
  return filled ? close(bars[bars.length - 1].close) : NOT_FILLED;
}

/** Lệnh của 1 nút ({ side, entries, sl, tp } từ orderPlans): nhiều entry thì R chia đều như toEaLines. Trả { filled, R } */
export function simulatePlan(bars, j0, plan, opts) {
  const n = plan.entries.length;
  let filled = false;
  let R = 0;
  for (const entry of plan.entries) {
    const res = simulateOrder(bars, j0, { side: plan.side, entry, sl: plan.sl, tp: plan.tp }, opts);
    if (res.filled) {
      filled = true;
      R += res.R / n;
    }
  }
  return { filled, R };
}
