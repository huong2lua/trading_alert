import { readFileSync } from 'node:fs';
import { mkdir, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { WEB_HISTORY_HOURS, WEB_HISTORY_MAX } from '../config.js';

// Lịch sử tin M15 cho web: giữ tối đa WEB_HISTORY_HOURS giờ và WEB_HISTORY_MAX tin, lưu file để restart không mất.
// Mỗi tin { id, time, html, buttons, forward }:
// - id = mốc gửi (Unix ms, không trùng), dùng để sắp xếp và làm id của SSE;
// - time = giờ mở của nến (Unix giây): mỗi nến chỉ có 1 tin, tin thật và tin bù (session.js) không chồng nhau.
const FILE = 'data/web-history.json';

let entries = []; // xếp theo id tăng dần

function prune(list, now = Date.now()) {
  const from = now - WEB_HISTORY_HOURS * 3_600_000;
  const kept = list.filter((e) => e.id >= from);
  return kept.length > WEB_HISTORY_MAX ? kept.slice(-WEB_HISTORY_MAX) : kept;
}

// Đọc file 1 lần lúc bật web. Trả số tin còn giữ
export function loadHistory() {
  try {
    const saved = JSON.parse(readFileSync(FILE, 'utf8'));
    if (Array.isArray(saved)) {
      const valid = saved.filter(
        (e) => Number.isFinite(e?.id) && Number.isFinite(e.time) && typeof e.html === 'string' && Array.isArray(e.buttons),
      );
      entries = prune(valid.sort((a, b) => a.id - b.id));
    }
  } catch {
    // chưa có file hoặc file hỏng => bắt đầu rỗng (session.js sẽ bù lại 2 ngày từ nến TradingView)
  }
  return entries.length;
}

// Ghi lần lượt (ghi .tmp rồi rename để file không bao giờ dở dang); lỗi chỉ log
let saving = Promise.resolve();
function save() {
  const json = JSON.stringify(entries);
  saving = saving
    .then(async () => {
      await mkdir(dirname(FILE), { recursive: true });
      await writeFile(`${FILE}.tmp`, json);
      await rename(`${FILE}.tmp`, FILE);
    })
    .catch((err) => console.error('[WEB] Lưu lịch sử thất bại:', err.message));
}

/**
 * Thêm nhiều tin rồi ghi file 1 lần. Mỗi phần tử { time, html, buttons, forward, at? }:
 * at = mốc gửi (ms) của tin bù; không có = tin vừa gửi (id = bây giờ, luôn mới nhất).
 * Nến đã có tin thì bỏ qua. Trả các tin thực sự được giữ (tin bù quá 48 h thì không), xếp theo id.
 */
export function addEntries(list) {
  const times = new Set(entries.map((e) => e.time));
  const ids = new Set(entries.map((e) => e.id));
  const added = [];
  for (const x of list) {
    if (times.has(x.time)) continue;
    let id = x.at ?? Math.max(Date.now(), (entries.at(-1)?.id ?? 0) + 1);
    while (ids.has(id)) id++;
    const entry = { id, time: x.time, html: x.html, buttons: x.buttons, forward: Boolean(x.forward) };
    entries.push(entry);
    added.push(entry);
    times.add(x.time);
    ids.add(id);
  }
  if (!added.length) return [];
  entries = prune(entries.sort((a, b) => a.id - b.id));
  save();
  const kept = new Set(entries);
  return added.filter((e) => kept.has(e)).sort((a, b) => a.id - b.id);
}

// Thêm 1 tin; nến đã có tin => null
export const addEntry = (x) => addEntries([x])[0] ?? null;

// Giờ mở (Unix giây) của các nến đã có tin
export const knownTimes = () => new Set(entries.map((e) => e.time));

// Các tin mới hơn id (0 = tất cả)
export const entriesSince = (id) => entries.filter((e) => e.id > id);
