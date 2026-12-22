# src/

## Session loop (`index.js`, `session.js`, `analyze.js`)

- `runSession()` never rejects; it resolves `true` if the session received data. `index.js` then reconnects after 5 s. After a session with no data (bad login, blocked IP, wrong symbol) the wait doubles up to 60 s, so a lasting failure does not hit tradingview.com every 5 s. The range bot uses the same backoff.
- A close is detected when the forming candle's `time` changes, i.e. when the next candle opens. The 16:45 NY candle is therefore reported at 18:00 NY and Friday's last one on Sunday; code that compares a candle with "now" must allow for that. While the market is closed the connection is kept (`staleWatchdog` does not count), so that report still happens.
- The first update after connecting only records the open time and seeds `rememberPlans`. A candle that closes while the connection is down is never reported: no message, and `/cisd` does not see it.
- `maxBars: HISTORY` makes each close analyse the same 499 closed bars a fresh connection would load. Checked identical to keeping the whole history over 10,157 M15 closes, except `volAhead`, which uses every previous day in the window; about 65 µs per close.
- Order on each close: `rememberPlans` → `onClosedCandle` → `publish`.
- `analyzeClosedCandle` returns one flat object `r`. `outputs/signal.js`, `orders.js`, `autotrade.js` and `slwarn.js` read its fields by name.
- `publish` uses `stateChanged` for the bell and `signalCount` for the forward, both from `outputs/signal.js`, so a message has ⭐ exactly when it is forwarded.

## Bot commands (`bot.js`)

- Telegram keeps undelivered updates for 24 h, so a restarted bot would fire old orders: a trade command (or a new `/cisd` arm) older than `TRADE_MAX_AGE_SEC` (60 s) is refused with a warning.
- `/tpr`, `/exp` and `/autobe` share `settingCommand()` and work for the owner in any chat. `/ea` and `/cisd` need the private chat.

## Settings (`settings.js`, `storage.js`)

`TP_R`, `LIMIT_EXPIRY_MINUTES` and `AUTO_BE_MINUTES` in `config.js` are only first values. The owner changes them with `/tpr` (0.5–10), `/exp` (minutes, 0 = GTC) and `/autobe`; they live in `data/settings.json`, so read them with `getTpR()`, `getExpMin()`, `getAutoBeMin()`. `settings.js` uses `writeJson`, which throws, so the command can report a failed write. The other state files use `tryWriteJson`, which only logs.

## `/liq` (`liquidity.js`)

- `liquidityLevels` picks the last closed D1/W1 candle by the clock: in the 17:00–18:00 NY break, at weekends and on holidays that is the session or week that just ended.
- The M15 message shows the same day and NY levels but computes them itself (`indicators/levels.js`), relative to the closed candle and not to now.

## `/cisd` auto-entry (`autotrade.js`)

- The syntax is in `USAGE` and `parseArm`. Options `C`/`G`/`D` are the copy-button orders. `S` exists only here: a LIMIT at `cisdLevel` with Close's SL, or Deep's SL when Close's is less than `ARM_S_MIN_SL_ATR` (0.5) × ATR from the level.
- That switch happens on about 15% of CISD candles (172 of 1,177, M15, July–December 2026). On 5 more the SL is just as short but a long wick puts Close's SL beyond Deep's: Close's is kept, because Deep's would be closer to the entry or on its wrong side. The rule is for `S` only: Close's own SL is always at least 1 ATR from its entry and Good's at least 0.618.
- One arm per side; a new one replaces it. It fires once: the arm is removed and the file written *before* the orders go out, so an error in between cannot fire twice. It is used up even when no EA is connected.
- `decide`, `armOrders` and `parseArm` are pure. An order's text goes through `parseCommand`, so it is exactly what the copy button would paste, with TP from the arm's `X` or `/tpr` and the default expiry from `/exp` at fire time.
- A signal on a candle that closed more than `ARM_MAX_LAG_SEC` (120 s) ago is `stale`: no order at an old price, the arm stays and the owner is told. This covers the 16:45 NY candle, Friday's last one and data after a disconnect.
- It runs on every close, whatever `SEND_ONLY_ON_CHANGE` says.

## Short-SL warning (`slwarn.js`)

- Short means `|entry − SL| < SL_WARN[opt] × hourRange`. ATR only looks back, so it is too low right before the hours when gold starts to move (06–08h and 18–21h VN).
- A pasted command does not say which button it came from, so it is matched by side + entry + SL against the last 32 candles. Another TP, R, EXP or `@id` still matches. Hand-typed prices, Deep, `/cisd` option `S` and other pairs get no warning.
- `bot.js` and `fire()` in `autotrade.js` append the line after `sendToEas`, also when no EA received the order.
- Measured on M15, July–December 2026, on candles with a CISD, a MACD BUY/SELL change or an RSI fan: about 12% of Close and 13% of Good orders are flagged. 52% / 65% of those hit the SL within an hour of the fill, against 33% / 50% of the others. The thresholds were chosen on the same data.
- It marks orders likely to be stopped early, not losing ones: Close expectancy is about the same in both groups. "SL inside the recent swing low" was tested and separated nothing.

## Price-run forecast (`forecast.js`)

- The two `Dự đoán` lines of ⭐ messages: how much further price goes from each entry, in price units, within 4 hours of the fill and before the SL. Half of the trades go at least the first number, 1 in 4 the second. Entry and SL are those of the copy buttons.
- It forecasts the distance, never the result. Winning cannot be forecast from what the bot sees, so do not try to add it: a logistic model on 23 features (CISD, RSI, MACD, D1 trend, position in the day…) scored AUC 0.51–0.55 on later data, and Close orders reached 1R before the SL 49% of the time, 2R 32%, 3R 24%, which is a coin flip minus the spread.
- Share of the filled orders that reached the two numbers (target 50 / 25), with LIMITs expiring after 120 min:

  | Data | Close | Good | Deep (first entry) |
  | --- | --- | --- | --- |
  | M15, July–December 2026, 3,473 ⭐ | 50 / 26 | 48 / 26 | 50 / 25 |
  | H1, January 2025–December 2026, 3,677 ⭐ | 49 / 25 | 45 / 24 | 45 / 23 |

  On M15 every month was within 43–52 / 20–30 and every 4-hour block of the day within 45–52 / 22–30.
- Good's numbers are smaller than Close's because its entry is nearer to the same SL. In R the first is the same and the second larger (median 0.9 and 2.7, against 0.9 and 2.2 for Close).
- Not counted: break-even, an SL moved by hand, USD news. With `/autobe 1` only about 25–32% of the orders reach the first number and 11–13% the second (a rough figure from M15 candles).
- After 13:00 NY on Friday the numbers are too high: 42 / 15 for Close (104 orders).
