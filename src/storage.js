import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';

// Đọc/ghi các file trạng thái JSON trong data/ (cài đặt, hẹn /cisd, hẹn BE, ngày gửi báo cáo biên độ, cache lịch FF)

/** Đọc file JSON. Chưa có file => fallback (không log); không đọc được hoặc file hỏng => cảnh báo rồi trả fallback */
export function readJson(file, fallback = null) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn(`Không đọc được ${file}: ${err.message}`);
    return fallback;
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    console.warn(`Bỏ qua ${file} hỏng: ${err.message}`);
    return fallback;
  }
}

/**
 * Ghi file JSON an toàn: ghi ra <file>.tmp rồi rename đè file cũ, process chết giữa chừng thì file cũ vẫn nguyên
 * (không bị cụt). space: thụt lề như JSON.stringify. Lỗi thì throw.
 */
export function writeJson(file, data, space) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, space));
  renameSync(tmp, file);
}

/**
 * Như writeJson nhưng không throw: lỗi thì log rồi trả false, ghi được trả true.
 * Dùng cho file trạng thái mà ghi lỗi không được làm hỏng việc chính (hẹn /cisd, hẹn BE, cache lịch, ngày báo cáo).
 */
export function tryWriteJson(file, data, space) {
  try {
    writeJson(file, data, space);
    return true;
  } catch (err) {
    console.error(`Không ghi được ${file}:`, err.message);
    return false;
  }
}
