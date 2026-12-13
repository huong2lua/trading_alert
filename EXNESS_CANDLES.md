# Exness Trader API – lấy nến M15 (thay cho nguồn TradingView)

Tài liệu bàn giao cho Claude Code. Code mẫu đã chạy thành công ngày 2026-11-30 trên Mac (Node v24).

## File đi kèm
- `src/exness/signer.js` – ký request Ed25519
- `src/exness/client.js` – REST client (discovery, nến, đặt/sửa/huỷ lệnh, SL/TP, đóng lệnh)
- `src/exness/trader.js` – lệnh `/ex` (`executeCommand`, `exnessStatus`) + tín hiệu → đặt lệnh (`handleSignal`), mặc định DRY RUN
- `src/docs/trading.public.yaml` – OpenAPI chính thức, **nguồn chuẩn** cho tên trường/giá trị
- `m15-candles.js` – ví dụ chạy được: nạp 300 nến lịch sử + lấy nến mỗi khi M15 đóng
- `exness-check.js` – kiểm tra chỉ đọc (account, instruments, limits)
- `.env.example`

Code là ESM (`import`/`export`, project có `"type": "module"`), đã chuyển từ CommonJS ngày 2026-11-30. Chạy: `node m15-candles.js` (`.env` được nạp qua `dotenv`) hoặc `node --env-file=.env m15-candles.js`.

## Biến môi trường
```
EXNESS_GATEWAY_URL=https://<host trong ô DNS của Key Management>   # bắt buộc đúng, không dùng api.exness.com
EXNESS_API_KEY=
EXNESS_PRIVATE_KEY=      # 128 ký tự hex (seed 32B + pubkey 32B) hoặc PEM PKCS#8
EXNESS_ACCOUNT_ID=
EXNESS_INSTRUMENT=XAUUSD
EXNESS_TRADING_ENABLED=false   # true mới gửi lệnh thật; false = DRY RUN
EXNESS_MAX_VOLUME=0.05         # trần lot mỗi lệnh, vượt thì từ chối
EXNESS_DEVIATION_POINTS=300    # trượt giá chấp nhận cho lệnh market/đóng lệnh khi exec_mode = instant
```

## Đã kiểm chứng bằng chạy thật
- Ký request: header `EXN-API-KEY`, `EXN-IDEMPOTENCY-KEY` (rỗng cho GET, UUID cho POST/DELETE), `EXN-TIMESTAMP` (ms), `EXN-SIGN-VERSION: 1`, `EXN-DATA` (base64url JSON gồm api_key, idempotency_key, timestamp, sign_version, method, path kèm query, body_hash), `EXN-SIGN` (Ed25519 trên đúng bytes của EXN-DATA). body_hash = base64url(SHA-256(body)).
- Discovery: `GET {gateway}/v1/trading/access-point?account_id=…` → `{ access_point }`. Cache lại; mọi request theo account gửi tới access_point.
- Nến: `GET {access_point}/v1/market-data/accounts/{id}/candles?instrument=XAUUSD&timeframe=M15&from=<ISO>&to=<ISO>&price_type=bid`
  - **from/to PHẢI là chuỗi ISO 8601** (`2026-11-30T09:15:00.000Z`). Epoch giây hoặc ms đều bị lỗi 3004 `REQUEST_INVALID_TIME_RANGE`.
  - Phản hồi: `{ candles: [{ open, high, low, close, time: "2026-11-30T09:15:00+00:00", volume }] }`, sắp xếp cũ → mới.
  - `time` = giờ MỞ nến (nến 16:45 VN đóng lúc 17:00 VN).
  - **API trả cả nến đang chạy** dù `to` được ghi là exclusive → phải tự lọc `time < giờ mở nến hiện tại`. `getClosedCandles()` trong client.js đã làm việc này.
  - Giá có sai số float (3652.2470000000003) → làm tròn 3 chữ số cho XAUUSD.
  - Lịch sử M15 có 3 năm. Lấy 7 ngày (~480 nến) trong 1 request chạy được.
- Lấy nến vừa đóng: hẹn giờ tới mốc 00/15/30/45 + 3 giây, gọi `getClosedCandles({ from: barOpen, to: barOpen + 15p })`, nếu chưa có thì thử lại mỗi 2 giây (tối đa 5 lần). Cuối tuần sẽ không có nến.

- Limits (đọc ngày 2026-11-30 từ `GET /v1/configuration/accounts/{id}/limits`, có thể đổi, đừng hardcode): toàn tài khoản 15 req/s; candles 2 req/s và tối đa **1000 nến/request**; snapshot 2 req/s; đặt/sửa/huỷ/đóng lệnh 4 req/s mỗi loại; operation status 10 req/s. Vượt giới hạn → HTTP 429 `{ code: 3015, error_message: "REQUEST_RATE_LIMIT" }`. `client.get()` tự thử lại GET 1 lần sau 1.1s; lệnh ghi không tự thử lại.
- `/ex` ở chế độ DRY RUN (chỉ GET): snapshot, conditions, account, giá M1 đang chạy (ask/bid) đều trả đúng như spec.

## Đã sửa theo `src/docs/trading.public.yaml` (2026-11-30)
| Chỗ | Trước | Theo spec | Đã sửa |
|---|---|---|---|
| Tham số giá của nến | `price=bid` | tên là **`price_type`** (`bid` / `ask` / `both`, mặc định `bid`). `price` bị bỏ qua, trước đây chạy được chỉ vì mặc định là bid | `getCandles({ priceType })` gửi `price_type`; `getClosedCandles` đổi tham số `price` → `priceType` |
| Đóng position | gửi `{ volume }` trong **body** của DELETE | `volume` là **query param** (`?volume=0.01`), DELETE không có body | `closePosition(id, volume)` đưa volume vào query |
| Giá trong lệnh | `String(sl)` có thể ra `3652.2470000000003` | `price` / `stop_loss_price` / `take_profit_price` là chuỗi, **≤ `point_digits`** chữ số lẻ | thêm `fmtPrice(x, digits)` (toFixed), mọi body lệnh nhận `digits` (trader lấy từ conditions) |
| Sửa lệnh chờ / SLTP | chưa có | `PATCH …/orders/{order_id}` (`price`, `stop_loss_price`, `take_profit_price`; bỏ trống = giữ, `null` = xoá) | thêm `modifyOrder(orderId, { price, sl, tp, digits })` |
| Huỷ lệnh chờ / SLTP | chưa có | `DELETE …/orders/{order_id}` | thêm `cancelOrder(orderId)` |
| SL/TP cho position đang mở | chưa có | `POST …/orders` `{ type: "sltp", position_id, stop_loss_price?, take_profit_price? }`; position không có trường SL/TP riêng, SL/TP nằm ở lệnh `sltp` gắn `position_id` | thêm `setPositionSltp({ positionId, sl, tp, digits })` |
| Lệnh market / đóng lệnh khi `exec_mode = instant` | không gửi giá | `OpenPositionRequest.price` **bắt buộc** khi instant, `deviation` (point) tuỳ chọn; đóng lệnh nhận `price` + `deviation` qua query. Tài khoản hiện tại: XAUUSD `exec_mode: instant`, `point_digits: 3`, `contract_size: 100`, `volume_min/step: 0.01`, tiền tệ USD (đọc 2026-11-30) | `openPositionBody` thêm `price`, `deviation`; `closePosition(id, { volume, price, deviation, digits })`. Trader tự gửi giá hiện tại (mở BUY / đóng SELL dùng ask; mở SELL / đóng BUY dùng bid) + `EXNESS_DEVIATION_POINTS` |
| Lỗi REST | ném nguyên text | `ErrorResponse { code, error_message }` | message lỗi dạng `… -> 429 3015: REQUEST_RATE_LIMIT`, gắn `err.status`, `err.code` |
| `side` | trader cho đổi qua `EXNESS_SIDE_BUY/SELL` vì "chưa rõ" | spec chốt `buy` / `sell` | bỏ 2 biến env đó |
| Định dạng thời gian nến | tuỳ chọn `timeFormat` ms/s/iso | `format: date-time` | luôn gửi ISO, bỏ `timeFormat` |
| Body lệnh | dựng trong hàm gửi | — | tách thành `ExnessClient.openPositionBody / pendingBody / sltpBody / modifyBody` (static) để DRY RUN in đúng body sẽ gửi |

Đã đúng sẵn, giữ nguyên: cách ký, idempotency key (UUID hợp lệ 5..128 ký tự `[A-Za-z0-9._~-]`), `type` `limit`/`stop`, `volume` dạng chuỗi, ACK `{ operation_id, status: "accepted" }`, trạng thái operation `pending → confirmed | rejected | failed` (kèm `error_code`, `error_message`), snapshot `{ orders[], positions[], account_state }`.

## Lệnh Telegram `/ex` (vào lệnh thẳng trên Exness, không qua MT5)
- Chỉ chủ bot (`TELEGRAM_OWNER_ID`), chỉ chat riêng. Cùng cú pháp với bridge MT5 (`parseCommand` trong `src/bridge/command.js`), thêm `/ex` phía trước:
  - `/ex BUY 4152.35 SL 4146.15 TP 4164.75 R25`, `/ex SELL 4155.45-4156.5 SL 4161.65 R25` (2 entry, chia đều R)
  - `/ex SL 4146.15`, `/ex TP 4164.75`, `/ex BE`: áp cho mọi position XAUUSD đang mở (đã có lệnh `sltp` thì PATCH, chưa có thì tạo; BE = SL về `open_price`)
  - `/ex CANCEL`: huỷ mọi lệnh `limit`/`stop` XAUUSD đang `placed`
  - `/ex CLOSE`, `/ex CLOSE BUY`, `/ex CLOSE SELL`: đóng hết position theo chiều
  - `/ex` trống: DRY RUN/LIVE, balance/equity, position (kèm SL/TP) và lệnh chờ
- Lot = `R mỗi entry / (|giá vào − SL| × contract_size)`, làm tròn **xuống** theo `volume_step` tính từ `volume_min` (XAUUSD: contract_size 100 → R25, SL cách 10 giá = 0.025 → 0.02 lot). Dưới `volume_min` hoặc trên `EXNESS_MAX_VOLUME` → bỏ qua lệnh đó và báo lý do. Tài khoản không phải USD → từ chối.
- Giống EA MT5: nếu giá hiện tại đã qua entry theo hướng có lợi (BUY: ask ≤ entry; SELL: bid ≥ entry) thì vào **MARKET** (lot tính lại theo giá hiện tại), ngược lại đặt **LIMIT** tại entry. Giá hiện tại = close của nến M1 đang chạy (`price_type` ask cho BUY, bid cho SELL); không lấy được thì đặt LIMIT. Giá đã qua SL/TP → bỏ qua.
- Mỗi lệnh ghi chờ `waitOperation` rồi báo `confirmed` / `rejected` / `failed` + `error_code`.
- `EXNESS_TRADING_ENABLED` khác `true` (mặc định) = **DRY RUN**: vẫn đọc conditions/snapshot/giá để tính, trả lời `🧪 DRY RUN` kèm JSON body dự định, **không** gửi POST/PATCH/DELETE.

## Chưa kiểm chứng (theo spec, chưa chạy thật)
- Các lệnh ghi (`openPosition`, `placePending`, `setPositionSltp`, `modifyOrder`, `cancelOrder`, `closePosition`) mới chạy ở DRY RUN. Nên bật `EXNESS_TRADING_ENABLED=true` trên tài khoản **demo** trước.
- Luồng SL/TP/BE/CANCEL/CLOSE mới chạy với tài khoản không có position/lệnh chờ nào, chưa thử khi có lệnh thật.
- `deviation` mặc định 300 point (0.3$ với XAUUSD 3 số lẻ) chưa thử thực tế; requote nhiều thì tăng `EXNESS_DEVIATION_POINTS`.
- Tài liệu: https://www.exness-api.com (trang reference không hiển thị bảng tham số; file OpenAPI ở /openapi/trading.public.yaml, bản lưu tại `src/docs/trading.public.yaml`).

## Web app giao dịch (`src/webtrade/`) – WebSocket và các API mới dùng (2026-12-13)
Web app (`npm run web`) dùng thêm các phần sau của spec. **Tất cả mới chạy với Exness giả lập (`WEBTRADE_MOCK=1`), chưa chạy với Exness thật.**
- `client.js` thêm: `getOperation(id)` (`GET …/operations/{id}`), `getOrdersHistory(q)` / `getDealsHistory(q)` (`from`/`to` ISO, `cursor` chỉ đi với `limit`, `limit` 1–200, `instrument`), `wsParams(stream)` và tham số `idem` tuỳ chọn cho mọi lệnh ghi (web dùng `idem` do trình duyệt sinh làm `EXN-IDEMPOTENCY-KEY`; lệnh nhiều bước dùng `idem.1`, `idem.2`…; bỏ trống thì vẫn `randomUUID()` như cũ, `/ex` không đổi).
- Lịch sử: khoảng `from`–`to` tối đa `history_range_days`, lùi xa nhất `history_age_days` (đọc từ `/limits`); server chia khoảng và gom trang theo cursor.
- WebSocket (theo spec): `wss://<access point>/v1/server-events/accounts/{id}/ws/events` và `…/ws/ticks`. Handshake ký như `GET` với path là đúng đường dẫn WS (`wsParams()` ký mới mỗi lần nối).
  - `events`: gửi `{ id, subscribe: { event: "transactions" } }` và `{ id, subscribe: { event: "account_state" } }`; nhận `trading_state_snapshot`, `transaction_event` (`operation_id`, `client_request_id`, `status`, `payload { orders, positions, deals, account_state }`), `account_state_event` mỗi ~2 s.
  - `ticks`: `{ id, subscribe: { event: "ticks", instruments: [...] } }`; tick `{ instrument, bid, ask, timestamp }`, có thể bị giới hạn 1 tick/500 ms mỗi mã. Spec **không có unsubscribe**: bỏ mã thì server chỉ lọc, lần nối lại mới đăng ký danh sách mới.
  - Lỗi: `{ id, code, error_message }`.
- Chưa kiểm chứng: handshake có được chấp nhận không, dạng gói tin thật (`upstream.js` chấp nhận nhiều dạng: object, mảng, có hoặc không bọc `payload`), giới hạn số kết nối WS (`limits.websocket`). Chạy `node exness-ws-check.js [giây]` trên máy có key: CHỈ ĐỌC, in `limits.websocket`, tối đa 20 gói đầu của mỗi luồng rồi tự thoát (mặc định 30 s). Dạng gói thật khác giả định thì sửa `parseTicks` / `onEvent` theo kết quả và ghi lại ở đây.
- Dự phòng: WS hỏng 5 lần liên tiếp → server chuyển sang polling (snapshot mỗi 3 s, giá từ nến M1 `price_type=both`, xoay vòng trong giới hạn rate), chấm kết nối trên app chuyển màu vàng.
- Thứ tự thử với Exness thật: `node exness-ws-check.js` → `npm run web` ở DRY RUN (giá, chart, vị thế, lịch sử phải khớp MT5) → tài khoản **demo** với `EXNESS_TRADING_ENABLED=true`: market, limit, sửa/xoá SL-TP, đóng một phần, huỷ lệnh chờ.

## Lưu ý khi thay nguồn TradingView
- Nến Exness (bid) khác OANDA trên TradingView vài giá → ATR/MACD và mức entry/SL/TP sẽ lệch nhẹ so với chart TradingView, nhưng khớp với chart MT5 của Exness.
- Nạp đủ nến lịch sử (≥ 300) trước khi tính MACD 12/26/9 và ATR 14 để giá trị ổn định.
- Chỉ đưa nến đã đóng vào chỉ báo.
