# src/outputs/

- `telegram.js`: the one shared grammY `bot` (with auto-retry) and the send functions. They never throw: a Telegram failure must not kill the TradingView session. `notifyOwner` puts every owner message in one queue, so messages from `/cisd`, auto BE and `BE <min>` arrive in the order they were made.
- `signal.js`: builds the M15 message and its buttons from `r` (`analyzeClosedCandle`). It sends nothing.

## Message layout

```
3️⃣⭐️ 🟢 BUY | Mua yếu ➜ <b>Mua mạnh</b>
#CISD <b>TĂNG</b>: đóng trên <code>4133.335</code>
#RSI <b>TĂNG</b>: 66.17
Chạm PDH/NYH <code>4133.99</code>: đóng trên

⚠️ Range bất thường | BT: ~10.4 giá❗️
🕯️0.8x_ATR(7.1) #T0100 #D10072026
```

- The number before ⭐ is `signalCount` (1–3): MACD state change, CISD, RSI fan. A level touch does not count. With no signal there is no prefix.
- `session.js` rings the bell only on a MACD state change, and forwards when `signalCount > 0`.
- Only the first line, the ❗️ line and the last line carry emoji.
- Blank lines are separators: filter the line list by `null`, never by `Boolean`.
- `#T` and `#D` are the send time in Vietnam, not the candle's time. Range and ATR are rounded to 1 decimal for display only.

### The ❗️ line (`lowAtrLine`)

- It appears when the ATR is below `LOW_ATR_RATIO` (0.7) × `hourRange`, the range M15 candles usually have in the coming hour: orders sized by ATR then have a short SL. It does not count for ⭐, the bell or the forward.
- There is no line when `hourRange` is `null`: on any timeframe other than M15, and on the last two candles before the daily break, which have too few candles left in the next hour.
- About 1 message in 6 has it (16 a day, M15, July–December 2026), mostly at 07–08h and 19–21h VN. Deep orders placed from those messages and filled hit the SL within an hour of the fill 50% of the time, against 29% for the others. On 2006–2026 it is 52% against 33%, and every year 13–21% of the messages have the line, while the yearly average ATR went from 0.9 to 10.8.
- It marks early stops, not losing trades: by the end of the trade (TP 2R) 68% against 67% have hit the SL.
- Other rules that adapt by themselves were tested on the same candles and separate early stops less (AUC 0.53–0.59 against 0.62–0.65): ATR against its own mean or percentile over 5 sessions, against the ATR at the same time of day, and against the price.

## Buttons (`buildKeyboard`)

- Three columns: Close, Good, Deep. The label row is made of buttons because text in the message cannot line up with buttons. The other two rows copy orders in the bot's own syntax.
- What a label copies does not belong to its column: Close copies the close, Good copies `SL <price>` with the SL of the Deep BUY order, Deep the same for Deep SELL. Pasted into the bot, that moves the SL of every open gold position that accepts it at the current price (BUY: below price, SELL: above), so each label touches only its own side until price has run past the level, e.g. with an old message. The lot stays the same, so moving a Close or Good order to Deep's SL raises its loss above R.
- Button text is the first entry rounded to an integer; the copied order keeps exact prices. On M15 the columns are about 0.4 ATR apart, so the three numbers of a row almost always differ (never repeated over 10,156 candles, July–December 2026). On M1 two neighbours can show the same number.
- Only the Deep label ever has a `style`: `danger` (red) when the ATR is below `DEEP_WARN_ATR` (`src/config.js`). It is a visual warning; the copied text and the orders do not change. The unrounded ATR is compared, so 6.07 shows as `ATR(6.1)` and is still red.
- That threshold is a fixed price on purpose. On a quiet night the label stays red for hours (24 messages in a row on 30 December 2026, 01:45–08:30 VN); the owner saw that, kept it and asked for the ❗️ line as a separate warning. Neither depends on the other.
