// Cài đặt phía server của web giao dịch: danh sách mã theo dõi (cần ở server để subscribe tick).
// Lưu PREFS_FILE (data/webtrade.json, giả lập: data/webtrade.mock.json; gitignored), ghi file tạm rồi rename để tắt ngang không hỏng file
import { readFileSync } from 'node:fs';
import { mkdir, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { PREFS_FILE } from './config.js';

const prefs = { watchlist: null }; // null = chưa có, server dùng danh sách mặc định
let writing = Promise.resolve();

export function loadPrefs() {
  try {
    const saved = JSON.parse(readFileSync(PREFS_FILE, 'utf8'));
    if (Array.isArray(saved.watchlist)) prefs.watchlist = saved.watchlist.filter((x) => typeof x === 'string');
  } catch {
    // chưa có file hoặc file hỏng => mặc định
  }
  return prefs;
}

export const getWatchlist = () => prefs.watchlist;

export function setWatchlist(list) {
  prefs.watchlist = [...list];
  const data = JSON.stringify(prefs, null, 2);
  // xếp hàng các lần ghi để file cuối luôn là bản mới nhất
  writing = writing
    .then(async () => {
      await mkdir(dirname(PREFS_FILE), { recursive: true });
      const tmp = `${PREFS_FILE}.tmp`;
      await writeFile(tmp, data);
      await rename(tmp, PREFS_FILE);
    })
    .catch((err) => console.error('[WEBTRADE] Không lưu được danh sách mã:', err.message));
  return writing;
}
