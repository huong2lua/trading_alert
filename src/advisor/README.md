# Đề xuất entry trong tin M15 (`src/advisor/`)

Mỗi tin tín hiệu XAUUSD M15 có 6 nút copy. Có 3 cột cho 3 kiểu entry Close, Good, Deep, với hàng nhãn cột trên cùng; dưới đó là hàng BUY (🟢), rồi hàng SELL (🔴). Mỗi nút hiện giá entry đầu của lệnh, làm tròn tới số nguyên; chuỗi copy vẫn giữ giá đầy đủ. Mục **ĐỀ XUẤT** cho biết nên bấm nút nào (ghi là Close, Good hoặc Deep), hoặc nên chờ. Đề xuất dựa trên mô phỏng lại đúng 6 nút đó trên lịch sử giá.

- Chạy chung trong bot chính: `npm start` gọi `startAdvisor()`, `session.js` gọi `getAdvice()` cho mỗi nến vừa đóng. Không cần process riêng.
- Lúc khởi động và mỗi ngày lúc 17:05 giờ New York (nến D1 vừa đóng), bot tải ~100 ngày nến M15 và 600 nến D1, rồi tính lại thống kê (khoảng 0,2 giây).
- Lệnh `/tpr` hoặc `/exp` đổi thì thống kê được tính lại ngầm từ nến đã có. Tin ngay sau đó vẫn dùng số cũ.
- Lỗi tải dữ liệu thì tin vẫn gửi như thường, chỉ thiếu phần đề xuất. Bot thử lại sau 5 phút, mỗi lần chờ gấp đôi, tối đa 60 phút.

## Tin nhắn mẫu

Có kèo (nến 22:00–22:15 ngày 09/12/2026):

```text
#T2215 #D09122026 ⏸️ Giữ
🟢 BUY | Mua mạnh – nến thứ 7

ĐỀ XUẤT: BUY Close 3808.585
69 phiên: +0.05R / +0.02R / +0.02R
ATR 9.252 · Nến 2.75 xATR
```

Chờ (nến 20:00–20:15 cùng ngày, đổi màu và có CISD), kèm hàng nhãn và 6 nút giá bên dưới:

```text
#T2015 #D09122026 🔄 ĐỔI MÀU
🟢 BUY | Mua yếu ➜ Mua mạnh
🔃 #CISD 🟢 TĂNG: đóng trên 3777.89

ĐỀ XUẤT: CHỜ – D1 đi ngang
69 phiên: −0.01R / +0.02R / +0.03R
ATR 7.534 · Nến 1.6 xATR

[  Close  ] [  Good   ] [  Deep   ]   ← nhãn cột: bấm copy giá đóng / 6 mức ATR / High, Low (xem dưới)
[ 🟢 3781 ] [ 🟢 3778 ] [ 🟢 3775 ]   ← BUY, bấm copy lệnh (BUY 3780.805 SL … / BUY 3777.927 … / BUY 3774.883-3773.271 …)
[ 🔴 3781 ] [ 🔴 3784 ] [ 🔴 3787 ]   ← SELL, bấm copy lệnh (SELL 3780.805 SL … / SELL 3783.683 … / SELL 3786.727-3788.339 …)
```

- Hàng trên cùng là nhãn cột, cùng lưới với nút giá nên luôn thẳng cột. Bấm nhãn để copy thông tin của nến vừa đóng:
  - Close: giá đóng, `3780.805`;
  - Good: 6 mức giá đóng ∓ 0.382 / 0.5 / 0.618 / 0.786 / 1 / 2 ATR, thành 2 dòng:
    ```text
    buy: 3777.927 - 3777.038 - 3776.149 - 3774.883 - 3773.271 - 3765.737
    sell: 3783.683 - 3784.572 - 3785.461 - 3786.727 - 3788.339 - 3795.873
    ```
  - Deep: `High: 3782.33, Low: 3770.245`.
- Nút giá không tô màu. Chấm 🟢 là BUY, 🔴 là SELL, và hàng BUY luôn nằm trên hàng SELL.
- Chữ trên nút giá là entry đầu làm tròn tới số nguyên (3780.805 hiện là 3781). Chuỗi copy vẫn giữ giá đầy đủ. Ở M15 các cột cách nhau khoảng 0.4 ATR nên 3 nút hầu như luôn khác số (3.000 nến gần nhất không có lần nào trùng). Ở khung nhỏ như M1, 2 nút cạnh nhau có thể hiện cùng số.
- Cột Close của 2 hàng giá cùng giá (giá đóng nến).
- Nút Deep chỉ hiện entry đầu, nhưng chuỗi copy có đủ 2 entry.

## Cách đọc

| Dòng | Ý nghĩa |
| --- | --- |
| **💧 Chạm …** | Chỉ có khi High–Low của nến vừa đóng chạm mức thanh khoản của phiên D1 trước (cùng các mức /liq báo): PDH/PDL là High/Low phiên D1 trước, NYH/NYL là High/Low 8h–17h NY của phiên đó. Mỗi mức bị chạm là 1 dòng, xếp từ cao xuống thấp, cho biết nến đóng trên hay dưới mức. Hai mức trùng giá gộp làm một, vd `💧 Chạm PDH/NYH 3801.34: đóng trên`. |
| **ĐỀ XUẤT** | Nên bấm nút nào, kèm entry (bấm để copy). CHỜ nghĩa là chưa nút nào có lợi thế, kèm lý do: "D1 đi ngang" hoặc "MACD ngược xu hướng D1". |
| **69 phiên: a / b / c** | 69 là số phiên có trong thống kê. a / b / c là EV trên lịch sử của 3 nút trong đúng nhóm hiện tại, theo thứ tự Close / Good / Deep (trùng thứ tự 3 cột nút). EV là lãi/lỗ trung bình mỗi tín hiệu tính theo R (1R = số tiền rủi ro trên nút, mặc định 25$), không khớp tính là 0. |
| **ATR · Nến xATR** | ATR14 của khung tín hiệu, và biên độ nến vừa đóng (High − Low) gấp bao nhiêu lần ATR. |
| **Nút** | Hàng trên cùng là nhãn cột; bấm để copy thông tin nến vừa đóng: Close là giá đóng, Good là 6 mức ATR 2 chiều (2 dòng `buy:` / `sell:`), Deep là `High: …, Low: …`.<br>2 hàng dưới là 🟢 BUY và 🔴 SELL; bấm là copy lệnh với giá đầy đủ, chữ trên nút là entry đầu làm tròn tới số nguyên.<br>Cột 1 Close: entry = giá đóng nến.<br>Cột 2 Good: entry cách giá đóng 0.382 ATR.<br>Với Close và Good, SL = 1 ATR hoặc đáy/đỉnh nến, lấy mức xa hơn.<br>Cột 3 Deep: 2 entry cách giá đóng 0.786 và 1 ATR, SL 2 ATR. |

Xu hướng D1 = giá đóng của nến vừa đóng so với EMA20 của các nến D1 đã đóng, đo bằng ATR14 D1. Cách EMA trong ±0.3 ATR thì coi là đi ngang.

## Luật đề xuất

Nhóm của chiều MACD được xác định theo xu hướng D1:

| Nhóm | Điều kiện | Đề xuất |
| --- | --- | --- |
| **A** | D1 cùng chiều MACD | Chiều MACD, nút Close |
| **X** | D1 ngược chiều MACD | CHỜ – MACD ngược xu hướng D1 |
| **N** | D1 đi ngang | CHỜ – D1 đi ngang |
| | Thiếu dữ liệu D1 hoặc MACD | Không đề xuất |

Đang ở nhóm X thì có kèo khi MACD đổi sang chiều D1. Đang ở nhóm N thì có kèo khi một nến đóng ra ngoài vùng EMA20 ± 0.3 ATR D1 theo chiều MACD.

Chiều ngược MACD được chia thành 3 nhóm B/Z/M để thống kê, nhưng không bao giờ được đề xuất.

## Cách mô phỏng (`sim.js`, `stats.js`)

1. Phát lại từng nến đã đóng qua đúng `analyzeClosedCandle` với cửa sổ 500 nến như `session.js`, rồi dựng 6 lệnh bằng `orderPlans` (`src/orders.js`). Nút copy dùng chính hàm này, nên mô phỏng và nút luôn khớp nhau.
2. Lệnh được đặt lúc nến sau mở, theo đúng cách `PlaceSignalOrder` của EA:
   - nếu giá đã qua entry theo hướng có lợi thì vào MARKET, lot tính theo giá khớp;
   - còn lại đặt LIMIT, hết hạn theo `/exp`;
   - Deep chia đôi R cho 2 entry như `toEaLines`.
3. Giá TradingView là giá bid, ask = bid + 0.2$ (`ADVISOR_SPREAD`).
   - BUY khớp khi ask ≤ entry; SELL chạm SL/TP theo giá ask.
   - Trong một nến, giá được coi là đi O→L→H→C nếu nến tăng, O→H→L→C nếu nến giảm.
   - Gap giữa 2 nến (cuối tuần, giờ nghỉ) khớp ở giá mở nến sau.
   - Sau 400 nến vẫn chưa chạm SL/TP thì tính lãi/lỗ theo giá đóng cửa.
4. Bỏ 210 nến đầu (MACD/ATR chưa ổn định) và 100 nến cuối (lệnh chưa kịp có kết quả).
5. Khoảng tin cậy 90% trong `--check` tính bằng bootstrap theo phiên: các lệnh cùng một phiên được lấy mẫu cùng nhau.

## Kết quả (chạy ngày 09/12/2026, TP 2R, spread 0.2)

Dữ liệu:
- **M15**: 01/09 → 09/12/2026, 69 phiên, LIMIT 120 phút. Đây là giới hạn lịch sử M15 của TradingView. Giá vàng giảm 15% trong giai đoạn này.
- **H1**: 02/01 → 09/12/2026, 230 phiên, LIMIT 480 phút (cùng 8 nến như 120 phút trên M15), dùng để kiểm chứng.

EV mỗi tín hiệu (R) cho chiều theo MACD:

| Nhóm | M15 ⚡ / ✨ / ⚠️ | H1 ⚡ / ✨ / ⚠️ |
| --- | --- | --- |
| A: thuận D1 + MACD | **+0.05** / +0.02 / +0.02 | **+0.12** [0.00, +0.24] / +0.04 / +0.02 |
| X: MACD ngược D1 | −0.06 / −0.06 / −0.04 | +0.05 / +0.01 / +0.03 |
| N: D1 đi ngang | −0.01 / +0.02 / +0.03 | 0.00 / −0.04 / −0.02 |

So sánh cách chọn lệnh (mỗi tín hiệu vào 0 hoặc 1 lệnh):

| Cách chọn | M15 EV/lệnh | H1 EV/lệnh |
| --- | --- | --- |
| Theo đề xuất (A → ⚡, còn lại chờ) | **+0.05R** | **+0.12R** |
| Luôn theo MACD, ⚡ Close | −0.01R | +0.07R |
| Luôn theo MACD, ✨ Good | −0.02R | +0.01R |
| Luôn theo MACD, ⚠️ Deep | 0.00R | +0.02R |

Kết luận:
- Không nút nào có lợi thế nếu tính chung: tỉ lệ thắng quanh 1/3 với TP 2R, đúng bằng mức hoà vốn.
- Chiều lệnh quan trọng hơn độ sâu entry.
  - Khi lệnh thuận cả D1 lẫn MACD (nhóm A), ⚡ Close tốt nhất: LIMIT sâu hay lỡ đúng những cú chạy mạnh.
  - Ngược D1 thì không nút nào có EV dương ổn định.
- Kết quả giữ nguyên khi đổi EMA 10/20/50, TP 1.5/2/3R và hạn LIMIT 4/8/16 nến:
  - H1: nhóm A với ⚡ Close tốt nhất trong 27/27 trường hợp.
  - M15: nhóm A tốt hơn nhóm X trong 27/27, và nhóm X âm trong 27/27.
- Không giúp chọn nút: độ lớn nến, CISD, nến đổi màu hay tín hiệu mới, phiên giao dịch, biên độ ngày đã chạy.
- % khớp của ✨/⚠️ phụ thuộc nhiều vào giờ đặt lệnh (số liệu M15, LIMIT 120 phút):

  | Giờ NY lúc đặt lệnh | ✨ khớp | ⚠️ khớp |
  | --- | --- | --- |
  | 06–09h | 87% | 74% |
  | 12–15h | 75% | 53% |
  | 15–18h | 64% | 37% |

## Giới hạn

- Luật chỉ được kiểm tra trên M15 và H1. Thống kê luôn tính trên khung `TIMEFRAME` của bot. Ở khung nhỏ hơn, lịch sử ngắn hơn nhiều (M1 chỉ khoảng 8 phiên), nên EV ở dòng số phiên (`… phiên: a / b / c`) rất nhiễu.
- M15 chỉ có khoảng 100 ngày lịch sử, và giai đoạn đó vàng giảm mạnh.
  - Hiệu ứng nhỏ (+0.05 đến +0.12R mỗi lệnh), và khoảng tin cậy trên M15 vẫn chứa 0.
  - Xem đây là bộ lọc "đừng đánh ngược D1", không phải lợi thế chắc chắn.
- Đề xuất không xét lịch tin, vì không có lịch tin lịch sử để kiểm tra. Gần giờ tin mạnh (CPI, NFP, FOMC), bạn tự cân nhắc đứng ngoài; bot vẫn báo tin qua bản tin 7h và báo trước 30 phút.
- Spread chỉ là ước lượng (0.2$) và trượt giá không được mô phỏng. Thứ tự giá trong một nến là giả định.
- Thống kê tính trên mọi nến có tín hiệu (khoảng 90 nến mỗi phiên M15, khoảng 37 nến trong số đó thuộc nhóm A), trong khi thực tế bạn chỉ vào vài lệnh.

## Chạy

```bash
node src/advisor/run.js --selftest                    # 8 tình huống nến giả lập cho mô phỏng lệnh (không cần mạng)
node src/advisor/run.js --check --exp 120             # bảng nhóm × nút trên M15, kèm khoảng tin cậy 90%
node src/advisor/run.js --check --tf 60 --exp 480     # kiểm chứng trên H1 (lịch sử từ đầu năm)
node src/advisor/run.js --print                       # in tin cho nến vừa đóng, kèm hàng nhãn và 6 chuỗi copy đã kiểm tra
node src/advisor/run.js --print --at 2026-12-09T13:15Z  # nến đóng lúc đó (giờ UTC)
```

- `--check` còn nhận `--spread`, `--tpr` và `--exp`. Mặc định là `ADVISOR_SPREAD` và các giá trị `/tpr`, `/exp` đang dùng.
- `--print` cần `TELEGRAM_BOT_TOKEN` trong `.env`. Không có tin nào được gửi lên Telegram.

Cấu hình (`src/config.js`):

| Hằng số | Mặc định | Ý nghĩa |
| --- | --- | --- |
| `ADVISOR_TREND_EMA` | 20 | Độ dài EMA dùng cho xu hướng D1 |
| `ADVISOR_NEUTRAL_ATR` | 0.3 | Ngưỡng đi ngang, tính theo ATR D1 |
| `ADVISOR_SPREAD` | 0.2 | Spread dùng khi mô phỏng |
| `ADVISOR_REFRESH_NY` | 17 | Giờ NY tải lại dữ liệu mỗi ngày (phút :05) |
