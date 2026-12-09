# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

A long-running Node.js (ESM) process that does three things around Telegram:
1. **XAUUSD M15 signal feed**: streams OANDA:XAUUSD 15-minute candles from TradingView. Each time a candle closes, it computes ATR, a 4-colour MACD state, a CISD check, candle metrics and ATR-based entry levels, then posts a message with copy-to-clipboard inline buttons.
2. **USD high-impact economic calendar** (from the ForexFactory JSON feed): sends a digest at 07:00 Mon–Fri Asia/Ho_Chi_Minh (none on Sat/Sun), a pre-alert 30 min before each event, and handles the bot commands `/today` and `/week`.
3. **Telegram → MT5 bridge**: the owner pastes a trade command into a private chat with the bot, and the bot pushes it over TCP to every connected MT5 EA (`mt5/ea.mq5`).

4. **`/liq`** (`src/liquidity.js`): replies with yesterday's high/low (the previous D1 candle), yesterday's NY session high/low (`NY_SESSION_START`–`NY_SESSION_END` America/New_York, taken from H1 candles inside that D1 candle) and last week's high/low (W1). It fetches on demand with `getCandles` and does not touch `runSession`. Numbers go in `<code>` so tapping copies them.

5. **Daily range bot** (`src/range/`, started inside the main process by `startRange()` in `src/range/scheduler.js`): forecasts XAUUSD's daily range (High − Low) from OANDA D1 candles with a HAR model and gives P25/P50/P75/P90 plus projected high/low levels. It sends a report at 07:00 Mon–Fri Asia/Ho_Chi_Minh (a restart up to 6 h later still sends a missed report) and an alert when the session's range passes P50/P90. It keeps its own D1 `watchCandles` connection, separate from `runSession`. The last report date is kept in `data/range-state.json`, so a restart does not resend it. Its tunables are in `RANGE_DEFAULTS` (`src/range/index.js`). `/range` replies with the report (`rangeNow()`). The range line in signal messages is not wired in; `src/range/README.md` shows how.

Code comments, logs and user-facing messages are in Vietnamese. Keep them that way.

## Commands

- `npm start`: runs `node src/index.js` (needs a `.env`, see `.env.example`).
- `node test-bridge.mjs`: prints how `parseCommand` handles valid and invalid trade commands. It needs no `.env`.
- `node test-cisd.mjs`: checks `calcCisd` on a few synthetic candle series (✓/✗), then fetches M15 candles from TradingView and replays the last 192 closed candles through `analyzeClosedCandle` the way `session.js` does. It lists every CISD and the count per day. If `TELEGRAM_BOT_TOKEN` is set, it also prints the message for the latest CISD. It sends nothing to Telegram and needs no `.env`.
- `node src/range/run.js --print`: prints the daily range report to the console (fetches from TradingView, sends nothing to Telegram). `--check` prints a walk-forward accuracy check over the last 250 sessions; `--now` sends one report to Telegram.
- No build, lint or test framework is set up.

## Environment

`.env` is loaded through `dotenv/config` in `src/config.js`:
- `TELEGRAM_BOT_TOKEN` (required: `src/outputs/telegram.js` throws on import without it), `TELEGRAM_CHAT_ID` (signal channel).
- `TV_SESSION` + `TV_SIGNATURE`: optional TradingView auth. Without both, the client connects anonymously.
- `FORWARD_CHAT_ID`: optional. When the MACD state changes (`changed` in `session.js`) or the closed candle makes a CISD (`hasCisd`), the signal message just sent to `TELEGRAM_CHAT_ID` is forwarded here via `forwardTelegram`. The bot must be able to post there.
- `CAL_DIGEST_CHAT_ID`, `CAL_ALERT_CHAT_ID`: optional. Both default to `TELEGRAM_CHAT_ID`.
- `SOCKET_TOKEN`: the shared secret EAs send in HELLO. Without it the bridge does not start.
- `TELEGRAM_OWNER_ID`: the only Telegram user whose private messages are treated as trade commands.
- `BRIDGE_LOG`: optional. `1` prints the per-command and EA connect/disconnect `[BRIDGE]` logs (set it locally, leave it out on the server). Errors, warnings and the startup line always print.
- `RANGE_CHAT_ID` (default `TELEGRAM_CHAT_ID`), `RANGE_REPORT_TIME` (`HH:MM` VN time, default `07:00`, `off` disables) and `RANGE_ALERTS` (percentiles, default `50,90`, empty disables): optional, read by `src/range/scheduler.js` (`RANGE_CHAT_ID` also by `run.js --now`).

All tunables (symbol, timeframe, ATR/MACD lengths, CISD min series length, history, calendar hours/intervals) are constants in `src/config.js`.

## Architecture

`src/index.js` starts the Telegram bot (long polling) and the calendar scheduler. It then loops forever on `runSession()` and reconnects after `RECONNECT_DELAY_MS` whenever a session resolves.

**TradingView client** (`src/tradingview/`): the project's own copy of the parts of `@mathieuc/tradingview` v4.1.2 it needs (that library is no longer maintained and is not a dependency any more). Its only dependency is `ws`. Everything imports from `src/tradingview/index.js`.
- `TradingViewClient` (`client.js`) is one WebSocket to `data.tradingview.com`. With `credentials` it first turns the `sessionid`/`sessionid_sign` cookies into an `auth_token` (`auth.js`, reads it from the chart page HTML); without them it connects anonymously. It answers heartbeats and fails with `CONNECTION_ERROR` after 60 s without data. When the socket closes it emits `close`, and every chart that was not closed on purpose emits `error` with code `DISCONNECTED`.
- `ChartSession` (`chart.js`, from `client.createChart()`) handles a single symbol and timeframe. `setMarket(symbol, { timeframe, count })` loads it, `candles` returns `{ time, open, high, low, close, volume }` from oldest to newest (the last one is still forming), and it emits `update`, `symbolLoaded`, `seriesCompleted` and `error`.
- `getCandles({ symbol, timeframe, count, credentials, timeoutMs })` (`candles.js`) fetches once over its own connection. Above 5000 bars it pages back with `fetchMore`. `watchCandles(query, { onData, onError })` resolves to `{ stop(), closed, latest }`. After it starts, an error is passed to `onError` and the watcher stops (`closed` resolves). The default timeout is 15 s.
- Errors are `TradingViewError` with a `code` (`errors.js`). Callers only branch on `code`, never on the message text.
- Not kept: quotes, studies/indicators, replay, chart types, backtests, the HTTP APIs. Port anything else you need from the library's `dist/` on GitHub (Mathieu2301/TradingView-API).

**Signal pipeline**
- `session.js`: one TradingView connection (`TradingViewClient` from `src/tradingview/`). The promise resolves on close/error and never rejects. A closed candle is detected when the forming candle's `time` changes. The first update only records the open time. It then calls `analyzeClosedCandle(candles.slice(0, -1))`, so the last element passed in is the candle that just closed. A watchdog reconnects after `STALE_TIMEOUT_MS` without updates, but only while the gold market is open (`isGoldMarketOpen` in `market.js`: Sun 18:00 → Fri 17:00 New York, daily break 17:00–18:00). While it is closed the connection is kept, so the first update of the new week still triggers analysis of Friday's last candle.
- `analyze.js`: merges the outputs of `indicators/*` into one flat result object (`atr`, `macd*`, `cisd*`, candle metrics, `upper0382…upper2000` / `lower0382…lower2000`).
- `indicators/atr.js` `calcLevels` builds the level keys as `close ± m*ATR` for m in `[0.382, 0.5, 0.618, 0.786, 1, 2]`, zero-padded to 4 digits. `outputs/telegram.js` (`formatMessage0`, `buildKeyboard`) reads these keys by name, so renaming a level breaks the messages.
- `indicators/macd4c.js` ports a Pine-style 4-colour MACD (MACD line only, no signal line) and maps colour states to BUY/SELL.
- `indicators/cisd.js` `calcCisd` checks the closed candle for a pure CISD (no liquidity sweep required).
  - Bullish CISD: the closed candle is the first close above the open of the first candle in the latest run of consecutive bearish candles. A bearish CISD is the mirror case. A doji (close = open) belongs to no run.
  - Runs shorter than `MIN_SERIES_LEN` (config, default 2) are skipped as if they did not exist: the search keeps walking back to the latest run that is long enough. `calcCisd(candles, minLen)` takes an optional override (used by `test-cisd.mjs`).
  - It returns `cisd` (`BUY`/`SELL`/`null`), `cisdLevel`, `cisdExtreme` (lowest low / highest high from the run's first candle to the closed candle) and `cisdFromTime` (open time of the run's first candle, Unix seconds).
  - It is recomputed from the candle history on every close and keeps no state.
  - When it fires, `formatMessage0` adds a `⚡ #CISD` line and `session.js` forwards the message to `FORWARD_CHAT_ID`. The bell is unchanged: the message stays silent unless the MACD state changed. On M15 gold it fires about 9 times on a full trading day with `MIN_SERIES_LEN = 2` (about 25 with 1).

**Telegram** (`outputs/telegram.js`): one shared grammY `bot` instance with the auto-retry plugin. Sending and command handling both use it. `sendTelegram` always uses HTML parse mode and swallows errors, so a Telegram failure never kills the TradingView session. HTML-escape any dynamic text (see `esc` in `calendar/format.js`).

**Runtime settings** (`src/settings.js`): `TP_R` in config is only the default. The owner changes it with `/tpr <value>` (0.5–10); it is persisted to `data/settings.json` and read via `getTpR()`. `/tpr` alone shows the current value. `/exp` works the same way for the default LIMIT expiry.

**Calendar** (`src/calendar/`)
- `api.js`: fetches the FF this-week feed, keeps only `country === 'USD' && impact === 'High'`, and normalises times to UTC ISO strings.
- `store.js`: `getFFEvents()` is the only entry point. It caches to `data/ff-cache.json` (gitignored) with a persisted `nextFetchAt`. Refresh is at most once every 65 min, there is a 6-min cooldown after every attempt (written *before* the request so restarts can't spam), and a 20-min backoff or `Retry-After` on HTTP 429. It falls back to stale cache on error and dedupes concurrent calls via `inflight`. FF rate-limits aggressively, so don't bypass this cache.
- `scheduler.js`: a `tick()` every 10s. Duplicate digests and pre-alerts are prevented by in-memory state only (`lastDigestDate`, `sentPre`), so a restart within the alert window can resend.
- `format.js`: all message builders plus the VN-timezone helpers (`vnDateKey`, `vnHour`). Day boundaries are computed in `CAL_TZ`, not UTC.
- `queries.js` / `src/bot.js`: the `/today` and `/week` command handlers.

**Bridge MT5** (`src/bridge/`, `mt5/ea.mq5`)
- **Command syntax** (case-insensitive): `BUY|SELL <entry>[-<entry2>] SL <p> TP <p> R<usd> [EXP<min>]`, `SL <p>`, `TP <p>`, `BE`, `CANCEL`, `CLOSE [BUY|SELL]`. Any command may start with a pair prefix (`BTC BUY …`, `EU SL 1.083`, `BTC CLOSE`). The pairs and aliases are listed in `BRIDGE_SYMBOLS` in `src/config.js`. Without a prefix the pair is `BRIDGE_DEFAULT_SYMBOL` (gold). The special prefix `ALL` (`ALL CLOSE [BUY|SELL]`, `ALL CANCEL`, `ALL BE`) acts on every pair on the account; other commands with `ALL` are rejected. It is sent as `sym:"ALL"`, and `ALL BE` carries `bases` plus a flat `off_<PAIR>` key per pair so the EA picks each position's offset (positions on unknown pairs are skipped). Any command may also end with a target suffix `@<id>` (`BUY … R25 @B`, `ALL CLOSE @B`): `parseCommand` returns it as `target`, and only EAs whose `EA_ID` input (sent as `id` in HELLO) or account login equals it receive the command. Without a suffix every EA receives it. The copy buttons from `orderKeyboard` carry the same suffix. Every EA line carries `sym` (the standard name, e.g. `BTCUSD`), and `BE` also carries `offset` (that pair's `beOffset`). For pairs other than gold, the copy buttons from `orderKeyboard` carry the prefix. With two entries, R is split equally. `EXP` is the LIMIT expiry in minutes (0 = GTC, max 10080). If omitted, the server fills in the default from `getExpMin()`, which the owner changes with `/exp <min>` (persisted in `data/settings.json`, initial value `LIMIT_EXPIRY_MINUTES` in config). The EA has no expiry input of its own. The syntax is defined in `command.js` (`parseCommand`). `buildKeyboard` in `outputs/telegram.js` produces copy-button text in this same syntax (TP = `getTpR()` from `src/settings.js`, R = `DEFAULT_RISK_USD`), so the two must stay in sync.
- **`command.js`**: pure functions. `parseCommand` validates the command: SL and TP must be on the correct side of the entry, and R is required. `toEaLines` turns it into flat JSON lines, one per entry, e.g. `{"id","type":"BUY","entry","sl","tp","risk","exp"}`, `{"type":"SL","price"}`, `{"type":"BE"}`. The EA's JSON parser is naive, so keep payloads flat (no nesting, no arrays).
- **`tcp.js`**: a line-based TCP server on `BRIDGE_PORT` 3002. It does HELLO+token auth, PING/PONG, and drops EAs after 90 s of silence. `broadcast(lines, target)` sends to every authenticated EA, or only to those whose `id`/`login` equals `target`.
- **`bot.js`**: `message:text` is registered after the commands and only handles private chats from `TELEGRAM_OWNER_ID`. `/ea` lists connected EAs.
- **`mt5/ea.mq5`**:
  - Lot size comes from `risk` and the distance to SL (`CalcLotForRisk`). `MAX_RISK_MONEY` is a per-account cap.
  - For BUY/SELL it places a LIMIT order at entry. If price has already moved past entry in the favourable direction, it opens at MARKET instead, with the lot recomputed.
  - `ResolveSymbolFor(sym)` maps the standard name to the broker's real symbol. It tries the exact name, then the first symbol whose name starts with it (`BTCUSDm`, `EURUSD.c`), and caches the result. An empty `sym` or `XAUUSD` uses the gold logic (`GOLD_CANDIDATES`). The chart may be switched to any pair: the EA only moves it (to gold) when the chart symbol is unusable, or always when `FORCE_GOLD_CHART` is on. A chart change keeps the socket open.
  - `SL`/`TP`/`BE` apply to every open position on the pair given in the command. `CANCEL` deletes that pair's Buy/Sell Limits. `CLOSE` closes that pair's open positions, either all or one side, including manual trades unless `CLOSE_ONLY_OWN_POSITIONS` is set.
