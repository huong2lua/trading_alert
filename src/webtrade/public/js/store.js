// Trạng thái phía trình duyệt (nhận từ SSE) + pub/sub + cài đặt lưu trong máy (localStorage)
import { convRate, profit as calcProfit, closePriceOf } from './calc.js';

export const S = {
  ready: false,
  bootError: null,
  mode: null, // live | dry | mock | mock-dry
  account: null, // thông tin tài khoản (hello)
  acct: null, // { balance, equity, margin, leverage, currency } cập nhật mỗi 2 giây
  maxVolume: null,
  deviation: null,
  watchlist: [],
  infos: {}, // mã -> thông số (digits, volMin, conv...)
  ticks: {}, // mã -> { bid, ask, time, high, low, dir }
  positions: [],
  orders: [],
  conn: { events: 'off', ticks: 'off' },
  sse: 'connecting', // connecting | open | closed
};

const topics = new Map();
export function on(topic, fn) {
  if (!topics.has(topic)) topics.set(topic, new Set());
  topics.get(topic).add(fn);
  return () => topics.get(topic)?.delete(fn);
}
export function emit(topic, data) {
  for (const fn of [...(topics.get(topic) ?? [])]) {
    try {
      fn(data);
    } catch (err) {
      console.error(`[${topic}]`, err);
    }
  }
}

export const tickOf = (i) => S.ticks[i] ?? null;
export const infoOf = (i) => S.infos[i] ?? null;
export const rateOf = (i) => {
  const info = S.infos[i];
  return info ? convRate(info.conv, tickOf) : null;
};
export const isDry = () => S.mode === 'dry' || S.mode === 'mock-dry';
export const canTrade = () => S.sse === 'open' && S.ready;

// Lãi/lỗ theo giá hiện tại (chưa gồm swap/phí), tiền tài khoản. Chưa có giá hoặc tỷ giá => null
export function positionProfit(p) {
  const info = S.infos[p.instrument];
  const t = S.ticks[p.instrument];
  if (!info || !t) return null;
  return calcProfit(p.side, p.volume, p.openPrice, closePriceOf(p.side, t), info, rateOf(p.instrument));
}
// Tổng lãi/lỗ thả nổi = giá + swap (giống thanh trên cùng của MT5)
export function totalProfit() {
  let sum = 0;
  for (const p of S.positions) {
    const x = positionProfit(p);
    if (x == null) return null;
    sum += x + (p.swap || 0);
  }
  return sum;
}

// ===== Áp dữ liệu từ server =====
const TICK_HIST_MS = 2 * 60_000;
const tickHist = new Map(); // mã -> [{ t, bid, ask }] khoảng 2 phút gần nhất (chart tick trong ô lệnh)
export const tickHistory = (i) => tickHist.get(i) ?? [];

function setTick(i, arr) {
  const [bid, ask, time, high, low] = arr;
  const old = S.ticks[i];
  const dir = old ? (bid > old.bid ? 1 : bid < old.bid ? -1 : old.dir) : 0;
  S.ticks[i] = { bid, ask, time, high, low, dir };
  let h = tickHist.get(i);
  if (!h) tickHist.set(i, (h = []));
  if (!h.length || h.at(-1).t < time) h.push({ t: time, bid, ask });
  while (h.length && time - h[0].t > TICK_HIST_MS) h.shift();
}

export function applyHello(d) {
  S.ready = d.ready;
  S.bootError = d.bootError ?? null;
  S.mode = d.mode;
  S.account = d.account;
  S.maxVolume = d.maxVolume;
  S.deviation = d.deviation;
  S.watchlist = d.watchlist ?? [];
  Object.assign(S.infos, d.infos ?? {});
  for (const [i, arr] of Object.entries(d.ticks ?? {})) setTick(i, arr);
  applyState(d.state ?? {}, false);
  S.conn = d.conn ?? S.conn;
  emit('hello', d);
}

export function applyState(st, fire = true) {
  if (st.account) S.acct = st.account;
  S.positions = st.positions ?? [];
  S.orders = st.orders ?? [];
  if (fire) emit('state');
}

export function applyAccount(a) {
  if (a) S.acct = a;
  emit('account');
}

export function applyTicks(d) {
  const list = Object.keys(d);
  for (const i of list) setTick(i, d[i]);
  emit('ticks', list);
}

export function applyInfo(d) {
  Object.assign(S.infos, d);
  emit('info', Object.keys(d));
}

// ===== Cài đặt trên máy này =====
const PREF_KEY = 'fxt.prefs';
const DEFAULT_PREFS = {
  oneClick: false, // giao dịch một chạm: bấm MUA/BÁN trên chart là gửi ngay, không hỏi lại
  defLot: null, // null = lot tối thiểu của mã
  defRisk: 25, // R mặc định ($)
  volMode: 'lot', // lot | risk
  showAsk: true,
  showLevels: true,
  showTradePanel: true, // bảng BÁN | lot | MUA (+ nút LIMIT) trên chart
  showCountdown: true, // đếm ngược đóng nến trên trục giá
  theme: 'dark',
  chartSymbol: null,
  chartTf: 'M15',
};
function loadPrefs() {
  try {
    return { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(PREF_KEY) || '{}') };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}
export const prefs = loadPrefs();
export function setPref(k, v) {
  prefs[k] = v;
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify(prefs));
  } catch {}
  emit('prefs', k);
}
