// Thống kê 6 nút copy trên lịch sử nến: phát lại từng nến đã đóng như session.js, mô phỏng 6 lệnh như EA.
// Bot chạy lại mỗi ngày (src/advisor/index.js); run.js --check in chi tiết kèm khoảng tin cậy.
import { HISTORY } from '../config.js';
import { analyzeClosedCandle } from '../analyze.js';
import { OPTIONS, SIDES, orderPlans } from '../orders.js';
import { NY_TZ, dateKey, zonedParts } from '../time.js';
import { GROUPS, groupOf } from './advice.js';
import { simulatePlan } from './sim.js';
import { prepareDaily, trendAt } from './trend.js';

const WARMUP = 210; // bỏ các nến đầu: MACD, ATR còn thiếu nến phía trước
const SKIP_LAST = 100; // bỏ các nến cuối: lệnh chưa kịp có kết quả
const BATCH = 250; // mỗi lô bấy nhiêu nến thì nhường event loop (bot vẫn nhận lệnh trade trong lúc tính)
const MIN_HOUR_N = 30; // khung giờ ít mẫu hơn => không hiện % khớp

const nextTick = () => new Promise((resolve) => setImmediate(resolve));
// Phiên vàng: 17:00 NY hôm trước -> 17:00 NY (cộng 7 giờ rồi lấy ngày NY)
const sessionKey = (sec) => dateKey(zonedParts((sec + 7 * 3600) * 1000, NY_TZ));
// Khung 3 giờ theo giờ NY lúc đặt lệnh (0 = 00–03h … 7 = 21–24h), cho % khớp theo giờ (run.js --check)
const hourBucket = (ms) => Math.floor(zonedParts(ms, NY_TZ).hour / 3);

/**
 * bars: nến đã đóng (cũ -> mới) của khung tín hiệu; d1Bars: nến D1 (d1AsOf = lúc tải, xem prepareDaily).
 * Mỗi nến có tín hiệu MACD: dựng 6 lệnh bằng orderPlans, đặt lúc nến sau mở, mô phỏng bằng simulatePlan.
 * EV = R trung bình mỗi tín hiệu (không khớp = 0). Trả:
 * { ms, params: { tpR, expMin }, days,
 *   byGroup: { A|X|N|B|Z|M: { C|G|D: { n, ev } } },
 *   fillByHour: [8 khung 3 giờ NY] { n, C, G, D } (tỉ lệ khớp, cả 2 chiều) hoặc null nếu ít mẫu,
 *   records (keepRecords, cho run.js --check): từng tín hiệu { session, macd, sides: { BUY|SELL: { group, C, G, D } } } }
 */
export async function buildStats(bars, d1Bars, { tpR, expMin, spread = 0, trendLen, neutral, d1AsOf = Infinity, maxHold = 400, keepRecords = false } = {}) {
  const t0 = Date.now();
  const daily = prepareDaily(d1Bars, trendLen, d1AsOf);
  const simOpts = { spread, expSec: expMin > 0 ? expMin * 60 : Infinity, maxHold };
  const acc = {};
  for (const g of GROUPS) {
    acc[g] = {};
    for (const o of OPTIONS) acc[g][o] = { n: 0, sumR: 0 };
  }
  const hours = Array.from({ length: 8 }, () => ({ n: 0, C: 0, G: 0, D: 0 }));
  const sessions = new Set();
  const records = keepRecords ? [] : null;

  const end = bars.length - SKIP_LAST;
  for (let i = WARMUP; i < end; i++) {
    if ((i - WARMUP) % BATCH === 0) await nextTick();
    const r = analyzeClosedCandle(bars.slice(Math.max(0, i - HISTORY + 1), i + 1));
    if (!r?.macdSignal || !(r.atr > 0)) continue;
    const t = bars[i + 1].time; // bot gửi tin khi nến sau mở => lệnh đặt lúc đó
    const trend = trendAt(daily, r.close, t, neutral);
    if (!trend) continue;
    const plans = orderPlans(r, tpR);
    const session = sessionKey(bars[i].time);
    sessions.add(session);
    const rec = records ? { session, macd: r.macdSignal, sides: {} } : null;
    const hour = hours[hourBucket(t * 1000)];
    for (const side of SIDES) {
      const group = groupOf(side, r.macdSignal, trend.dir);
      const out = rec ? (rec.sides[side] = { group }) : null;
      hour.n++;
      for (const o of OPTIONS) {
        const res = simulatePlan(bars, i + 1, plans[side][o], simOpts);
        const a = acc[group][o];
        a.n++;
        a.sumR += res.R;
        if (res.filled) hour[o]++;
        if (out) out[o] = res;
      }
    }
    records?.push(rec);
  }

  const byGroup = {};
  for (const g of GROUPS) {
    byGroup[g] = {};
    for (const o of OPTIONS) {
      const { n, sumR } = acc[g][o];
      byGroup[g][o] = { n, ev: n ? sumR / n : null };
    }
  }
  return {
    ms: Date.now() - t0,
    params: { tpR, expMin }, // index.js so với /tpr, /exp hiện tại để biết khi nào tính lại
    days: sessions.size,
    byGroup,
    fillByHour: hours.map((h) => (h.n >= MIN_HOUR_N ? { n: h.n, C: h.C / h.n, G: h.G / h.n, D: h.D / h.n } : null)),
    records,
  };
}
