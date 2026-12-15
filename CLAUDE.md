# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

A long-running Node.js (ESM) process that does two things around Telegram:
1. **Telegram → MT5 bridge**: the owner pastes a trade command into a private chat with the bot, and the bot pushes it over TCP to every connected MT5 EA (`mt5/ea.mq5`).
2. **CISD auto-entry** (`src/autotrade.js`, `/cisd`): in a private chat the owner arms a one-shot trigger, e.g. `/cisd buy g`: when the next closed candle makes a bullish CISD, the bot sends the BUY Good order to the EAs and tells the owner. Candles come from the **Exness Trader API** (`src/exness/`, XAUUSD bid, `TIMEFRAME` minutes, default M15). See "CISD auto-entry" under Architecture.

Everything else that used to live here (M15 signal channel, USD calendar, `/liq`, daily range bot, the TradingView client) was removed; it is in git history (`develop` before branch `refactor/bridge-cisd`).

Code comments, logs and user-facing messages are in Vietnamese. Keep them that way.

## Commands

- `npm start`: runs `node src/index.js` (needs a `.env`, see `.env.example`).
- `node src/exness/check.js`: read-only check of the Exness config; prints the access point and the last 5 closed candles.
- No build, lint or test framework is set up.

## Environment

`.env` is loaded through `dotenv/config` in `src/config.js`:
- `TELEGRAM_BOT_TOKEN` (required: `src/outputs/telegram.js` throws on import without it).
- `TELEGRAM_OWNER_ID`: the only Telegram user whose private messages are treated as trade commands and `/cisd`; owner notifications go to this chat.
- `SOCKET_TOKEN`: the shared secret EAs send in HELLO. Without it the bridge does not start.
- `BRIDGE_LOG`: optional. `1` prints the per-command and EA connect/disconnect `[BRIDGE]` logs (set it locally, leave it out on the server). Errors, warnings and the startup line always print.
- `TIMEFRAME`: candle minutes for `/cisd`, one of 1, 3, 5, 10, 15, 30, 60 (default 15). Anything else throws at startup (`EXNESS_TIMEFRAME` in config).
- `EXNESS_GATEWAY_URL` (the host from the DNS field of Exness Key Management, not api.exness.com), `EXNESS_API_KEY`, `EXNESS_PRIVATE_KEY` (128 hex chars or PEM PKCS#8), `EXNESS_ACCOUNT_ID`, `EXNESS_INSTRUMENT` (default `XAUUSD`). Without all four required ones (`EXNESS_READY`) no candles are fetched: the bot and bridge still run, `/cisd` warns that arms will never fire.

Other tunables (ATR length, CISD min series length, history size, candle fetch timing, arm hours, bridge pairs) are constants in `src/config.js`.

## Architecture

`src/index.js` starts the Telegram bot (long polling) and the MT5 bridge. If `EXNESS_READY`, it then loops forever on `runSession()`, which resolves to `true` if it loaded history. After such a session it restarts after `RECONNECT_DELAY_MS` (5 s); after one that loaded nothing (bad key, network) the wait doubles up to `RECONNECT_MAX_MS` (60 s).

**Shared helpers**
- `src/time.js` (pure, does not import `config.js`): `zonedParts(ms, timeZone)` returns `{ year, month, day, hour, minute, second, weekday }` from one cached `Intl.DateTimeFormat` per time zone (creating a formatter is expensive, so never build one per call), plus `NY_TZ`, `VN_TZ`.
- `src/format.js`: `esc` (HTML-escape any dynamic text sent with HTML parse mode), `hhmm`, `ddmm` (VN time, formatters built once).
- `src/market.js`: `isGoldMarketOpen(ms)` (Sun 18:00 → Fri 17:00 New York, daily break 17:00–18:00, holidays not handled).
- `src/storage.js`: every state file under `data/` (`settings.json`, `autotrade.json`) is read and written through it. `readJson(file, fallback)` returns `fallback` when the file is missing (silently) or unreadable/corrupt (with a warning). `writeJson(file, data, space)` writes `<file>.tmp` and renames it over the file, so a crash mid-write never leaves a truncated file; it throws on error and each caller decides whether to log or rethrow.

**Exness candle source** (`src/exness/`, taken from branch `feat/exness`, candle reading only)
- `signer.js`: Ed25519 request signing (headers `EXN-API-KEY`, `EXN-IDEMPOTENCY-KEY` (empty for GET), `EXN-TIMESTAMP`, `EXN-SIGN-VERSION: 1`, `EXN-DATA`, `EXN-SIGN`).
- `client.js`: `ExnessClient` (GET only) and the shared `getClient()`. Discovery `GET {gateway}/v1/trading/access-point?account_id=…` is cached; every other request goes to that access point. `get()` retries once after 1.1 s on HTTP 429. `getClosedCandles({ instrument, timeframe, tfMs, from, to })` returns closed candles in `[from, to)`, oldest first, `time` in ms, prices rounded to 3 decimals.
- Verified against the live API (2026-11-30): `from`/`to` **must be ISO 8601 strings** (epoch → error 3004); the API also returns the forming candle even though `to` is exclusive, so `getClosedCandles` filters it out; at most 1000 candles per request; candles are limited to 2 req/s; candle `time` is the open time. Exness bid candles differ from OANDA by a few cents, so ATR/levels match the Exness MT5 chart, not TradingView.
- `src/session.js` `runSession()`: loads `HISTORY` (500) closed candles by fetching backwards in `HISTORY_CHUNK_MS` chunks (7 days on M15, `900 × TF` on small timeframes to stay under 1000 per request; at most `MAX_HISTORY_CHUNKS`) and does not analyse them. It then sleeps until each candle boundary + `CANDLE_DELAY_MS`, skips boundaries whose candle opened while the market was closed (no API calls at weekends or in the daily break), fetches every candle after the last one held (back-fill, window capped at one chunk), retries up to `CANDLE_RETRIES` until the just-closed candle appears, and calls `onClosedCandle(analyzeClosedCandle(candles))` only when the last candle is the one that just closed (back-filled older candles are only recorded). Candles are converted to `{ time (Unix seconds, open time), open, high, low, close }`. It never rejects; it resolves after a history-load failure or `MAX_FETCH_ERRORS` consecutive fetch errors.
- `analyze.js`: one flat result: `time`, `open`/`high`/`low`/`close`, `atr`, `cisd`/`cisdLevel`, `upper0382…upper2000` / `lower0382…lower2000`.
- `indicators/atr.js` `calcLevels` builds the level keys as `close ± m*ATR` for m in `[0.382, 0.5, 0.618, 0.786, 1, 2]`, zero-padded to 4 digits. `orderPlans` in `src/orders.js` reads these keys by name, so renaming a level breaks `/cisd` orders.
- `indicators/cisd.js` `calcCisd` checks the closed candle for a pure CISD (no liquidity sweep required).
  - Bullish CISD: the closed candle is the first close above the open of the first candle in the latest run of consecutive bearish candles. A bearish CISD is the mirror case. A doji (close = open) belongs to no run.
  - Runs shorter than `MIN_SERIES_LEN` (config, default 2) are skipped as if they did not exist: the search keeps walking back to the latest run that is long enough. `calcCisd(candles, minLen)` takes an optional override.
  - It returns `cisd` (`BUY`/`SELL`/`null`) and `cisdLevel` (the open of the run's first candle), recomputed from the candle history on every close with no state.
- `src/orders.js`: `orderPlans(r, tpR)` returns 6 orders `{ BUY: { C, G, D }, SELL: { C, G, D } }`, each `{ side, entries, sl, tp }`, where C = Close, G = Good and D = Deep (`OPTION_NAME` holds the labels). `orderText(plan, risk = DEFAULT_RISK_USD)` turns one into a command string in the bridge syntax.

**Telegram** (`outputs/telegram.js`): one shared grammY `bot` instance with the auto-retry plugin, and `sendTelegram(text, { chatId, replyMarkup, silent })`, which always uses HTML parse mode and swallows errors (returns `null`).

**Runtime settings** (`src/settings.js`): `TP_R` in config is only the default. The owner changes it with `/tpr <value>` (0.5–10); it is persisted to `data/settings.json` and read via `getTpR()` (TP of `/cisd` orders). `/tpr` alone shows the current value. `/exp` works the same way for the default LIMIT expiry.

**Bridge MT5** (`src/bridge/`, `mt5/ea.mq5`)
- **Command syntax** (case-insensitive): `BUY|SELL <entry>[-<entry2>] SL <p> TP <p> R<usd> [EXP<min>]`, `SL <p>`, `TP <p>`, `BE`, `CANCEL`, `CLOSE [BUY|SELL]`. Any command may start with a pair prefix (`BTC BUY …`, `EU SL 1.083`, `BTC CLOSE`). The pairs and aliases are listed in `BRIDGE_SYMBOLS` in `src/config.js`. Without a prefix the pair is `BRIDGE_DEFAULT_SYMBOL` (gold). The special prefix `ALL` (`ALL CLOSE [BUY|SELL]`, `ALL CANCEL`, `ALL BE`) acts on every pair on the account; other commands with `ALL` are rejected. It is sent as `sym:"ALL"`, and `ALL BE` carries `bases` plus a flat `off_<PAIR>` key per pair so the EA picks each position's offset (positions on unknown pairs are skipped). Any command may also end with a target suffix `@<id>` (`BUY … R25 @B`, `ALL CLOSE @B`): `parseCommand` returns it as `target`, and only EAs whose `EA_ID` input (sent as `id` in HELLO) or account login equals it receive the command. Without a suffix every EA receives it. The copy buttons from `orderKeyboard` carry the same suffix. Every EA line carries `sym` (the standard name, e.g. `BTCUSD`), and `BE` also carries `offset` (that pair's `beOffset`). For pairs other than gold, the copy buttons from `orderKeyboard` carry the prefix. With two entries, R is split equally. `EXP` is the LIMIT expiry in minutes (0 = GTC, max 10080). If omitted, the server fills in the default from `getExpMin()`, which the owner changes with `/exp <min>` (persisted in `data/settings.json`, initial value `LIMIT_EXPIRY_MINUTES` in config). The EA has no expiry input of its own. The syntax is defined in `command.js` (`parseCommand`); `orderText` in `src/orders.js` produces strings in this same syntax, so the two must stay in sync.
- **`command.js`**: pure functions. `parseCommand` validates the command: SL and TP must be on the correct side of the entry, and R is required. `toEaLines` turns it into flat JSON lines, one per entry, e.g. `{"id","type":"BUY","entry","sl","tp","risk","exp"}`, `{"type":"SL","price"}`, `{"type":"BE"}`. An order's `id` is the send time in base 36, plus `.N` when several orders go out in the same millisecond (`/cisd buy g d`), then `-<entry number>`; the EA only logs it. The EA's JSON parser is naive, so keep payloads flat (no nesting, no arrays).
- **`tcp.js`**: a line-based TCP server on `BRIDGE_PORT` 3002. It does HELLO+token auth, PING/PONG, and drops EAs after 90 s of silence. A wrong token, or no HELLO within 5 s, gets `AUTH_FAILED` through `socket.end()` (so the EA actually receives it), and the socket is destroyed 2 s later if the EA does not close it. `broadcast(lines, target)` serialises the lines once and writes them in one write per EA (the EA splits on newlines), to every authenticated EA or only to those whose `id`/`login` equals `target`. `countClients(target)` counts the authenticated EAs that match.
- **`bot.js`**: `message:text` is registered after the commands and only handles private chats from `TELEGRAM_OWNER_ID`. A valid trade command whose `message.date` is more than `TRADE_MAX_AGE_SEC` (60 s, config) old is not sent to the EAs, because Telegram keeps undelivered updates for 24 h and a restarted bot would otherwise fire stale orders; the bot replies with a warning instead. `/tpr` and `/exp` share `settingCommand()`. `/ea` lists connected EAs. `/cisd` (owner, private chat) replies with `cisdCommand(ctx.match, ctx.msg.date)` from `src/autotrade.js`.
- **`mt5/ea.mq5`**:
  - Lot size comes from `risk` and the distance to SL (`CalcLotForRisk`). `MAX_RISK_MONEY` is a per-account cap.
  - For BUY/SELL it places a LIMIT order at entry. If price has already moved past entry in the favourable direction, it opens at MARKET instead, with the lot recomputed.
  - `ResolveSymbolFor(sym)` maps the standard name to the broker's real symbol. It tries the exact name, then the first symbol whose name starts with it (`BTCUSDm`, `EURUSD.c`), and caches the result. An empty `sym` or `XAUUSD` uses the gold logic (`GOLD_CANDIDATES`). The chart may be switched to any pair: the EA only moves it (to gold) when the chart symbol is unusable, or always when `FORCE_GOLD_CHART` is on. A chart change keeps the socket open.
  - `OnTimer` runs every `SOCKET_TIMER_MS` (100 ms): it checks for an account change, then reads the socket. Gold symbol lookup, chart sync and the EA-managed LIMIT expiry run at most once per second.
  - `SL`/`TP`/`BE` apply to every open position on the pair given in the command. `CANCEL` deletes that pair's Buy/Sell Limits. `CLOSE` closes that pair's open positions, either all or one side, including manual trades unless `CLOSE_ONLY_OWN_POSITIONS` is set.

**CISD auto-entry** (`src/autotrade.js`)
- **`/cisd` syntax**:
  - No argument lists the arms, the connected EA count, the candle source line (missing Exness config, or the last processed Exness candle) and the syntax.
  - `off [buy|sell]` cancels. It is accepted even when the message is stale.
  - `buy|sell <opts> [<level>] [R<usd>] [EXP<min>] [<n>h] [@id]` arms. Options are `C`/`G`/`D` (or `CLOSE`/`GOOD`/`DEEP`, combinable as `GD`); each option is sent as its own order with its own R. `parseArm` is the pure parser.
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
  - `stale` (no trade, arm kept, owner told why): the market is closed now (`isGoldMarketOpen`), or the candle closed more than `ARM_MAX_LAG_SEC` (120 s) before now (`r.time` + timeframe). Candles are fetched by the clock, so the 16:45 NY candle is processed at 17:00 (daily break) and Friday's last candle after the weekly close; the market check keeps those from placing orders while the market is shut.
- **Orders**:
  - `armOrders(arm, r, tpR)` (pure) builds each option's text with `orderText(orderPlans(r, tpR)[side][opt], risk)` plus ` EXP…`/` @id`, then runs it through `parseCommand`, so an auto order is exactly what a typed command would be, with TP from `getTpR()` and the default EXP from `getExpMin()` at fire time.
  - The orders go `toEaLines` → `broadcast`, as for a typed command.
  - The owner gets one message per option with `orderKeyboard`, even when 0 EAs received it; the arm is still used up. Owner messages go through one promise chain so they arrive in order.
  - `[CISD]` log lines always print.
