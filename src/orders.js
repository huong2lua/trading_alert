import { DEFAULT_RISK_USD } from './config.js';
import { round } from './utils.js';

// 3 kiểu vào lệnh trên nút copy dưới tin M15: C = Close, G = Good, D = Deep
export const OPTIONS = ['C', 'G', 'D'];
export const OPTION_NAME = { C: 'Close', G: 'Good', D: 'Deep' };
export const SIDES = ['BUY', 'SELL'];

// 1 lệnh { side, entries, sl, tp } với TP = entry đầu ± tpR × khoảng cách tới SL
export function makePlan(side, entries, sl, tpR) {
  const e = entries[0];
  return { side, entries, sl, tp: round(side === 'BUY' ? e + tpR * (e - sl) : e - tpR * (sl - e)) };
}

/**
 * Lệnh của 6 nút copy cho nến vừa đóng r (kết quả analyzeClosedCandle), dùng cho nút copy (outputs/telegram.js).
 * Đọc các key lower…/upper… của calcLevels (indicators/atr.js) theo tên.
 * - Close: entry = giá đóng cửa. Good: entry = close ∓ 0.382 ATR. SL = close ∓ 1 ATR hoặc Low/High nến, lấy mức xa hơn.
 * - Deep: 2 entry close ∓ 0.786 ATR và ∓ 1 ATR, SL ∓ 2 ATR (R chia đôi khi gửi lệnh).
 * - TP = entry đầu ± tpR × khoảng cách tới SL.
 * Trả về { BUY: { C, G, D }, SELL: { C, G, D } }, mỗi lệnh { side, entries, sl, tp }.
 */
export function orderPlans(r, tpR) {
  const plan = (side, entries, sl) => makePlan(side, entries, sl, tpR);
  const stopBuy = Math.min(r.lower1000, r.low);
  const stopSell = Math.max(r.upper1000, r.high);
  return {
    BUY: {
      C: plan('BUY', [r.close], stopBuy),
      G: plan('BUY', [r.lower0382], stopBuy),
      D: plan('BUY', [r.lower0786, r.lower1000], r.lower2000),
    },
    SELL: {
      C: plan('SELL', [r.close], stopSell),
      G: plan('SELL', [r.upper0382], stopSell),
      D: plan('SELL', [r.upper0786, r.upper1000], r.upper2000),
    },
  };
}

// Chuỗi copy đúng cú pháp lệnh bot (xem parseCommand trong src/bridge/command.js).
// risk: R ghi trong lệnh (nút copy dùng mặc định, hẹn /cisd có thể ghi R riêng)
export const orderText = (p, risk = DEFAULT_RISK_USD) => `${p.side} ${p.entries.join('-')} SL ${p.sl} TP ${p.tp} R${risk}`;
