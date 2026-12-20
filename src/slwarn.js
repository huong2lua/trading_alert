import { BRIDGE_DEFAULT_SYMBOL, SL_WARN } from './config.js';
import { OPTION_NAME, SIDES, orderPlans } from './orders.js';

// =====================
// Cảnh báo SL ngắn khi đặt lệnh Close/Good (chỉ thêm 1 dòng vào tin trả lời, lệnh vẫn gửi và SL giữ nguyên).
// SL ngắn = |entry − SL| < SL_WARN[kiểu] × hourRange (indicators/hourrange.js).
// Chuỗi lệnh dán vào bot không ghi kiểu entry => nhớ lệnh Close/Good của các nến gần nhất rồi khớp chiều + entry + SL.
// =====================
export const REMEMBER_CANDLES = 32; // 8 giờ M15

const recent = new Map(); // time nến -> [{ side, opt, entry, sl, hourRange }], cũ -> mới

// r: kết quả analyzeClosedCandle (null khi chưa đủ nến). Nến đã nhớ rồi thì bỏ qua. Không throw
export function rememberPlans(r) {
  if (!r || recent.has(r.time)) return;
  try {
    const plans = orderPlans(r, 1); // TP không dùng tới
    recent.set(
      r.time,
      SIDES.flatMap((side) =>
        Object.keys(SL_WARN).map((opt) => {
          const { entries, sl } = plans[side][opt];
          return { side, opt, entry: entries[0], sl, hourRange: r.hourRange };
        }),
      ),
    );
    while (recent.size > REMEMBER_CANDLES) recent.delete(recent.keys().next().value);
  } catch (err) {
    console.error('[SL] Không nhớ được lệnh của nến:', err.message);
  }
}

// cmd: kết quả parseCommand. Trả dòng cảnh báo, hoặc null (không phải lệnh Close/Good đã nhớ, SL đủ rộng, thiếu dữ liệu)
export function slWarning(cmd) {
  if (cmd?.kind !== 'order' || cmd.sym !== BRIDGE_DEFAULT_SYMBOL || cmd.entries.length !== 1) return null;
  const [entry] = cmd.entries;
  for (const plans of recent.values()) {
    const p = plans.find((x) => x.side === cmd.side && x.entry === entry && x.sl === cmd.sl);
    if (!p) continue;
    const dist = Math.abs(entry - p.sl);
    if (p.hourRange === null || dist >= SL_WARN[p.opt] * p.hourRange) return null;
    return `⚠️ SL ngắn (${OPTION_NAME[p.opt]}): ${dist.toFixed(1)} giá, nến giờ này thường dài ~${p.hourRange.toFixed(1)} giá`;
  }
  return null;
}
