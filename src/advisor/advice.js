// Luật đề xuất entry cho tin M15 (hàm thuần). Số liệu và lý do: src/advisor/README.md

/**
 * Nhóm của 1 chiều lệnh theo xu hướng D1 và tín hiệu MACD M15.
 * Chiều theo MACD: A = D1 cùng chiều, X = D1 ngược chiều, N = D1 đi ngang.
 * Chiều ngược MACD: B = D1 cùng chiều lệnh, Z = D1 ngược chiều lệnh, M = D1 đi ngang.
 */
export const GROUP_LABEL = {
  A: 'thuận D1 + MACD',
  X: 'MACD ngược D1',
  N: 'D1 đi ngang',
  B: 'thuận D1, ngược MACD',
  Z: 'ngược D1 + MACD',
  M: 'D1 đi ngang, ngược MACD',
};
export const GROUPS = Object.keys(GROUP_LABEL);

// trendDir: 'BUY' | 'SELL' | null (D1 đi ngang)
export function groupOf(side, macdSignal, trendDir) {
  if (side === macdSignal) return trendDir == null ? 'N' : trendDir === side ? 'A' : 'X';
  return trendDir == null ? 'M' : trendDir === side ? 'B' : 'Z';
}

/**
 * Đề xuất cho nến vừa đóng r (kết quả analyzeClosedCandle).
 * - trend: trendAt(...) (null = chưa có dữ liệu D1); stats: buildStats(...) (null = chưa tính xong)
 * Luật: chiều MACD thuận D1 (nhóm A) => chiều MACD, nút Close. Nhóm X (MACD ngược D1) và N (D1 đi ngang) => chờ.
 * Trả { group, pick: { side, opt } | null, groupStats } (groupStats = EV của 3 nút trong nhóm hiện tại)
 */
export function adviseEntry(r, { trend = null, stats = null } = {}) {
  const macd = r?.macdSignal ?? null;
  const group = macd && trend ? groupOf(macd, macd, trend.dir) : null;
  return {
    group,
    pick: group === 'A' ? { side: macd, opt: 'C' } : null,
    groupStats: group && stats ? { days: stats.days, ...stats.byGroup[group] } : null,
  };
}
