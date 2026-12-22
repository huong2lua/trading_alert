# src/indicators/

Pure functions over the closed candles (oldest → newest, last = just closed). `analyze.js` merges their results into one flat object. They keep no state, and a field is `null` when data is missing.

## CISD (`cisd.js`)

- Pure CISD: no liquidity sweep required. The definition is in the header comment.
- On M15 gold it fires about 9 times on a full trading day with `MIN_SERIES_LEN = 2`, about 25 times with 1.
- `cisdLevel` (the open of the run's first candle) is also the entry of `/cisd` option `S`.

## RSI fan (`rsi.js`)

- A port of the owner's "RSI Pro" TradingView indicator. It needs about 70 bars; with 500 the RMA has converged and the values match TradingView.
- Only the first fan candle of an episode signals. If the walk back reaches the start of the data without finding where the episode began, nothing is reported.
- About 9.5 signals per trading day on M15 gold (September–December 2026). It agrees with the MACD signal about 98% of the time and has no edge on its own: 16 candles later price had moved −0.14 ATR on average in the signal's direction.

## MACD (`macd4c.js`)

- MACD line only, no signal line. The 4 colours map to BUY/SELL. `CHANGE_MODE` in `config.js` decides which change counts as "state changed": one of the 4 colours, or BUY ↔ SELL.
- `ma.js` follows Pine: `ema` is seeded with an SMA and skips leading `null`s, so it can smooth the RSI.

## Previous day's levels (`levels.js`)

- PDH/PDL/NYH/NYL have the same definition as `/liq` but come from the signal candles, so `runSession` opens no extra connection.
- "Previous" is relative to the closed candle's own session. `liquidityLevels` (`src/liquidity.js`) picks by the current time and would use the wrong day for the 16:45 NY candle (reported at 18:00 NY) and for Friday's last candle (reported on Sunday), so it is not reused here.
- The previous session must be complete in the window, about 2 sessions of bars. 500 M15 bars are plenty; 500 M1 bars never are, so M1 shows no level line.
- `touchedLevels` needs `low ≤ level ≤ high`: a candle that gaps over a level gets nothing. A touch is not a ⭐ signal and changes neither the bell nor the forward.
- About 1 M15 candle in 7 touches a level (10,156 closes, July–December 2026; about 1 in 6 over 4 sessions in early December).

## ATR levels and `hourRange`

- `calcATR` (`atr.js`) is shared with `src/range/calc.js`.
- `hourRange` (`hourrange.js`) is used only by the short-SL warning (`src/slwarn.js`). It is `null` on any timeframe other than M15, the only one its thresholds were measured on.

## Volatility of the next 4 hours (`volahead.js`)

- `volAhead` is used only by the price-run forecast (`src/forecast.js`). ATR × a constant was tried instead: right on average, but it ignores the time of day. By 2-hour block, the share of Close orders that reached the second number went from 14% (02–04h VN) to 36% (06–10h VN); with `volAhead` it stays within 23–28% (target 25%).
- It is an array, one number per previous day, and the forecast averages the odds over the days. Averaging the days into one number first was tried: only 22–24% of the orders reached the second number, 18–22% at 00–04h VN.
- Friday's window is cut at 17:00 NY. Without the cut, Close after 13:00 NY got 35 / 9 instead of 42 / 15 (target 50 / 25).
- The 499 candles hold about 5 previous days on M15 and 21 on H1.
