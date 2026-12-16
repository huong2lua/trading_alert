/**
 * Lấy nến TradingView qua WebSocket (giao thức không chính thức của trang chart), chỉ dùng cho hẹn /cisd.
 *
 * Rút gọn từ thư viện @mathieuc/tradingview v4.1.2 (đã ngừng phát triển;
 * ISC, © Mathieu Colmon, https://github.com/Mathieu2301/TradingView-API):
 * chỉ giữ kết nối + đăng nhập bằng cookie và chart session.
 *
 * - errors.js   TradingViewError (có `code`)
 * - emitter.js  bộ phát sự kiện
 * - protocol.js khung tin ~m~ / heartbeat, id session
 * - auth.js     cookie sessionid/sessionid_sign -> auth_token
 * - client.js   TradingViewClient: một kết nối WebSocket
 * - chart.js    ChartSession: một mã + khung thời gian, giữ danh sách nến
 */
export { TradingViewClient } from './client.js';
export { TradingViewError } from './errors.js';
