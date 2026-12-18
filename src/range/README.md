# Biên độ ngày XAUUSD (`src/range/`)

Bot ước lượng **biên độ dự kiến của vàng trong ngày** (High − Low) để bạn tham khảo khi đặt TP lệnh day trade.

- **7:00 sáng T2–T6 (giờ VN)**: gửi biên độ dự kiến, ADR, ATR và mốc Đỉnh/Đáy dự kiến.
- **Cảnh báo** khi giá đã chạy hết biên độ dự kiến (P50) và khi vượt P90, mỗi mức 1 lần/ngày.
- Lệnh `/range` trên Telegram: xem báo cáo bất cứ lúc nào.
- Chạy chung trong bot chính (`npm start` gọi `startRange()` ở `scheduler.js`), không cần process riêng.

## Tin nhắn mẫu (số liệu giả lập)

```text
📏 BIÊN ĐỘ NGÀY · XAUUSD
Thứ 2 07/12/2026

🎯 Dự kiến: 35.5$ (~355 pip)
• Thường gặp (P25–P75): 28.5 – 45.6$
• Ngày mạnh (P90): 58.8$

📊 ADR5 33.2 · ADR10 35.9 · ADR20 54.9 · ATR14 45.5
Phiên trước (T6 04/12): 46.2$ = 84% ADR20

📍 Đã chạy: 5.6$ (16% dự kiến) · còn ~30.0$
H 4701.57 · L 4696.02 · Giá 4699.35
↗️ Đỉnh: 4731.56 (P50) · 4741.59 (P75) · 4754.84 (P90)
↘️ Đáy: 4666.03 (P50) · 4656.00 (P75) · 4642.75 (P90)
```

Trên Telegram, các mức giá nằm trong `<code>` nên bấm vào là copy được, giống `/liq`.

## Cách đọc số liệu

| Số liệu | Ý nghĩa |
| --- | --- |
| **Dự kiến (P50)** | Khoảng 50% số ngày có biên độ lớn hơn mức này |
| **P25–P75** | Khoảng 50% số ngày có biên độ nằm trong vùng này |
| **P90** | Chỉ khoảng 10% số ngày có biên độ lớn hơn mức này |
| **Đỉnh dự kiến** | Low hiện tại của ngày + biên độ (mốc tham khảo cho TP lệnh BUY) |
| **Đáy dự kiến** | High hiện tại của ngày − biên độ (mốc tham khảo cho TP lệnh SELL) |
| **% ở mỗi TP** | Tỉ lệ số ngày có biên độ đủ để giá chạm TP đó (tính từ Low/High hiện tại) |

Gợi ý khi đặt TP:

- TP nằm trong mốc P50 phù hợp với một ngày bình thường.
- TP nằm giữa P50 và P75 chỉ đạt được khi ngày biến động trên mức trung bình.
- TP xa hơn P90 thì hiếm khi đạt (khoảng 10% số ngày), nên cân nhắc chốt lời từng phần.
- Khi bot cảnh báo "đã chạy hết biên độ dự kiến", biên độ còn lại của ngày thường không nhiều.
- Ngày có tin mạnh (CPI, NFP, FOMC) biên độ thường lớn hơn, nên tham khảo P75/P90. Bot chưa tính đến lịch tin.

Đây là số liệu thống kê để tham khảo, không đảm bảo giá sẽ chạy tới các mốc này.

## Cách tính

1. Bot lấy 600 nến D1 `OANDA:XAUUSD` (khoảng 2,5 năm) bằng `getCandles`/`watchCandles` trong `src/tradingview/`. Nến D1 OANDA mở lúc 17:00 giờ New York, tức **5h sáng giờ VN** (4h sáng vào mùa hè Mỹ). Nến D1 trên MT5 Exness chốt lúc 7h sáng nên số liệu có thể lệch một chút so với chart MT5.
2. Bot dùng mô hình **HAR** để dự báo: biên độ hôm nay phụ thuộc vào biên độ hôm qua, trung bình 5 ngày, trung bình 22 ngày và thứ trong tuần (ví dụ thứ 2 thường chạy ít hơn). Mô hình tính theo % giá nên vẫn đúng khi giá vàng tăng mạnh.
3. Các mức P25/P50/P75/P90 lấy từ sai số thực tế của mô hình trong 500 ngày gần nhất, không giả định phân phối chuẩn.
4. ADR5/10/20 (trung bình High − Low) và ATR14 D1 được hiển thị kèm để bạn so sánh.

## Chạy

Luôn chạy từ **thư mục gốc project** (nơi có `.env`), giống `npm start`:

```bash
node src/range/run.js --print    # in báo cáo ra màn hình, không gửi Telegram
node src/range/run.js --check    # kiểm tra độ chính xác trên 250 phiên gần nhất
node src/range/run.js --now      # gửi thử 1 báo cáo lên Telegram
```

Khi chạy `--print`, hãy đối chiếu dòng "Phiên trước" (ngày, biên độ) với nến D1 trên TradingView.

Báo cáo sáng và cảnh báo chạy sẵn trong bot chính (`npm start`). Nếu server còn process `range-bot` cũ thì xoá đi để không gửi 2 lần: `pm2 delete range-bot && pm2 save`.

Bot tự kết nối lại khi mất kết nối TradingView, hoặc khi quá 20 phút (`STALE_TIMEOUT_MS`) không có giá mới trong giờ giao dịch. Lúc thị trường đóng cửa (nghỉ 17–18h New York, cuối tuần) không có giá là bình thường nên bot không kết nối lại. Kết nối hỏng liên tục thì thời gian chờ tăng gấp đôi mỗi lần, tối đa 60 giây (`RECONNECT_MAX_MS`). Báo cáo sáng không bị gửi lặp khi khởi động lại (ngày đã gửi được lưu ở `data/range-state.json`, đọc 1 lần lúc khởi động). Nếu bot khởi động lại muộn (trước 13:00 giờ VN với giờ hẹn 07:00) thì vẫn gửi bù báo cáo hôm đó. Cảnh báo đã gửi cũng không bị gửi lại.

## Cấu hình (.env, đều không bắt buộc)

Bot dùng `TELEGRAM_BOT_TOKEN` có sẵn.

| Biến | Mặc định | Ý nghĩa |
| --- | --- | --- |
| `RANGE_CHAT_ID` | `TELEGRAM_CHAT_ID` | Kênh/nhóm nhận báo cáo và cảnh báo |
| `RANGE_REPORT_TIME` | `07:00` | Giờ gửi báo cáo (giờ VN, T2–T6). Ghi `off` để tắt |
| `RANGE_ALERTS` | `50,90` | Cảnh báo khi biên độ phiên vượt P50 và P90. Để trống (`RANGE_ALERTS=`) để tắt |

## Các file

| File | Nội dung |
| --- | --- |
| `calc.js` | Tính toán thuần (mô hình, ADR, ATR, ngày phiên theo giờ NY), không gọi mạng |
| `message.js` | Nội dung tin nhắn Telegram (HTML) |
| `index.js` | Lấy nến D1 từ TradingView: `rangeReport()`, `getRangeState()`, `createRangeService()` |
| `scheduler.js` | `startRange()` (báo cáo sáng + cảnh báo, gọi từ `src/index.js`) và `rangeNow()` cho lệnh `/range` |
| `run.js` | Dòng lệnh: `--print`, `--now`, `--check` |

Module dùng lại từ project: `config.js` (`SYMBOL`, `credentials`, `TELEGRAM_CHAT_ID`, `RECONNECT_DELAY_MS`, `RECONNECT_MAX_MS`, `STALE_TIMEOUT_MS`, `WATCHDOG_TICK_MS`), `utils.js` (`sleep`), `storage.js` (`readJson`, `tryWriteJson`), `log.js` (`log`), `time.js` (`zonedParts`, `dateKey`, `pad2`, `NY_TZ`, `VN_TZ`), `market.js` (`staleWatchdog`), `tradingview/index.js` (`getCandles`, `watchCandles`), `indicators/atr.js` (`calcATR`), `calendar/format.js` (`esc`) và `outputs/telegram.js` (`sendTelegram`).

## Dòng biên độ trong tín hiệu MACD 4C (chưa gắn)

Service đang chạy trả về từ `startRange()`, có thể dùng để thêm dòng biên độ vào tin tín hiệu:

```js
text += '\n\n' + range.signalText({}); // chỉ mốc Đỉnh/Đáy
text += '\n\n' + range.signalText({ side: 'BUY', entry, tps: [tp] }); // kèm % khả năng chạm TP
```

## Giới hạn

- Bot chưa biết lịch tin và ngày lễ. Quanh Giáng sinh và năm mới, biên độ thường nhỏ bất thường.
- Mốc Đỉnh/Đáy giả định Low/High hiện tại giữ nguyên. Nếu giá phá đáy rồi mới tăng thì mốc sẽ dịch theo.
- % ở mỗi TP chỉ xét biên độ của ngày, chưa xét hướng đi và thời gian còn lại trong ngày, nên con số này hơi lạc quan.
