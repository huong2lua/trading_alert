import {
  CAL_TZ,
  CAL_DIGEST_HOUR,
  CAL_PRE_ALERT_MIN,
  CAL_TICK_MS,
  CAL_DIGEST_CHAT_ID,
  CAL_ALERT_CHAT_ID,
  CAL_RESULT_POLL_MS,
  CAL_RESULT_PARTIAL_MIN,
  CAL_RESULT_GIVEUP_MIN,
} from '../config.js';
import { sendTelegram } from '../outputs/telegram.js';
import { dateKey, zonedParts } from '../time.js';
import { getFFEvents } from './store.js';
import { digestMessage, preAlertMessage, resultMessage } from './format.js';
import { fetchTvActuals, matchActual, usdBias } from './actuals.js';

const MIN = 60_000;
const HOUR = 60 * MIN;

let lastDigestDate = null;
let busy = false;
const sentPre = new Set(); // các tin đã báo trước
const preMsgIds = new Map(); // giờ tin (ISO) => message_id tin báo trước, để reply kết quả vào đó
const sentResult = new Set(); // giờ tin (ISO) đã gửi kết quả (hoặc đã bỏ)
const waitingResult = new Set(); // giờ tin (ISO) đang chờ kết quả
let nextTvFetchAt = 0;

const keyOf = (e) => `${e.title}@${e.time}`;

function groupByTime(list) {
  const m = new Map();
  for (const e of list) {
    const group = m.get(e.time);
    if (group) group.push(e);
    else m.set(e.time, [e]);
  }
  return [...m.values()];
}

// ===== Bản tin buổi sáng: 24 giờ tới =====
async function maybeDigest(events, now) {
  const vn = zonedParts(now, CAL_TZ);
  const today = dateKey(vn);
  if (lastDigestDate === today || vn.hour !== CAL_DIGEST_HOUR) return;
  lastDigestDate = today;
  if (vn.weekday === 0 || vn.weekday === 6) return; // T7, CN không gửi bản tin

  const to = now + 24 * HOUR;
  const list = events.filter((e) => {
    const t = Date.parse(e.time);
    return t >= now && t < to;
  });
  await sendTelegram(digestMessage(list, new Date(now), new Date(to)), { chatId: CAL_DIGEST_CHAT_ID });
}

// ===== Báo trước =====
async function maybePreAlerts(events, now) {
  const due = events.filter((e) => {
    if (sentPre.has(keyOf(e))) return false;
    const t = Date.parse(e.time);
    return now >= t - CAL_PRE_ALERT_MIN * MIN && now < t;
  });
  if (!due.length) return;

  due.forEach((e) => sentPre.add(keyOf(e)));
  for (const group of groupByTime(due)) {
    const msg = await sendTelegram(preAlertMessage(group), { chatId: CAL_ALERT_CHAT_ID });
    if (msg) preMsgIds.set(group[0].time, msg.message_id);
  }
}

// ===== Kết quả tin (actual từ TradingView), reply vào tin báo trước =====
async function maybeResults(events, now) {
  // chỉ tin có số (bỏ phát biểu, FOMC Statement...), từ 30 s sau giờ ra tin đến lúc bỏ cuộc
  const pending = events.filter((e) => {
    if (!(e.forecast || e.previous) || sentResult.has(e.time)) return false;
    const t = Date.parse(e.time);
    return now >= t + 30_000 && now < t + CAL_RESULT_GIVEUP_MIN * MIN;
  });

  // quá hạn mà vẫn chưa có số
  const live = new Set(pending.map((e) => e.time));
  for (const time of waitingResult) {
    if (live.has(time)) continue;
    waitingResult.delete(time);
    sentResult.add(time);
    console.warn(`Không lấy được kết quả tin USD lúc ${time} sau ${CAL_RESULT_GIVEUP_MIN} phút, bỏ qua`);
  }

  if (!pending.length || now < nextTvFetchAt) return;
  nextTvFetchAt = now + CAL_RESULT_POLL_MS;
  pending.forEach((e) => waitingResult.add(e.time));

  let tvEvents;
  try {
    const from = Math.min(...pending.map((e) => Date.parse(e.time))) - MIN;
    tvEvents = await fetchTvActuals(from, now + MIN);
  } catch (err) {
    console.error('Lấy kết quả tin từ TradingView lỗi:', err.message);
    return;
  }

  for (const group of groupByTime(pending)) {
    const time = group[0].time;
    const found = group
      .map((e) => ({ ...e, tv: matchActual(e, tvEvents) }))
      .filter((e) => e.tv?.actual != null);
    const late = now >= Date.parse(time) + CAL_RESULT_PARTIAL_MIN * MIN;
    if (!found.length || (found.length < group.length && !late)) continue;

    sentResult.add(time);
    waitingResult.delete(time);
    const list = found.map((e) => ({ ...e, bias: usdBias(e, e.tv) }));
    await sendTelegram(resultMessage(list), { chatId: CAL_ALERT_CHAT_ID, replyTo: preMsgIds.get(time) });
  }
}

async function tick() {
  if (busy) return;
  busy = true;
  try {
    let events;
    try {
      events = await getFFEvents(); // dùng cache, tối đa 1 giờ mới gọi FF một lần
    } catch {
      return; // store đã log lỗi
    }

    const now = Date.now();

    // dọn khoá của tin không còn trong lịch
    const live = new Set(events.map(keyOf));
    for (const k of sentPre) if (!live.has(k)) sentPre.delete(k);
    const liveTimes = new Set(events.map((e) => e.time));
    for (const m of [preMsgIds, sentResult, waitingResult]) {
      for (const time of m.keys()) if (!liveTimes.has(time)) m.delete(time);
    }

    await maybeDigest(events, now);
    await maybePreAlerts(events, now);
    await maybeResults(events, now);
  } catch (err) {
    console.error('Calendar tick lỗi:', err.message);
  } finally {
    busy = false;
  }
}

export function startCalendar() {
  tick();
  setInterval(tick, CAL_TICK_MS);
}