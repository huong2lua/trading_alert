/**
 * Lấy nến TradingView qua WebSocket (giao thức không chính thức của trang chart).
 *
 * Rút gọn từ thư viện @mathieuc/tradingview v4.1.2 (đã ngừng phát triển;
 * ISC, © Mathieu Colmon, https://github.com/Mathieu2301/TradingView-API):
 * chỉ giữ kết nối + đăng nhập bằng cookie, chart session, getCandles và watchCandles.
 *
 * - errors.js   TradingViewError (có `code`)
 * - emitter.js  bộ phát sự kiện
 * - protocol.js khung tin ~m~ / heartbeat, id session
 * - auth.js     cookie sessionid/sessionid_sign -> auth_token
 * - client.js   TradingViewClient: một kết nối WebSocket
 * - chart.js    ChartSession: một mã + khung thời gian, giữ danh sách nến
 * - candles.js  getCandles / getCandlesMany (tải một lần), watchCandles (theo dõi liên tục)
 */
export { TradingViewClient } from './client.js';
export { getCandles, getCandlesMany, watchCandles } from './candles.js';
export { TradingViewError } from './errors.js';
