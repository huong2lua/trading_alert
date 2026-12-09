// Đề xuất entry trong tin M15: src/index.js gọi startAdvisor(), session.js gọi getAdvice() cho mỗi nến vừa đóng.
// Giữ nến khung tín hiệu (~100 ngày M15, giới hạn lịch sử của TradingView) + 600 nến D1 và thống kê lại 6 nút từ đó.
// Tải lại mỗi ngày lúc 17:05 NY (nến D1 vừa đóng). Lỗi thì thử lại sau 5 phút, gấp đôi dần tới 60 phút, giữ số liệu cũ.
// Kết nối TradingView riêng, mở rồi đóng ngay (getCandlesMany), không đụng tới runSession.
import {
  SYMBOL,
  TIMEFRAME,
  credentials,
  ADVISOR_TREND_EMA,
  ADVISOR_NEUTRAL_ATR,
  ADVISOR_SPREAD,
  ADVISOR_REFRESH_NY,
} from '../config.js';
import { getCandlesMany } from '../tradingview/index.js';
import { getExpMin, getTpR } from '../settings.js';
import { NY_TZ, dateKey, zonedParts } from '../time.js';
import { adviseEntry } from './advice.js';
import { buildStats } from './stats.js';
import { prepareDaily, trendAt } from './trend.js';

const TICK_MS = 60_000;
const RETRY_MIN_MS = 5 * 60_000;
const RETRY_MAX_MS = 60 * 60_000;
const MAX_BARS = 20_000; // xin dư, TradingView chỉ trả tới giới hạn lịch sử (~6.500 nến M15)
const D1_COUNT = 600;
const REFRESH_SHIFT_MS = (ADVISOR_REFRESH_NY * 60 + 5) * 60_000; // 17:05

// Kỳ số liệu, đổi lúc 17:05 NY mỗi ngày
const periodKey = (ms) => dateKey(zonedParts(ms - REFRESH_SHIFT_MS, NY_TZ));
const errMsg = (err) => [err?.code, err?.message ?? err].filter(Boolean).join(' ');

/**
 * Tải nến khung `timeframe` (chỉ giữ nến đã đóng) + nến D1 qua 1 kết nối. Dùng chung cho bot và run.js.
 * Trả { bars, d1, fetchedAt, timeframe }
 */
export async function loadAdvisorData({ timeframe = TIMEFRAME, count = MAX_BARS } = {}) {
  const tfSec = Number(timeframe) * 60;
  if (!(tfSec > 0)) throw new Error(`Khung ${timeframe} chưa hỗ trợ (chỉ khung phút, vd 15, 60)`);
  const [bars, d1] = await getCandlesMany([
    { symbol: SYMBOL, timeframe, count, credentials, timeoutMs: 120_000 },
    { symbol: SYMBOL, timeframe: 'D', count: D1_COUNT, credentials, timeoutMs: 30_000 },
  ]);
  const fetchedAt = Date.now();
  return { bars: bars.filter((c) => c.time + tfSec <= fetchedAt / 1000), d1, fetchedAt, timeframe };
}

// Thông số thống kê theo cài đặt hiện tại (TP và thời hạn LIMIT đổi được bằng /tpr, /exp)
export const advisorParams = () => ({
  tpR: getTpR(),
  expMin: getExpMin(),
  spread: ADVISOR_SPREAD,
  trendLen: ADVISOR_TREND_EMA,
  neutral: ADVISOR_NEUTRAL_ATR,
});

let data = null; // { bars, d1, fetchedAt, timeframe } lần tải thành công gần nhất
let daily = null; // prepareDaily(data.d1)
let stats = null;
let building = null; // Promise lúc đang tính thống kê
let refreshing = false;
let lastOkMs = 0;
let retryAt = 0;
let retryMs = RETRY_MIN_MS;
let timer = null;

// Tính lại thống kê từ nến đã tải (không gọi mạng). Đang tính dở thì chờ xong rồi mới tính, để luôn dùng số liệu mới nhất
async function rebuild() {
  while (building) await building.catch(() => {});
  const run = async () => {
    const p = advisorParams();
    const s = await buildStats(data.bars, data.d1, { ...p, d1AsOf: data.fetchedAt / 1000 });
    stats = s;
    console.log(
      `[advisor] Thống kê ${s.days} phiên (${data.bars.length} nến khung ${data.timeframe}): ` +
        `TP ${p.tpR}R, LIMIT ${p.expMin ? `${p.expMin} phút` : 'GTC'}, ${s.ms} ms`,
    );
  };
  building = run().finally(() => {
    building = null;
  });
  return building;
}

async function refresh() {
  refreshing = true;
  try {
    const d = await loadAdvisorData();
    data = d;
    daily = prepareDaily(d.d1, ADVISOR_TREND_EMA, d.fetchedAt / 1000);
    await rebuild();
    lastOkMs = d.fetchedAt;
    retryAt = 0;
    retryMs = RETRY_MIN_MS;
  } catch (err) {
    retryAt = Date.now() + retryMs;
    console.error(
      `[advisor] Tải nến/tính thống kê lỗi: ${errMsg(err)} | thử lại sau ${retryMs / 60_000} phút` +
        (stats ? ' | đang dùng số liệu cũ' : ''),
    );
    retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
  } finally {
    refreshing = false;
  }
}

function tick() {
  if (refreshing || Date.now() < retryAt) return;
  if (lastOkMs && periodKey(Date.now()) === periodKey(lastOkMs)) return;
  refresh(); // không bao giờ reject
}

/**
 * Đề xuất cho nến vừa đóng r (kết quả analyzeClosedCandle). Đồng bộ, không gọi mạng, không bao giờ throw:
 * chưa có số liệu thì đề xuất thiếu phần đó; lỗi thì trả null (tin vẫn gửi, chỉ không có mục đề xuất).
 */
export function getAdvice(r) {
  if (!r) return null;
  try {
    const p = advisorParams();
    // /tpr hoặc /exp vừa đổi => tính lại ngầm từ nến đã có; tin này vẫn dùng thống kê cũ
    if (stats && data && !building && !refreshing && (stats.params.tpR !== p.tpR || stats.params.expMin !== p.expMin)) {
      rebuild().catch((err) => console.error('[advisor] Tính lại thống kê lỗi:', errMsg(err)));
    }
    const trend = daily ? trendAt(daily, r.close, Date.now() / 1000, ADVISOR_NEUTRAL_ATR) : null;
    return adviseEntry(r, { trend, stats });
  } catch (err) {
    console.error('[advisor] Lỗi tạo đề xuất:', errMsg(err));
    return null;
  }
}

export function startAdvisor() {
  if (timer) return;
  console.log(
    `[advisor] Bật đề xuất entry: xu hướng D1 EMA${ADVISOR_TREND_EMA} ±${ADVISOR_NEUTRAL_ATR} ATR, ` +
      `spread ${ADVISOR_SPREAD}, tải lại ${ADVISOR_REFRESH_NY}:05 NY mỗi ngày`,
  );
  timer = setInterval(tick, TICK_MS);
  tick();
}
