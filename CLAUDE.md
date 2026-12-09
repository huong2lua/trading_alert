# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

A long-running Node.js (ESM) process that does the following around Telegram:
1. **XAUUSD M15 signal feed**: streams OANDA:XAUUSD 15-minute candles from TradingView. Each time a candle closes, it computes ATR, a 4-colour MACD state, a CISD check, whether the candle touched the previous day's PDH/PDL/NYH/NYL, the candle's range in ATR and ATR-based entry levels, then posts a message with copy-to-clipboard inline buttons.
2. **USD high-impact economic calendar** (from the ForexFactory JSON feed): sends a digest at 07:00 Mon–Fri Asia/Ho_Chi_Minh (none on Sat/Sun), a pre-alert 30 min before each event, and handles the bot commands `/today` and `/week`.
3. **Telegram → MT5 bridge**: the owner pastes a trade command into a private chat with the bot, and the bot pushes it over TCP to every connected MT5 EA (`mt5/ea.mq5`).

4. **`/liq`** (`src/liquidity.js`): replies with the high/low of the last closed D1 candle ("yesterday"), that session's NY high/low (`NY_SESSION_START`–`NY_SESSION_END` America/New_York, taken from H1 candles inside that D1 candle) and the last closed week (W1). A candle counts as closed once `time + length` has passed (D1: 24 h from 17:00 NY; W1: 5 days from Sunday 17:00 NY), so during the 17:00–18:00 NY break, at weekends and on holidays it reports the session/week that just ended; while the market is open the last candle is still forming and the one before it is used. The selection is the pure `liquidityLevels(days, weeks, hours, nowSec)`. `getLiquidityLevels()` fetches D/W/H1 on demand over one connection (`getCandlesMany`) and does not touch `runSession`. Numbers go in `<code>` so tapping copies them. The M15 message checks the same day and NY levels, but computes them from the signal candles (`indicators/levels.js`).

5. **Daily range bot** (`src/range/`, started inside the main process by `startRange()` in `src/range/scheduler.js`): forecasts XAUUSD's daily range (High − Low) from OANDA D1 candles with a HAR model and gives P25/P50/P75/P90 plus projected high/low levels. It sends a report at 07:00 Mon–Fri Asia/Ho_Chi_Minh (a restart up to 6 h later still sends a missed report) and an alert when the session's range passes P50/P90. It keeps its own D1 `watchCandles` connection, separate from `runSession`. The last report date is kept in `data/range-state.json` (read once at startup, then kept in memory), so a restart does not resend it. Its tunables are in `RANGE_DEFAULTS` (`src/range/index.js`). `/range` replies with the report (`rangeNow()`). The range line in signal messages is not wired in; `src/range/README.md` shows how.

6. **Entry advisor** (`src/advisor/`, started inside the main process by `startAdvisor()`): adds an `ĐỀ XUẤT` section (plain text, no emoji) to every M15 signal message. It says which of the 6 copy buttons to press, or to wait. The rule comes from replaying the buttons over the TradingView M15 history (~100 days, the plan limit) with an EA-faithful order simulator. The MACD side's Close button is recommended only when the D1 trend agrees: price versus the EMA20 of closed D1 candles, with ±0.3 D1 ATR counted as flat. Otherwise the advice is to wait, with the reason. Each of the 6 buttons shows a 🟢 (BUY) or 🔴 (SELL) dot and the first entry of its order rounded to an integer (the copy string keeps exact prices), in columns Close/Good/Deep. A row of label buttons sits above them: pressing Close copies the closed candle's close, Good its 6 ATR levels on both sides (two lines, `buy: …` and `sell: …`), Deep `High: …, Low: …`. Results and limits are in `src/advisor/README.md`.

Code comments, logs and user-facing messages are in Vietnamese. Keep them that way.

## Commands

- `npm start`: runs `node src/index.js` (needs a `.env`, see `.env.example`).
- `node src/range/run.js --print`: prints the daily range report to the console (fetches from TradingView, sends nothing to Telegram). `--check` prints a walk-forward accuracy check over the last 250 sessions; `--now` sends one report to Telegram.
- `node src/advisor/run.js --selftest`: checks the order simulator on synthetic candles (✓/✗). It needs no network.
- `node src/advisor/run.js --check [--tf 60] [--spread x] [--tpr x] [--exp min]`: replays the whole history and prints, per group × button, n, fill %, win % and EV with a 90% CI from a session bootstrap. It also prints fill % by NY hour and compares the advice rule with always taking the MACD side. Use `--tf 60 --exp 480` for the H1 cross-check.
- `node src/advisor/run.js --print [--at ISO]`: prints the M15 message for the last closed candle, or for the candle that closed by `--at`, and checks the 6 copy strings with `parseCommand` and the label row's prices against the candle. It needs `TELEGRAM_BOT_TOKEN` and sends nothing.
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

All tunables (symbol, timeframe, ATR/MACD lengths, CISD min series length, history, calendar hours/intervals, the entry advisor's `ADVISOR_*`) are constants in `src/config.js`.

## Architecture

`src/index.js` starts the Telegram bot (long polling), the calendar scheduler, the range bot, the entry advisor and the MT5 bridge. It then loops forever on `runSession()`, which resolves to `true` if the session received data. After such a session it reconnects after `RECONNECT_DELAY_MS` (5 s); after a session with no data (bad login, blocked IP, wrong symbol) the wait doubles up to `RECONNECT_MAX_MS` (60 s), so a persistent failure does not hit tradingview.com every 5 s. The range bot's reconnect loop uses the same backoff.

**Shared time helpers**
- `src/time.js` (pure, does not import `config.js`): `zonedParts(ms, timeZone)` returns `{ year, month, day, hour, minute, second, weekday }` from one cached `Intl.DateTimeFormat` per time zone (creating a formatter is expensive, so never build one per call), plus `dateKey`, `pad2`, `NY_TZ`, `VN_TZ`.
- `src/market.js`: `isGoldMarketOpen(ms)` (Sun 18:00 → Fri 17:00 New York, daily break 17:00–18:00, holidays not handled) and `staleWatchdog(staleMs, tickMs, onStale)` → `{ touch(), stop() }`. The watchdog only counts silence while the market is open (closed hours reset the count), and is used by both `session.js` and the range bot.

**TradingView client** (`src/tradingview/`): the project's own copy of the parts of `@mathieuc/tradingview` v4.1.2 it needs (that library is no longer maintained and is not a dependency any more). Its only dependency is `ws`. Everything imports from `src/tradingview/index.js`.
- `TradingViewClient` (`client.js`) is one WebSocket to `data.tradingview.com`. With `credentials` it first turns the `sessionid`/`sessionid_sign` cookies into an `auth_token` (`auth.js`, reads it from the chart page HTML); without them it connects anonymously. It answers heartbeats and fails with `CONNECTION_ERROR` after 60 s without data. When the socket closes it emits `close`, and every chart that was not closed on purpose emits `error` with code `DISCONNECTED`.
- `ChartSession` (`chart.js`, from `client.createChart()`) handles a single symbol and timeframe. `setMarket(symbol, { timeframe, count })` loads it and can be called only once per chart (a second call throws `INVALID_STATE`). Bars are kept as a sorted array of frozen `{ time, open, high, low, close, volume }` objects: a packet usually appends or replaces the last bar, and out-of-order bars (`fetchMore`, a resent series) trigger one dedupe + sort per packet. `candles` returns a copy from oldest to newest (the last one is still forming); per-tick code should read `lastCandle` / `candleCount` instead. It emits `update`, `symbolLoaded`, `seriesCompleted` and `error`.
- `getCandles({ symbol, timeframe, count, credentials, timeoutMs })` (`candles.js`) fetches once over its own connection. `getCandlesMany(queries)` loads several queries one after another over a single connection (one auth round-trip; one chart at a time to stay under the account's chart limit). Above 5000 bars it pages back with `fetchMore`. `watchCandles(query, { onData, onError })` resolves to `{ stop(), closed, latest }`; `onData` receives a frozen array of the last `count` bars. After it starts, an error is passed to `onError` and the watcher stops (`closed` resolves). The default timeout is 15 s.
- Errors are `TradingViewError` with a `code` (`errors.js`). Callers only branch on `code`, never on the message text.
- Not kept: quotes, studies/indicators, replay, chart types, backtests, the HTTP APIs. Port anything else you need from the library's `dist/` on GitHub (Mathieu2301/TradingView-API).

**Signal pipeline**
- `session.js`: `runSession()` opens one TradingView connection (`TradingViewClient` from `src/tradingview/`) and resolves when the client closes; it never rejects. Any chart error closes the client, so a broken session ends instead of hanging. A closed candle is detected when the forming candle's `time` changes (each tick only reads `chart.lastCandle`). The first update only records the open time. It then calls `analyzeClosedCandle(chart.candles.slice(0, -1))`, so the last element passed in is the candle that just closed. `staleWatchdog` reconnects after `STALE_TIMEOUT_MS` without updates while the gold market is open. While it is closed the connection is kept, so the first update of the new week still triggers analysis of Friday's last candle. Before sending, `publish()` calls `getAdvice(result)`, which is sync, never throws and returns `null` on error. It passes the result to `formatMessage0`.
- `analyze.js`: merges the outputs of `indicators/*` into one flat result object (`open`/`high`/`low`/`close`, `atr`, `rangeATR2` = candle range / ATR, `macd*`, `cisd*`, `pdh`/`pdl`/`nyh`/`nyl`, `upper0382…upper2000` / `lower0382…lower2000`).
- `indicators/atr.js` `calcLevels` builds the level keys as `close ± m*ATR` for m in `[0.382, 0.5, 0.618, 0.786, 1, 2]`, zero-padded to 4 digits. `orderPlans` in `src/orders.js` reads these keys by name, so renaming a level breaks the buttons and the advisor's simulation. The key suffixes are exported as `LEVEL_KEYS`, and the Good label button lists all 6 levels from them. `atrSeries(candles, len)` returns the same Wilder ATR for every bar; the advisor uses it on D1.
- `indicators/macd4c.js` ports a Pine-style 4-colour MACD (MACD line only, no signal line) and maps colour states to BUY/SELL. Its exported `ema` (SMA-seeded like Pine) is also used for the advisor's D1 EMA.
- `src/orders.js`: `orderPlans(r, tpR)` returns the 6 button orders `{ BUY: { C, G, D }, SELL: { C, G, D } }`, each `{ side, entries, sl, tp }`, where C = Close, G = Good and D = Deep. `orderText(plan)` turns one into the copy string. `buildKeyboard` and the advisor's simulation both use them, so the buttons and the statistics always describe the same orders.
- `indicators/cisd.js` `calcCisd` checks the closed candle for a pure CISD (no liquidity sweep required).
  - Bullish CISD: the closed candle is the first close above the open of the first candle in the latest run of consecutive bearish candles. A bearish CISD is the mirror case. A doji (close = open) belongs to no run.
  - Runs shorter than `MIN_SERIES_LEN` (config, default 2) are skipped as if they did not exist: the search keeps walking back to the latest run that is long enough. `calcCisd(candles, minLen)` takes an optional override.
  - It returns `cisd` (`BUY`/`SELL`/`null`) and `cisdLevel` (the open of the run's first candle).
  - It is recomputed from the candle history on every close and keeps no state.
  - When it fires, `formatMessage0` adds a `🔃 #CISD` line and `session.js` forwards the message to `FORWARD_CHAT_ID`. The bell is unchanged: the message stays silent unless the MACD state changed. On M15 gold it fires about 9 times on a full trading day with `MIN_SERIES_LEN = 2` (about 25 with 1).
- `indicators/levels.js`: the previous day's liquidity levels for the closed candle, with the same definitions as `/liq`.
  - `calcDayLevels(candles)` returns `{ pdh, pdl, nyh, nyl }`. PDH/PDL are the high/low of the previous D1 session (17:00 → 17:00 NY, `MARKET_CLOSE_HOUR_NY`). NYH/NYL are the high/low of that session's candles from `NY_SESSION_START` to `NY_SESSION_END` NY time. The levels come from the signal candles themselves, so `runSession` opens no extra connection.
  - "Previous" is relative to the closed candle's own session, not to now. The 16:45 NY candle is only reported at 18:00 NY and Friday's last candle on Sunday, and both still use the day before their own session. Over weekends and holidays the previous session is the latest one with candles. This is why `liquidityLevels`, which picks by `nowSec`, is not reused.
  - No gold session contains a DST change (2 a.m. Sunday, market closed), so NY hours inside a session are computed with arithmetic and each call makes only 2 `zonedParts` calls. The advisor replays it for every bar: about 45 ms over ~6,500 M15 bars.
  - If the candles start inside the previous session, that session may be incomplete, so every field is `null`. The window therefore needs about 2 sessions of bars. 500 M15 bars are plenty, but 500 M1 bars (`TIMEFRAME=1`) never are, so on M1 no level line is shown. If the previous session has no NY-hour candles, `nyh`/`nyl` are `null`.
  - `touchedLevels(r)` returns the levels the closed candle's high–low touched (`low ≤ level ≤ high`) as `[{ names, level, side }]`, high to low (`LIQ_LEVELS`; PDH ≥ NYH ≥ NYL ≥ PDL always holds). `side` (`above`/`below`/`at`) is where the candle closed. Equal levels are merged into one entry, e.g. `names: ['PDH', 'NYH']` when the day's high was made in the NY session. A candle that gaps over a level without touching it gets nothing.
  - `formatMessage0` adds one `💧 Chạm <names> <level>: đóng trên|dưới|đúng mức` line per entry. Over 4 sessions in early December 2026 about 1 M15 candle in 6 touched a level. The bell and the forward to `FORWARD_CHAT_ID` are unchanged.

**Telegram** (`outputs/telegram.js`): one shared grammY `bot` instance with the auto-retry plugin. Sending and command handling both use it. `sendTelegram` always uses HTML parse mode and swallows errors, so a Telegram failure never kills the TradingView session. HTML-escape any dynamic text (see `esc` in `calendar/format.js`).
- `formatMessage0(r, { mode, advice })` builds the message in this order:
  1. the header line, the detail line, the CISD line and the `💧 Chạm …` lines (only for levels the candle touched, see `indicators/levels.js`), then a blank line. The detail line puts the signal first, then the colour state, e.g. `🟢 BUY | Mua yếu ➜ Mua mạnh`;
  2. the `ĐỀ XUẤT` section from `advice`, left out when `advice` is `null`. It is plain text with no emoji: `ĐỀ XUẤT: <BUY|SELL> <Close|Good|Deep> <entry>` or `ĐỀ XUẤT: CHỜ – <reason>`, then the line `<days> phiên: <EV> / <EV> / <EV>` with the group's EV for Close / Good / Deep in button-column order;
  3. right after it, the line `ATR <atr> · Nến <range> xATR`.

  Blank lines are separators, so the line list filters only `null`, never `Boolean`.
- `buildKeyboard(r)` builds 3 rows in columns Close/Good/Deep.
  - Row 1 holds the column labels. They line up with the price buttons, which text in the message cannot do. Each is a copy button for the closed candle (`LABEL_COPY`): Close copies `r.close`; Good copies the 6 levels as two lines, `buy: <lower0382> - … - <lower2000>` and `sell: <upper0382> - … - <upper2000>` (the old message's last two lines, about 130 characters, under Telegram's 256 limit); Deep copies `High: <high>, Low: <low>`.
  - Rows 2–3 hold the 6 order buttons, the BUY row above the SELL row. Each button's text is a `SIDE_ICON` dot (🟢 BUY, 🔴 SELL) followed by the first entry of its order rounded with `Math.round`; the copy string keeps exact prices. On M15 the columns are about 0.4 ATR apart, so the three numbers in a row almost always differ (none repeated over the last 3,000 candles); on M1 two adjacent buttons can show the same integer. The buttons have no `style` (no colour).
  - `run.js --print` checks the label row's prices against the candle and the 6 order strings with `parseCommand`.

**Entry advisor** (`src/advisor/`, details in its README)
- `sim.js` (pure): `simulateOrder(bars, j0, { side, entry, sl, tp }, { spread, expSec, maxHold })` → `{ filled, R }`. It mirrors the EA's `PlaceSignalOrder`:
  - The order is placed at the open of bar `j0`.
  - If price is already past entry in the favourable direction, it opens at MARKET with risk from the fill price, and is rejected if SL is already crossed. Otherwise it is a LIMIT that expires after `expSec`.
  - TradingView prices are bid; ask = bid + spread.
  - The intrabar path is O→L→H→C for a bullish bar and O→H→L→C for a bearish one. A gap between bars executes at the next open. After `maxHold` bars the trade is marked to market.

  `simulatePlan` splits R over Deep's two entries like `toEaLines`.
- `trend.js` (pure): `prepareDaily(d1, len, asOfSec)` and `trendAt(ctx, price, nowSec, neutral)` → `{ dir }` (`null` without enough D1 data; `dir: null` means flat). It only uses D1 bars with `time + 86400 <= min(now, asOf)`. `asOf` is the fetch time, so a bar that was still forming when fetched is never used.
- `advice.js` (pure):
  - Groups: `A`/`X`/`N` for the MACD side (D1 same / opposite / flat) and `B`/`Z`/`M` for the other side.
  - `adviseEntry(r, { trend, stats })` returns `{ group, pick, groupStats }`.
  - Rule: A → pick the MACD side's Close button. X and N → wait. The advice ignores the news calendar.
- `stats.js`: `buildStats(bars, d1, opts)` replays every closed bar with the 500-bar window, the same as `session.js`. It skips the first 210 bars and the last 100, and simulates the 6 orders placed at the next bar's open. It returns:
  - `byGroup[g][C|G|D] = { n, ev }`, where EV is R per signal and an unfilled order counts as 0;
  - `fillByHour[8]`: NY 3-hour slots, both sides, `null` under 30 samples (printed by `--check` only);
  - `days`, `params` (`tpR`, `expMin`) and, with `keepRecords`, the per-signal `records` that `--check` reads.

  It yields with `setImmediate` every 250 bars: about 25 ms blocked at most, about 0.2 s in total.
- `index.js`:
  - `startAdvisor()` loads `TIMEFRAME` bars (count 20000, about 6,500 come back) and 600 D1 bars over one `getCandlesMany` connection. It does this at startup and every day at 17:05 NY (`ADVISOR_REFRESH_NY`). On error it retries after 5 min, doubling up to 60 min, and keeps the old data.
  - `getAdvice(r)` reads only memory. When `/tpr` or `/exp` no longer match the stats' params, it rebuilds them in the background from the bars already loaded.

**Runtime settings** (`src/settings.js`): `TP_R` in config is only the default. The owner changes it with `/tpr <value>` (0.5–10); it is persisted to `data/settings.json` and read via `getTpR()`. `/tpr` alone shows the current value. `/exp` works the same way for the default LIMIT expiry.

**Calendar** (`src/calendar/`)
- `api.js`: fetches the FF this-week feed, keeps only `country === 'USD' && impact === 'High'`, and normalises times to UTC ISO strings. A row with an unparseable date is dropped on its own; the rest of the feed is kept.
- `store.js`: `getFFEvents()` is the only entry point. It caches to `data/ff-cache.json` (gitignored) with a persisted `nextFetchAt`. Refresh is at most once every 65 min, there is a 6-min cooldown after every attempt (written *before* the request so restarts can't spam), and a 20-min backoff or `Retry-After` on HTTP 429. It falls back to stale cache on error and dedupes concurrent calls via `inflight`. FF rate-limits aggressively, so don't bypass this cache.
- `scheduler.js`: a `tick()` every 10s. Duplicate digests and pre-alerts are prevented by in-memory state only (`lastDigestDate`, `sentPre`), so a restart within the alert window can resend.
- `format.js`: all message builders plus the VN-timezone helpers `vnDateKey` and `hhmm` (formatters created once at module load). `todayMessage(events, now)` keeps only today's events itself. Day boundaries are computed in `CAL_TZ`, not UTC.
- `src/bot.js`: the `/today` and `/week` command handlers (they call `getFFEvents()` directly).

**Bridge MT5** (`src/bridge/`, `mt5/ea.mq5`)
- **Command syntax** (case-insensitive): `BUY|SELL <entry>[-<entry2>] SL <p> TP <p> R<usd> [EXP<min>]`, `SL <p>`, `TP <p>`, `BE`, `CANCEL`, `CLOSE [BUY|SELL]`. Any command may start with a pair prefix (`BTC BUY …`, `EU SL 1.083`, `BTC CLOSE`). The pairs and aliases are listed in `BRIDGE_SYMBOLS` in `src/config.js`. Without a prefix the pair is `BRIDGE_DEFAULT_SYMBOL` (gold). The special prefix `ALL` (`ALL CLOSE [BUY|SELL]`, `ALL CANCEL`, `ALL BE`) acts on every pair on the account; other commands with `ALL` are rejected. It is sent as `sym:"ALL"`, and `ALL BE` carries `bases` plus a flat `off_<PAIR>` key per pair so the EA picks each position's offset (positions on unknown pairs are skipped). Any command may also end with a target suffix `@<id>` (`BUY … R25 @B`, `ALL CLOSE @B`): `parseCommand` returns it as `target`, and only EAs whose `EA_ID` input (sent as `id` in HELLO) or account login equals it receive the command. Without a suffix every EA receives it. The copy buttons from `orderKeyboard` carry the same suffix. Every EA line carries `sym` (the standard name, e.g. `BTCUSD`), and `BE` also carries `offset` (that pair's `beOffset`). For pairs other than gold, the copy buttons from `orderKeyboard` carry the prefix. With two entries, R is split equally. `EXP` is the LIMIT expiry in minutes (0 = GTC, max 10080). If omitted, the server fills in the default from `getExpMin()`, which the owner changes with `/exp <min>` (persisted in `data/settings.json`, initial value `LIMIT_EXPIRY_MINUTES` in config). The EA has no expiry input of its own. The syntax is defined in `command.js` (`parseCommand`). `orderPlans`/`orderText` in `src/orders.js` produce the copy-button text (shown by `buildKeyboard` in `outputs/telegram.js`) in this same syntax (TP = `getTpR()` from `src/settings.js`, R = `DEFAULT_RISK_USD`), so the two must stay in sync.
- **`command.js`**: pure functions. `parseCommand` validates the command: SL and TP must be on the correct side of the entry, and R is required. `toEaLines` turns it into flat JSON lines, one per entry, e.g. `{"id","type":"BUY","entry","sl","tp","risk","exp"}`, `{"type":"SL","price"}`, `{"type":"BE"}`. The EA's JSON parser is naive, so keep payloads flat (no nesting, no arrays).
- **`tcp.js`**: a line-based TCP server on `BRIDGE_PORT` 3002. It does HELLO+token auth, PING/PONG, and drops EAs after 90 s of silence. A wrong token, or no HELLO within 5 s, gets `AUTH_FAILED` through `socket.end()` (so the EA actually receives it), and the socket is destroyed 2 s later if the EA does not close it. `broadcast(lines, target)` serialises the lines once and writes them in one write per EA (the EA splits on newlines), to every authenticated EA or only to those whose `id`/`login` equals `target`.
- **`bot.js`**: `message:text` is registered after the commands and only handles private chats from `TELEGRAM_OWNER_ID`. A valid trade command whose `message.date` is more than `TRADE_MAX_AGE_SEC` (60 s, config) old is not sent to the EAs, because Telegram keeps undelivered updates for 24 h and a restarted bot would otherwise fire stale orders; the bot replies with a warning instead. grammY handles updates one at a time, so the slow commands (`/today`, `/week`, `/liq`, `/range`) run in the background (`slow()`, not awaited) and never hold up a trade command sent right after them. `/tpr` and `/exp` share `settingCommand()`. `/ea` lists connected EAs.
- **`mt5/ea.mq5`**:
  - Lot size comes from `risk` and the distance to SL (`CalcLotForRisk`). `MAX_RISK_MONEY` is a per-account cap.
  - For BUY/SELL it places a LIMIT order at entry. If price has already moved past entry in the favourable direction, it opens at MARKET instead, with the lot recomputed.
  - `ResolveSymbolFor(sym)` maps the standard name to the broker's real symbol. It tries the exact name, then the first symbol whose name starts with it (`BTCUSDm`, `EURUSD.c`), and caches the result. An empty `sym` or `XAUUSD` uses the gold logic (`GOLD_CANDIDATES`). The chart may be switched to any pair: the EA only moves it (to gold) when the chart symbol is unusable, or always when `FORCE_GOLD_CHART` is on. A chart change keeps the socket open.
  - `OnTimer` runs every `SOCKET_TIMER_MS` (100 ms): it checks for an account change, then reads the socket. Gold symbol lookup, chart sync and the EA-managed LIMIT expiry run at most once per second.
  - `SL`/`TP`/`BE` apply to every open position on the pair given in the command. `CANCEL` deletes that pair's Buy/Sell Limits. `CLOSE` closes that pair's open positions, either all or one side, including manual trades unless `CLOSE_ONLY_OWN_POSITIONS` is set.
