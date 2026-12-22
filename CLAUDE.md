# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

A long-running Node.js (ESM) process around one Telegram bot, plus an MT5 Expert Advisor (`mt5/ea.mq5`). `src/index.js` starts the bot, the calendar, the range bot and the TCP bridge, then loops forever on `runSession()` (`src/session.js`), the TradingView connection behind the signal feed.

This file holds only what applies everywhere. Details are in a CLAUDE.md inside each folder, loaded when a file there is read or edited. **Write new details in that folder's CLAUDE.md, not here**, and only what the code comments do not already say.

## Features

1. **XAUUSD M15 signal feed** (`src/session.js` → `src/analyze.js` → `src/outputs/signal.js`): each closed OANDA:XAUUSD candle gets ATR, a 4-colour MACD, a CISD check, an RSI fan and the previous day's levels, and is posted with copy buttons. A message with a signal (⭐) also forecasts how much further price goes from each entry (`src/forecast.js`).
2. **USD high-impact calendar** (`src/calendar/`): a digest at 07:00 Mon–Fri, an alert 30 min before each event, the result after it; `/today`, `/week`.
3. **Telegram → MT5 bridge** (`src/bot.js`, `src/bridge/`, `mt5/ea.mq5`): the owner pastes a trade command into a private chat and the bot pushes it over TCP to the connected EAs.
4. **`/liq`** (`src/liquidity.js`): high/low of yesterday, of yesterday's NY session and of last week.
5. **Daily range** (`src/range/`): forecasts the day's High − Low; a report at 07:00 Mon–Fri, alerts at P50/P90, `/range`.
6. **CISD auto-entry** (`src/autotrade.js`, `/cisd`): a one-shot arm; the next candle with a matching CISD sends the order by itself.
7. **Auto BE** (`/autobe`, `src/bridge/autobe.js` and the EA): each order's SL goes to break-even N minutes after that order fills. Not the same as the command `BE <min>`, a timer kept by the bot (`src/bridge/bedelay.js`).
8. **Short-SL warning** (`src/slwarn.js`): one extra line in the reply when a Close/Good order has a short SL for that time of day. The order is still sent, SL unchanged.

Times shown to the user are Asia/Ho_Chi_Minh. Trading days run 17:00 → 17:00 America/New_York.

## Commands

- `npm start`: runs the bot with `.env`. **Do not run it with the real token while the server's bot is up**: Telegram answers 409 to one of the two, which then stops taking commands until it is restarted, and both keep posting, so every channel message goes out twice.
- `node src/range/run.js --print`: prints the daily range report. It uses TradingView but sends nothing to Telegram, so it is a safe smoke test. `--check` prints forecast accuracy over the last 250 sessions, `--now` sends one report to Telegram.
- There is no build, lint or test framework. `data/backtest-m15.json` and `data/backtest-m60.json` (local, gitignored) hold saved candles as `{ symbol, timeframe, bars: [[time, open, high, low, close], …] }` for offline checks.

## Environment

`.env` (template: `.env.example`) is loaded by `src/config.js`, which also holds the tunables as constants (the range bot's are in `RANGE_DEFAULTS`, `src/range/index.js`).

- `TELEGRAM_BOT_TOKEN`: required, `src/outputs/telegram.js` throws on import without it. `TELEGRAM_CHAT_ID`: the signal channel.
- `FORWARD_CHAT_ID`: optional, gets a forward of every M15 message that carries a signal. The bot must be able to post there.
- `CAL_DIGEST_CHAT_ID`, `CAL_ALERT_CHAT_ID`, `RANGE_CHAT_ID`: optional, default `TELEGRAM_CHAT_ID`. `RANGE_REPORT_TIME`, `RANGE_ALERTS`: see `src/range/README.md`.
- `TELEGRAM_OWNER_ID`: the only user whose private messages are trade commands.
- `SOCKET_TOKEN`: the secret EAs send in HELLO. Without it the bridge does not start.
- `TV_SESSION` + `TV_SIGNATURE`: optional TradingView login; anonymous unless both are set. `TV_SERVER`: `data` (default, free accounts) or `prodata` (paid accounts, Essential and up).
- `TIMEFRAME`: default `15`. Other values lose features: the short-SL warning needs `15`, `/cisd` needs a number of minutes, the level lines never appear on `1`, the forecast lines never on `5` or below nor above `240`.
- `LOG=1`: prints routine logs. Set it locally, leave it out on the server.

## Rules for every file

- Code comments, logs and user-facing messages are in Vietnamese. CLAUDE.md files are in English.
- **The trade path never waits.** `session.js` calls `onClosedCandle` (auto orders) before `publish`, and `sendToEas` is synchronous. grammY handles updates one at a time, so any command that loads data goes through `slow()` in `src/bot.js`, which does not await it; otherwise a trade command sent right after it would wait.
- **Signals keep no state.** Every indicator is recomputed from the candle history on each close, so a reconnect never resets or repeats one.
- **One order syntax, four places**: `orderText` (`src/orders.js`, copy buttons and `/cisd`), `parseCommand` and `toEaLines` (`src/bridge/command.js`), `ProcessSignalJson` (`mt5/ea.mq5`). Change them together. The EA's JSON parser is naive: flat objects only, no nesting, no arrays.
- `orderPlans` reads the ATR levels by key name (`upper0382` … `lower2000`, suffixes in `LEVEL_KEYS`, `src/indicators/atr.js`). Renaming one breaks the buttons.
- State files under `data/` go through `src/storage.js` (atomic write).
- Time: `zonedParts` (`src/time.js`) to calculate, `src/format.js` for VN time strings. Building an `Intl.DateTimeFormat` is expensive, so never build one per call.
- Telegram text is HTML: put dynamic text through `esc` (`src/format.js`).
- Routine logs use `log` / `tagged` (`src/log.js`). Errors, warnings and startup lines call `console.*` directly, so they always print.

## Where the details are

| Working on | Read |
| --- | --- |
| session loop, bot commands, orders, settings, `/liq`, `/cisd`, short-SL warning, price-run forecast | `src/CLAUDE.md` |
| CISD, RSI fan, MACD, day levels, `hourRange`, `volAhead` | `src/indicators/CLAUDE.md` |
| M15 message or buttons | `src/outputs/CLAUDE.md` |
| trade commands, TCP protocol, auto BE, `BE <min>` | `src/bridge/CLAUDE.md` and `mt5/CLAUDE.md` |
| calendar, event results | `src/calendar/CLAUDE.md` |
| TradingView connection, candles | `src/tradingview/CLAUDE.md` |
| daily range | `src/range/CLAUDE.md`, `src/range/README.md` |
| the EA | `mt5/CLAUDE.md` |
