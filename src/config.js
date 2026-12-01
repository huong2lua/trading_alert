import 'dotenv/config';

export const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
// ===== Bridge Telegram -> MT5 (EA kết nối TCP tới process này) =====
export const SOCKET_TOKEN = process.env.SOCKET_TOKEN; // thiếu => không bật bridge
export const TELEGRAM_OWNER_ID = Number(process.env.TELEGRAM_OWNER_ID) || null; // chỉ người này được gửi lệnh
export const BRIDGE_HOST = '0.0.0.0';
export const BRIDGE_PORT = 3002;
export const TP_R = 2; // TP trên nút copy = entry ± TP_R × khoảng cách SL (đổi bằng /tpr)
export const DEFAULT_RISK_USD = 25; // R ghi sẵn trên nút copy
