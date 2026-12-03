import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { TP_R, LIMIT_EXPIRY_MINUTES } from './config.js';

// Cài đặt đổi được lúc chạy qua Telegram, lưu vào data/settings.json để restart không mất
const FILE = 'data/settings.json';
const TP_R_MIN = 0.5;
const TP_R_MAX = 10;
export const EXP_MIN = 0; // 0 = GTC
export const EXP_MAX = 10080; // 1 tuần

const validTpR = (v) => Number.isFinite(v) && v >= TP_R_MIN && v <= TP_R_MAX;
export const validExp = (v) => Number.isInteger(v) && v >= EXP_MIN && v <= EXP_MAX;
// 1 phút quá ngắn => server nâng lên 2 phút
export const normExp = (v) => (v === 1 ? 2 : v);

// giá trị trong config chỉ là mặc định
const settings = { tpR: TP_R, expMin: LIMIT_EXPIRY_MINUTES };

try {
  const saved = JSON.parse(readFileSync(FILE, 'utf8'));
  if (validTpR(saved.tpR)) settings.tpR = saved.tpR;
  if (validExp(saved.expMin)) settings.expMin = normExp(saved.expMin);
} catch {
  // chưa có file hoặc file hỏng => dùng mặc định
}

function save() {
  mkdirSync(dirname(FILE), { recursive: true });
  writeFileSync(FILE, JSON.stringify(settings, null, 2));
}

export const getTpR = () => settings.tpR;

export function setTpR(v) {
  if (!validTpR(v)) throw new Error(`TP_R phải là số từ ${TP_R_MIN} đến ${TP_R_MAX}`);
  settings.tpR = v;
  save();
  return v;
}

// Thời hạn LIMIT mặc định (phút) khi lệnh Telegram không ghi EXP
export const getExpMin = () => settings.expMin;

export function setExpMin(v) {
  if (!validExp(v)) throw new Error(`Thời hạn phải là số phút nguyên từ ${EXP_MIN} đến ${EXP_MAX} (0 = GTC)`);
  settings.expMin = normExp(v);
  save();
  return settings.expMin;
}
