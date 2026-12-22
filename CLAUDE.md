# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

A long-running Node.js (ESM) process that does two things around Telegram:
1. **Telegram → MT5 bridge**: the owner pastes a trade command into a private chat with the bot, and the bot pushes it over TCP to every connected MT5 EA (`mt5/ea.mq5`).
2. **CISD auto-entry** (`src/autotrade.js`, `/cisd`): in a private chat the owner arms a one-shot trigger, e.g. `/cisd buy g`: when the next closed candle makes a bullish CISD, the bot sends the BUY Good order to the EAs and tells the owner. Candles come from **TradingView** over WebSocket (`src/tradingview/`, `OANDA:XAUUSD`, `TIMEFRAME` minutes, default M15), used only for `/cisd` and the short-SL warning. See "CISD auto-entry" under Architecture.

3. **Auto BE** (`src/bridge/autobe.js`, `/autobe`): when on, every BUY/SELL order (typed or fired by `/cisd`) tells the EA to move that order's own SL to break-even `N` minutes after it **fills**; if it is losing at that point, as soon as it is back in profit. The EA does the timing, not the bot. See "Auto BE" under Architecture.
4. **Short-SL warning** (`src/slwarn.js`): when a Close or Good order is placed (pasted or fired by `/cisd`) and its SL is short for that time of day, the bot's reply gets one extra `⚠️ SL ngắn` line. The order is still sent and the SL is not changed. See "Short-SL warning" under Architecture.

Everything else that used to live here (M15 signal channel, USD calendar, `/liq`, daily range bot) was removed; it is in git history (`develop` before branch `refactor/bridge-cisd`).

Code comments, logs and user-facing messages are in Vietnamese. Keep them that way.

## Commands

- `npm start`: runs `node src/index.js` (needs a `.env`, see `.env.example`).
- No build, lint or test framework is set up.

## Environment

`.env` is loaded through `dotenv/config` in `src/config.js`:
- `TELEGRAM_BOT_TOKEN` (required: `src/outputs/telegram.js` throws on import without it).
- `TELEGRAM_OWNER_ID`: the only Telegram user whose private messages are treated as trade commands and `/cisd`; owner notifications go to this chat.
- `SOCKET_TOKEN`: the shared secret EAs send in HELLO. Without it the bridge does not start.
- `LOG`: optional. `1` prints the routine logs: per-command and EA connect/disconnect `[BRIDGE]`, `[CISD]`, `[AUTOBE]` and the TradingView reconnect line (set it locally, leave it out on the server). Errors, warnings (`console.error`/`console.warn`) and the startup lines (`[BRIDGE] Chờ EA tại …`, `TradingView: …`, `Loaded => …`, `Bot @… đang nhận lệnh`) always print. Routine logs go through `log`/`tagged(tag)` from `src/log.js`.
- `TIMEFRAME`: TradingView timeframe for `/cisd` (default 15). Only minute values can be armed; with `D`, `W`… `/cisd` refuses.
- `TV_SESSION`, `TV_SIGNATURE`: TradingView cookies `sessionid` / `sessionid_sign`. Without both the connection is anonymous. `TV_SERVER`: `data` (default, free account) or `prodata` (paid account; the wrong cluster gives "pro on free cluster").

Other tunables (symbol, ATR length, CISD min series length, history size, watchdog timing, arm hours, bridge pairs) are constants in `src/config.js`.

## Architecture

`src/index.js` starts the Telegram bot (long polling) and the MT5 bridge. It then loops forever on `runSession()`, which resolves to `true` if the session received data. After such a session it reconnects after `RECONNECT_DELAY_MS` (5 s); after one that received nothing (bad login, blocked, network) the wait doubles up to `RECONNECT_MAX_MS` (60 s).

**Shared helpers**
- `src/time.js` (pure, does not import `config.js`): `zonedParts(ms, timeZone)` returns `{ year, month, day, hour, minute, second, weekday }` from one cached `Intl.DateTimeFormat` per time zone (creating a formatter is expensive, so never build one per call), plus `NY_TZ`, `VN_TZ`.
- `src/format.js`: `esc` (HTML-escape any dynamic text sent with HTML parse mode), `hhmm`, `ddmm` (VN time, formatters built once).
- `src/market.js`: `isGoldMarketOpen(ms)` (Sun 18:00 → Fri 17:00 New York, daily break 17:00–18:00, holidays not handled), and `staleWatchdog(staleMs, tickMs, onStale)`, which calls `onStale` after `staleMs` with no `touch()` while the market is open.
- `src/log.js`: `log(...)` prints only when `LOG=1`; `tagged(tag)` returns such a logger with a prefix (`[BRIDGE]`, `[CISD]`, `[AUTOBE]`). Use it for routine logs; errors, warnings and startup lines call `console.*` directly.
- `src/storage.js`: every state file under `data/` (`settings.json`, `autotrade.json`) is read and written through it. `readJson(file, fallback)` returns `fallback` when the file is missing (silently) or unreadable/corrupt (with a warning). `writeJson(file, data, space)` writes `<file>.tmp` and renames it over the file, so a crash mid-write never leaves a truncated file; it throws on error (`settings.js` uses it so `/tpr`, `/exp` and `/autobe` can report a failed write). `tryWriteJson(file, data, space)` logs the error and returns `false` instead; `autotrade.json` is written with it.

**TradingView candle source** (`src/tradingview/`, trimmed from @mathieuc/tradingview v4.1.2, needs `ws`)
- Unofficial chart WebSocket protocol: `auth.js` (cookies → auth_token), `client.js` (`TradingViewClient`, one socket), `chart.js` (`ChartSession`: one symbol + timeframe, `candles`, `lastCandle`, `candleCount`, `setMarket(symbol, { timeframe, count, maxBars })`), `protocol.js`, `emitter.js`, `errors.js`.
- `src/session.js` `runSession()`: one connection, `setMarket(SYMBOL, { timeframe: TIMEFRAME, count: HISTORY, maxBars: HISTORY })` so a connection alive for weeks still keeps only 500 candles. On every `update` it reads only the last (forming) candle; when its `time` changes, the previous candle has just closed and it analyses `chart.candles.slice(0, -1)` and passes the result to `rememberPlans` (`src/slwarn.js`), then `onClosedCandle`. The first update only records the forming candle and remembers the plans of the last closed candles (`seedPlans`, sends nothing). Any chart error, or `STALE_TIMEOUT_MS` (20 min) without updates while the market is open (`staleWatchdog`), closes the client. It never rejects and resolves to whether data arrived.
- A candle is only detected when the next one opens, so the 16:45 NY candle is reported at 18:00 and Friday's last candle on Sunday; `ARM_MAX_LAG_SEC` keeps those from firing.
- `analyze.js`: one flat result: `time`, `open`/`high`/`low`/`close`, `atr`, `cisd`/`cisdLevel`, `hourRange`, `upper0382…upper2000` / `lower0382…lower2000`.
- `indicators/hourrange.js` `calcHourRange(candles)` returns `hourRange`: the average high − low of the M15 candles in the hour right after the closed candle, at the same clock time in the earlier sessions of the window (about 5 with 500 bars). It is `null` with fewer than 8 samples or when `TIMEFRAME` is not `15`. Only the short-SL warning uses it.
- `indicators/atr.js` `calcLevels` builds the level keys as `close ± m*ATR` for m in `[0.382, 0.5, 0.618, 0.786, 1, 2]`, zero-padded to 4 digits. `orderPlans` in `src/orders.js` reads these keys by name, so renaming a level breaks `/cisd` orders.
- `indicators/cisd.js` `calcCisd` checks the closed candle for a pure CISD (no liquidity sweep required).
  - Bullish CISD: the closed candle is the first close above the open of the first candle in the latest run of consecutive bearish candles. A bearish CISD is the mirror case. A doji (close = open) belongs to no run.
  - Runs shorter than `MIN_SERIES_LEN` (config, default 2) are skipped as if they did not exist: the search keeps walking back to the latest run that is long enough. `calcCisd(candles, minLen)` takes an optional override.
  - It returns `cisd` (`BUY`/`SELL`/`null`) and `cisdLevel` (the open of the run's first candle), recomputed from the candle history on every close with no state.
- `src/orders.js`: `orderPlans(r, tpR)` returns 6 orders `{ BUY: { C, G, D }, SELL: { C, G, D } }`, each `{ side, entries, sl, tp }`, where C = Close, G = Good and D = Deep (`OPTION_NAME` holds the labels). `orderText(plan, risk = DEFAULT_RISK_USD)` turns one into a command string in the bridge syntax.

**Telegram** (`outputs/telegram.js`): one shared grammY `bot` instance with the auto-retry plugin, and `sendTelegram(text, { chatId, replyMarkup, silent })`, which always uses HTML parse mode and swallows errors (returns `null`). `notifyOwner(text, { replyMarkup, silent })` sends to `TELEGRAM_OWNER_ID` through one shared promise chain, so messages from `/cisd` and auto BE arrive in the order they were queued.

**Runtime settings** (`src/settings.js`): `TP_R` in config is only the default. The owner changes it with `/tpr <value>` (0.5–10); it is persisted to `data/settings.json` and read via `getTpR()` (TP of `/cisd` orders). `/tpr` alone shows the current value. `/exp` works the same way for the default LIMIT expiry, and `/autobe` for the auto-BE delay (`autoBeMin`, 0 = off, initial value `AUTO_BE_MINUTES` in config).

**Bridge MT5** (`src/bridge/`, `mt5/ea.mq5`)
- **Command syntax** (case-insensitive): `BUY|SELL <entry>[-<entry2>] SL <p> TP <p> R<usd> [EXP<min>]`, `SL <p>`, `TP <p>`, `BE`, `CANCEL`, `CLOSE [BUY|SELL]`. Any command may start with a pair prefix (`BTC BUY …`, `EU SL 1.083`, `BTC CLOSE`). The pairs and aliases are listed in `BRIDGE_SYMBOLS` in `src/config.js`. Without a prefix the pair is `BRIDGE_DEFAULT_SYMBOL` (gold). The special prefix `ALL` (`ALL CLOSE [BUY|SELL]`, `ALL CANCEL`, `ALL BE`) acts on every pair on the account; other commands with `ALL` are rejected. It is sent as `sym:"ALL"`, and `ALL BE` carries `bases` plus a flat `off_<PAIR>` key per pair so the EA picks each position's offset (positions on unknown pairs are skipped). Any command may also end with a target suffix `@<id>` (`BUY … R25 @B`, `ALL CLOSE @B`): `parseCommand` returns it as `target`, and only EAs whose `EA_ID` input (sent as `id` in HELLO) or account login equals it receive the command. Without a suffix every EA receives it. The copy buttons from `orderKeyboard` carry the same suffix. Every EA line carries `sym` (the standard name, e.g. `BTCUSD`), and `BE` also carries `offset` (that pair's `beOffset`). While auto BE is on, BUY/SELL lines also carry `beMin` and `beOffset`. For pairs other than gold, the copy buttons from `orderKeyboard` carry the prefix. With two entries, R is split equally. For gold only, an SL ≤ `SL_MAX_PIPS` (1000) in a BUY/SELL command is a distance in pips, not a price (`BUY 4152.35 SL100 R25` → SL 4142.35; with two entries it is measured from the farther one); `parseCommand` converts it, so `cmd.sl` is always a price and `slPips` only feeds the reply text. A TP is not added or changed. A standalone gold `SL <p>` that small is rejected, because it would move every SL to that price. `EXP` is the LIMIT expiry in minutes (0 = GTC, max 10080). If omitted, the server fills in the default from `getExpMin()`, which the owner changes with `/exp <min>` (persisted in `data/settings.json`, initial value `LIMIT_EXPIRY_MINUTES` in config). The EA has no expiry input of its own. The syntax is defined in `command.js` (`parseCommand`); `orderText` in `src/orders.js` produces strings in this same syntax, so the two must stay in sync.
- **`command.js`**: pure functions. `parseCommand` validates the command: SL and TP must be on the correct side of the entry, and R is required. `toEaLines` turns it into flat JSON lines, one per entry, e.g. `{"id","type":"BUY","entry","sl","tp","risk","exp"}` (plus `beMin`, `beOffset` when `getAutoBeMin() > 0`), `{"type":"SL","price"}`, `{"type":"BE"}`. An order's `id` is the send time in base 36, plus `.N` when several orders go out in the same millisecond (`/cisd buy g d`), then `-<entry number>`; the EA only logs it. The EA's JSON parser is naive, so keep payloads flat (no nesting, no arrays).
- **`tcp.js`**: a line-based TCP server on `BRIDGE_PORT` 3002. It does HELLO+token auth, PING/PONG, and drops EAs after 90 s of silence. A wrong token, or no HELLO within 5 s, gets `AUTH_FAILED` through `socket.end()` (so the EA actually receives it), and the socket is destroyed 2 s later if the EA does not close it. `broadcast(lines, target)` serialises the lines once and writes them in one write per EA (the EA splits on newlines), to every authenticated EA or only to those whose `id`/`login` equals `target`. `countClients(target)` counts the authenticated EAs that match. `listClients()` returns `[{ label, autoBe }]`; `autoBe` comes from `"autobe":1` in HELLO (EA 6.50 and later). `startBridge({ onReady, onEvent })` takes two hooks, wired to `autobe.js` in `src/index.js`: `onReady(client)` after AUTH_OK and `onEvent(client, msg)` for any JSON line an authenticated EA sends. An error thrown in a hook is only logged.
- **`dispatch.js`**: `sendToEas(cmd)` runs `toEaLines` → `broadcast` (to `cmd.target`, or every EA) and prints a `[BRIDGE]` line (with `LOG=1`). It returns the number of EAs. Typed commands (`bot.js`) and `/cisd` (`fire()` in `src/autotrade.js`) both send through it.
- **`bot.js`**: `message:text` is registered after the commands and only handles private chats from `TELEGRAM_OWNER_ID`. A valid trade command whose `message.date` is more than `TRADE_MAX_AGE_SEC` (60 s, config) old is not sent to the EAs, because Telegram keeps undelivered updates for 24 h and a restarted bot would otherwise fire stale orders; the bot replies with a warning instead. `/tpr` and `/exp` share `settingCommand()`. `/ea` lists connected EAs. `/cisd` (owner, private chat) replies with `cisdCommand(ctx.match, ctx.msg.date)` from `src/autotrade.js`.
- **`mt5/ea.mq5`**:
  - Lot size comes from `risk` and the distance to SL (`CalcLotForRisk`). `MAX_RISK_MONEY` is a per-account cap.
  - For BUY/SELL it places a LIMIT order at entry. If price has already moved past entry in the favourable direction, it opens at MARKET instead, with the lot recomputed.
  - `ResolveSymbolFor(sym)` maps the standard name to the broker's real symbol. It tries the exact name, then the first symbol whose name starts with it (`BTCUSDm`, `EURUSD.c`), and caches the result. An empty `sym` or `XAUUSD` uses the gold logic (`GOLD_CANDIDATES`). The chart may be switched to any pair: the EA only moves it (to gold) when the chart symbol is unusable, or always when `FORCE_GOLD_CHART` is on. A chart change keeps the socket open.
  - `OnTimer` runs every `SOCKET_TIMER_MS` (100 ms): it checks for an account change, then reads the socket. Gold symbol lookup, chart sync, the EA-managed LIMIT expiry and auto BE (`CheckAutoBe`) run at most once per second.
  - `SL`/`TP`/`BE` apply to every open position on the pair given in the command. The break-even level (entry ± offset, never moving SL backwards) is `BeTarget`, shared with auto BE. `CANCEL` deletes that pair's Buy/Sell Limits. `CLOSE` closes that pair's open positions, either all or one side, including manual trades unless `CLOSE_ONLY_OWN_POSITIONS` is set.

**CISD auto-entry** (`src/autotrade.js`)
- **`/cisd` syntax**:
  - No argument lists the arms, the connected EA count, the candle source line (the last processed TradingView candle) and the syntax.
  - `off [buy|sell]` cancels. It is accepted even when the message is stale.
  - `buy|sell <opts> [<level>] [R<usd>] [X<rr>] [SL<pips>] [EXP<min>] [<n>h] [@id]` arms. Options are `C`/`G`/`D`/`S` (or `CLOSE`/`GOOD`/`DEEP`/`CISD`, `RETEST` still accepted as the old name of `S`, combinable as `GD`, `GS`); `S` (CISD) is a LIMIT at `cisdLevel` with the Close order's SL, or the Deep order's SL when the level is beyond the Close SL (still invalid → not sent); each option is sent as its own order with its own R. `X<rr>` (e.g. `X3` = 1:3, `TP_R_MIN`–`TP_R_MAX`) sets that arm's TP RR; without it the arm uses `getTpR()` at fire time. `SL<pips>` (e.g. `SL100`; `SL_MIN_PIPS`–`SL_MAX_PIPS`, 1 pip = `PIP_SIZE` = 0.1) replaces the SL of every option with a fixed distance from its entry (Deep: from the second, farther entry); in an arm it is always a distance, never a price. `parseArm` is the pure parser.
  - Arming is refused when the message is older than `TRADE_MAX_AGE_SEC`, as for trade commands.
- **Arm lifecycle**:
  - There is one arm per side: BUY waits for a bullish CISD, SELL for a bearish one. A new arm replaces the old one on that side.
  - An arm fires once. It is removed, and the file written, before the orders go out.
  - It expires after `ARM_DEFAULT_HOURS` (4) unless `<n>h` is given (max `ARM_MAX_HOURS`, 8). A `setTimeout` per arm removes it on time and tells the owner.
  - Arms are kept in `data/autotrade.json`, read once at import; expired or invalid ones are dropped.
- **Level**: with a level, the arm fires only once price has reached it since arming. BUY needs a closed candle with low ≤ level, SELL one with high ≥ level, and the CISD candle itself counts. `reached` is persisted, and the owner gets a silent 📍 message when it flips.
- **Per closed candle**:
  - `session.js` calls `onClosedCandle(result)`. It never throws.
  - `decide(arm, r, nowMs, tfSec, marketOpen)` (pure) returns `expire`, `wait`, `stale` or `fire`.
  - `stale` (no trade, arm kept, owner told why): the market is closed now (`isGoldMarketOpen`), or the candle closed more than `ARM_MAX_LAG_SEC` (120 s) before now (`r.time` + timeframe). Late candles (daily break, weekend, reconnect) are caught by the lag check; the market check is a second guard so no order is placed while the market is shut.
- **Orders**:
  - `armOrders(arm, r, tpR)` (pure) builds each option's text with `orderText(orderPlans(r, tpR)[side][opt], risk)` (for `S`: `cisdLevelPlan`, `makePlan(side, [r.cisdLevel], C.sl or D.sl, tpR)` from `src/orders.js`; with the arm's `sl`, SL comes from `slFromPips` and TP is recomputed from it) plus ` EXP…`/` @id`, then runs it through `parseCommand`, so an auto order is exactly what a typed command would be, with TP from the arm's `x` or else `getTpR()`, and the default EXP from `getExpMin()` at fire time.
  - The orders go through `sendToEas` (`src/bridge/dispatch.js`), as for a typed command.
  - The owner gets one message per option with `orderKeyboard`, even when 0 EAs received it; the arm is still used up. Owner messages go through `notifyOwner` (one queue shared with auto BE) so they arrive in order.
  - `[CISD]` log lines print only with `LOG=1`.

**Auto BE** (`mt5/ea.mq5`, `src/bridge/autobe.js`)
- The EA does the work because only it knows when a LIMIT fills. The bot used to send one `BE` for the whole pair `N` minutes after *sending* an order: LIMITs that filled later never got it, losing positions were skipped for good, and other positions on the pair were moved too.
- `/autobe` shows the state; `/autobe <N>` (1–`AUTO_BE_MAX_MIN`) turns it on or changes N (orders already placed keep their own N); `/autobe off` or `0` turns it off. Persisted as `autoBeMin` in `data/settings.json`. Only orders placed while it is on are affected.
- **EA side**: after placing an order with `beMin`, `AddAutoBe` writes one terminal GlobalVariable, `fxbe_<login>_<ticket>_<beMin>_<beOffset>` (value = do not check again before this time), so it survives a terminal restart and needs no server connection. `CheckAutoBe` goes through them once per second:
  - It waits while the LIMIT is pending and until `beMin` minutes after `ORDER_TIME_DONE`, finds the position by `ORDER_POSITION_ID` = `POSITION_IDENTIFIER`, then waits until price is past entry ± offset and moves only that position's SL.
  - The record is deleted once SL is moved, SL is already at break-even or better, or the order/position is gone. After that the EA leaves the position alone, so the owner can move SL by hand.
  - It uses `TimeCurrent()` (last tick), which stands still while the market is closed. A failed move is retried after 5 s (temporary error or `INVALID_STOPS`) or 60 s. In the first minute after the terminal reconnects to the broker no record is deleted for a missing position, because the position list may still be loading.
- **Bot side** (`autobe.js`): `cancelAutoBe()` (on `/autobe off`) and `onEaReady` (an EA connects while it is off) send `{"type":"AUTOBE","min":0}`, which makes the EA drop its records. `onEaEvent` turns the EA's `BE_DONE` reports into one silent `🔒` owner message per 3 s, so that message means SL really moved. An EA older than 6.50 cannot do auto BE: the owner is told once per run when it connects, and `/ea` and `/autobe` mark it.
- Measured on M15, July–December 2026, on candles with a CISD, MACD BUY/SELL change or RSI fan (TP 2R, LIMIT expiry 240 min, 12,676 filled orders), N = 30 ends 20% at TP, 36% at break-even and 42% at SL; the old rule gave 24/22/53 and no BE 30/0/67. N = 60 gives 23/25/50. On one week of M1 candles N = 1 gave 6/82/11, so a small N closes almost everything at break-even. Average R differs very little between the rules.

**Short-SL warning** (`src/slwarn.js`)
- An SL is short when `|entry − SL| < SL_WARN[opt] × hourRange` (`SL_WARN` in config: Close 0.7, Good 0.45). ATR only looks back, so it is too low right before the hours when gold starts to move (06–08h and 18–21h VN).
- A pasted command does not say which button it came from, so `rememberPlans(r)` keeps the Close/Good orders of the last `REMEMBER_CANDLES` (32) closed candles in memory, and `slWarning(cmd)` matches side + entry + SL. Changing TP, R, EXP or `@id` still matches; hand-typed prices, Deep, `/cisd` option S, `/cisd` arms with `SL<pips>` and other pairs get no warning.
- `slWarning` returns the line or `null`. `src/bot.js` and `fire()` in `src/autotrade.js` call it after `sendToEas` and append the line to the reply, also when 0 EAs received the order.
- Measured on M15, July–December 2026, on candles with a CISD, MACD BUY/SELL change or RSI fan: about 12% of Close and 13% of Good orders are flagged; 52% / 65% of those hit the SL within an hour of the fill, against 33% / 50% of the others. The thresholds were chosen on the same data. It marks orders likely to be stopped early, not losing ones: Close expectancy is about the same in both groups. "SL inside the recent swing low" was tested and did not separate anything.
