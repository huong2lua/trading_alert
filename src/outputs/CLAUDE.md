# src/outputs/

- `telegram.js`: the one shared grammY `bot` (with auto-retry) and the send functions. They never throw: a Telegram failure must not kill the TradingView session. `notifyOwner` puts every owner message in one queue, so messages from `/cisd`, auto BE and `BE <min>` arrive in the order they were made.
- `signal.js`: builds the M15 message and its buttons from `r` (`analyzeClosedCandle`). It sends nothing.

## Message layout

```
3️⃣⭐️ 🟢 BUY | Mua yếu ➜ <b>Mua mạnh</b>
#CISD <b>TĂNG</b>: đóng trên <code>4133.335</code>
#RSI <b>TĂNG</b>: 66.17
Chạm PDH/NYH <code>4133.99</code>: đóng trên
Dự đoán BUY 4h, giá đi thêm:
Close 6–12 · Good 4–10 · Deep 7–13

🕯️0.8x_ATR(7.1) #T0100 #D10072026
```

- The number before ⭐ is `signalCount` (1–3): MACD state change, CISD, RSI fan. A level touch does not count. With no signal there is no prefix.
- `session.js` rings the bell only on a MACD state change, and forwards when `signalCount > 0`.
- The two `Dự đoán` lines (`forecastLines`) appear only with ⭐. The numbers are distances from the entry, not prices, and what they mean is in `src/CLAUDE.md`. The side is the CISD's, else the RSI fan's, else the MACD's. Rounded to integers, the two numbers of an entry were never equal on M15 (3,473 ⭐, July–December 2026).
- Only the first and the last line carry emoji.
- Blank lines are separators: filter the line list by `null`, never by `Boolean`.
- `#T` and `#D` are the send time in Vietnam, not the candle's time. Range and ATR are rounded to 1 decimal for display only.

## Buttons (`buildKeyboard`)

- Three columns: Close, Good, Deep. The label row is made of buttons because text in the message cannot line up with buttons. The other two rows copy orders in the bot's own syntax.
- What a label copies does not belong to its column: Close copies the close, Good copies `SL <price>` with the SL of the Deep BUY order, Deep the same for Deep SELL. Pasted into the bot, that moves the SL of every open gold position that accepts it at the current price (BUY: below price, SELL: above), so each label touches only its own side until price has run past the level, e.g. with an old message. The lot stays the same, so moving a Close or Good order to Deep's SL raises its loss above R.
- Button text is the first entry rounded to an integer; the copied order keeps exact prices. On M15 the columns are about 0.4 ATR apart, so the three numbers of a row almost always differ (never repeated over 10,156 candles, July–December 2026). On M1 two neighbours can show the same number.
- The buttons have no `style`, so no colour.
