import { TV_CAL_URL } from '../config.js';

// ===== Kết quả tin (actual) từ lịch kinh tế TradingView =====
// Feed FF không có actual. TradingView trả JSON có actual, không cần đăng nhập, nhưng phải có Origin

// Các tin Mỹ trong [fromMs, toMs): { title, time (ISO UTC), actual, unit, scale }. Lỗi => throw
export async function fetchTvActuals(fromMs, toMs) {
  const url =
    `${TV_CAL_URL}?from=${new Date(fromMs).toISOString()}&to=${new Date(toMs).toISOString()}` +
    '&countries=US';
  const res = await fetch(url, {
    signal: AbortSignal.timeout(10_000),
    headers: { Origin: 'https://www.tradingview.com', 'User-Agent': 'Mozilla/5.0' },
  });
  if (!res.ok) throw new Error(`TradingView lịch kinh tế ${res.status}`);
  const body = await res.json();
  if (body?.status !== 'ok' || !Array.isArray(body.result)) throw new Error('TradingView lịch kinh tế trả về dữ liệu lạ');

  return body.result
    .filter((e) => Number.isFinite(Date.parse(e.date)))
    .map((e) => ({
      title: String(e.title ?? ''),
      time: new Date(e.date).toISOString(),
      actual: Number.isFinite(e.actual) ? e.actual : null,
      unit: e.unit ?? null,
      scale: e.scale ?? null,
    }));
}

// Tên FF => tên TradingView, cho các tin mà tên hai bên khác hẳn (khoá: tên FF đã chuẩn hoá)
const TV_ALIASES = new Map(
  [
    ['Non-Farm Employment Change', 'Non Farm Payrolls'],
    ['ADP Non-Farm Employment Change', 'ADP Employment Change'],
    ['Unemployment Claims', 'Initial Jobless Claims'],
    ['CPI m/m', 'Inflation Rate MoM'],
    ['CPI y/y', 'Inflation Rate YoY'],
    ['Core CPI m/m', 'Core Inflation Rate MoM'],
    ['Core CPI y/y', 'Core Inflation Rate YoY'],
    ['Core Retail Sales m/m', 'Retail Sales Ex Autos MoM'],
    ['Core Durable Goods Orders m/m', 'Durable Goods Orders Ex Transp MoM'],
    ['Federal Funds Rate', 'Interest Rate'],
    ['Prelim UoM Consumer Sentiment', 'Michigan Consumer Sentiment Prel'],
    ['Revised UoM Consumer Sentiment', 'Michigan Consumer Sentiment Final'],
    ['Prelim UoM Inflation Expectations', 'Michigan Inflation Expectations Prel'],
    ['Revised UoM Inflation Expectations', 'Michigan Inflation Expectations Final'],
    ['Advance GDP q/q', 'GDP Growth Rate QoQ Adv'],
    ['Prelim GDP q/q', 'GDP Growth Rate QoQ 2nd Est'],
    ['Final GDP q/q', 'GDP Growth Rate QoQ Final'],
    ['Advance GDP Price Index q/q', 'GDP Price Index QoQ Adv'],
    ['Philly Fed Manufacturing Index', 'Philadelphia Fed Manufacturing Index'],
  ].map(([ff, tv]) => [normalize(ff), tv]),
);

// "Core PPI m/m" => "core ppi mom"
function normalize(title) {
  return String(title)
    .toLowerCase()
    .replace(/\bm\/m\b/g, 'mom')
    .replace(/\bq\/q\b/g, 'qoq')
    .replace(/\by\/y\b/g, 'yoy')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}
const tokens = (title) => normalize(title).split(' ').filter(Boolean);

// Tin TradingView ứng với 1 tin FF: cùng mốc giờ, chứa đủ mọi từ của tên FF (sau alias), ít từ thừa nhất.
// "PPI m/m" => "PPI MoM" chứ không phải "Core PPI MoM". Không có => null
export function matchActual(ffEvent, tvEvents) {
  const want = tokens(TV_ALIASES.get(normalize(ffEvent.title)) ?? ffEvent.title);
  if (!want.length) return null;
  let best = null;
  let bestExtra = Infinity;
  for (const e of tvEvents) {
    if (e.time !== ffEvent.time) continue;
    const have = new Set(tokens(e.title));
    if (!want.every((w) => have.has(w))) continue;
    const extra = have.size - new Set(want).size;
    if (extra < bestExtra) {
      best = e;
      bestExtra = extra;
    }
  }
  return best;
}

const SCALE = { K: 1e3, M: 1e6, B: 1e9, T: 1e12 };

// Số FF ("0.2%", "195K", "-70.4B", "<0.25%") => số đã nhân hậu tố; không đọc được => null
export function parseFFNumber(s) {
  const m = /^[<>]?\s*(-?\d+(?:\.\d+)?)\s*([KMBT])?\s*%?$/i.exec(String(s ?? '').trim());
  if (!m) return null;
  return Number(m[1]) * (SCALE[m[2]?.toUpperCase()] ?? 1);
}

// Actual TradingView => số cùng thang với parseFFNumber
const tvValue = (tv) => tv.actual * (SCALE[tv.scale] ?? 1);

const decimals = (s) => /\.(\d+)/.exec(String(s ?? ''))?.[1].length ?? 0;

// Hiển thị kiểu FF: -0.1%, 195K, 1.254M; số lẻ ít nhất bằng số FF của tin đó (ref: "0.0%" => 0 hiện "0.0%")
export function formatActual(tv, ref) {
  const n = tv.actual.toFixed(Math.max(decimals(tv.actual), decimals(ref)));
  return `${n}${tv.scale ?? ''}${tv.unit === '%' ? '%' : ''}`;
}

// Tin mà số cao hơn là XẤU cho USD (thất nghiệp, đơn trợ cấp thất nghiệp); còn lại cao hơn là tốt
const INVERSE_USD = /unemployment|jobless|claims/i;

// So actual với dự báo FF: { cmp: 1 | -1 | 0, good: true | false | null } hoặc null khi không có dự báo
export function usdBias(ffEvent, tv) {
  const forecast = parseFFNumber(ffEvent.forecast);
  if (forecast === null || tv?.actual == null) return null;
  const actual = tvValue(tv);
  const eps = 1e-9 * Math.max(1, Math.abs(forecast), Math.abs(actual));
  const cmp = Math.abs(actual - forecast) <= eps ? 0 : actual > forecast ? 1 : -1;
  if (cmp === 0) return { cmp, good: null };
  const higherIsGood = !INVERSE_USD.test(ffEvent.title);
  return { cmp, good: (cmp > 0) === higherIsGood };
}
