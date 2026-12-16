import { TP_R, LIMIT_EXPIRY_MINUTES, AUTO_BE_MINUTES, AUTO_BE_MAX_MIN } from './config.js';
import { readJson, writeJson } from './storage.js';

// Cài đặt đổi được lúc chạy qua Telegram, lưu vào data/settings.json để restart không mất
const FILE = 'data/settings.json';
export const TP_R_MIN = 0.5;
export const TP_R_MAX = 10;
export const EXP_MIN = 0; // 0 = GTC
export const EXP_MAX = 10080; // 1 tuần

export const validTpR = (v) => Number.isFinite(v) && v >= TP_R_MIN && v <= TP_R_MAX;
export const validExp = (v) => Number.isInteger(v) && v >= EXP_MIN && v <= EXP_MAX;
export const validAutoBe = (v) => Number.isInteger(v) && v >= 0 && v <= AUTO_BE_MAX_MIN;
// 1 phút quá ngắn => server nâng lên 2 phút
export const normExp = (v) => (v === 1 ? 2 : v);

// giá trị trong config chỉ là mặc định
const settings = { tpR: TP_R, expMin: LIMIT_EXPIRY_MINUTES, autoBeMin: AUTO_BE_MINUTES };

// chưa có file hoặc file hỏng => dùng mặc định
const saved = readJson(FILE);
if (validTpR(saved?.tpR)) settings.tpR = saved.tpR;
if (validExp(saved?.expMin)) settings.expMin = normExp(saved.expMin);
if (validAutoBe(saved?.autoBeMin)) settings.autoBeMin = saved.autoBeMin;

// lỗi ghi thì throw để /tpr, /exp báo lỗi cho chủ bot
function save() {
  writeJson(FILE, settings, 2);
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

// Tự gửi BE sau N phút kể từ mỗi lệnh vào (0 = tắt), xem src/bridge/autobe.js
export const getAutoBeMin = () => settings.autoBeMin;

export function setAutoBeMin(v) {
  if (!validAutoBe(v)) throw new Error(`Số phút phải là số nguyên từ 0 đến ${AUTO_BE_MAX_MIN} (0 hoặc off = tắt)`);
  settings.autoBeMin = v;
  save();
  return v;
}
