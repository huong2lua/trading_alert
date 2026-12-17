import { LOG } from './config.js';

// Log thường (lệnh, BITGET, CISD, AUTOBE, kết nối lại...): chỉ in khi LOG=1.
// Lỗi/cảnh báo dùng console.error/warn trực tiếp, dòng khởi động dùng console.log => luôn in.
export const log = (...args) => LOG && console.log(...args);
export const tagged = (tag) => (...args) => log(tag, ...args);
