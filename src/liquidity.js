import { getCandlesMany } from './tradingview/index.js';
import { SYMBOL, credentials, NY_SESSION_START, NY_SESSION_END } from './config.js';
import { round } from './utils.js';
import { NY_TZ, pad2, zonedParts } from './time.js';

const DAY = 86400; // giây
const nyHour = (ms) => zonedParts(ms, NY_TZ).hour;
// Ngày giao dịch hiển thị theo giờ NY (nến D1/W1 của OANDA mở lúc 17:00 NY)
const ddmm = (d) => {
  const p = zonedParts(d, NY_TZ);
  return `${pad2(p.day)}/${pad2(p.month)}`;
};
const toDate = (sec) => new Date(sec * 1000); // time của TradingView là Unix giây

const hl = (list) =>
  list.length
    ? { high: round(Math.max(...list.map((c) => c.high))), low: round(Math.min(...list.map((c) => c.low))) }
    : null;

// Nến cuối đã qua giờ đóng (thị trường nghỉ, cuối tuần) thì chính nó là phiên/tuần vừa xong, còn không thì lấy nến trước
const lastClosed = (list, lengthSec, nowSec) => list.at(nowSec >= list.at(-1).time + lengthSec ? -1 : -2);

/**
 * High/Low phiên D1 vừa xong ("hôm qua"), phiên NY (08:00–17:00 giờ NY) nằm trong phiên đó, và tuần W1 vừa xong.
 * Nến D1 OANDA: 17:00 NY hôm trước → 17:00 NY (24 giờ); nến W1: CN 17:00 → T6 17:00 NY (5 ngày).
 */
export function liquidityLevels(days, weeks, hours, nowSec = Date.now() / 1000) {
  if (days.length < 2 || weeks.length < 2) throw new Error('Thiếu dữ liệu nến D/W');
  const prevDay = lastClosed(days, DAY, nowSec);
  const prevWeek = lastClosed(weeks, 5 * DAY, nowSec);

  const nyCandles = hours.filter((c) => {
    if (c.time < prevDay.time || c.time >= prevDay.time + DAY) return false;
    const h = nyHour(c.time * 1000);
    return h >= NY_SESSION_START && h < NY_SESSION_END;
  });

  return {
    day: { ...hl([prevDay]), date: toDate(prevDay.time + DAY) }, // nến D1 mở 17:00 NY hôm trước => ngày giao dịch là hôm sau
    ny: hl(nyCandles),
    week: { ...hl([prevWeek]), from: toDate(prevWeek.time + DAY), to: toDate(prevWeek.time + 5 * DAY) }, // T2 → T6
  };
}

export async function getLiquidityLevels() {
  const q = (timeframe, count) => ({ symbol: SYMBOL, timeframe, count, credentials });
  const [days, weeks, hours] = await getCandlesMany([q('D', 3), q('W', 3), q('60', 120)]); // 1 kết nối cho cả 3
  return liquidityLevels(days, weeks, hours);
}

const code = (v) => (v === null || v === undefined ? '-' : `<code>${v}</code>`);

export function formatLiqMessage(lv) {
  return [
    '💧 <b>XAUUSD Liquidity</b>',
    `📅 Hôm qua (${ddmm(lv.day.date)}):`,
    `High ${code(lv.day.high)} · Low ${code(lv.day.low)}`,
    `🗽 NY hôm qua (${NY_SESSION_START}h–${NY_SESSION_END}h NY):`,
    `High ${code(lv.ny?.high)} · Low ${code(lv.ny?.low)}`,
    `🗓 Tuần trước (${ddmm(lv.week.from)}–${ddmm(lv.week.to)}):`,
    `High ${code(lv.week.high)} · Low ${code(lv.week.low)}`
  ].join('\n');
}
