# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

A long-running Node.js (ESM) process that bridges Telegram to MT5. The owner pastes a trade command into a private chat with the bot, and the bot pushes it over TCP to every connected MT5 EA (`mt5/ea.mq5`). This branch (`mt5-bridge`) holds only that bridge. The M15 signal feed, the economic calendar and `/liq` live on `main`.

Code comments, logs and user-facing messages are in Vietnamese. Keep them that way.

## Commands

- `npm start`: runs `node src/index.js` (needs a `.env`, see `.env.example`).
- No build, lint or test framework is set up.

## Environment

`.env` is loaded through `dotenv/config` in `src/config.js`:
- `TELEGRAM_BOT_TOKEN`: required. `src/outputs/telegram.js` throws on import without it.
- `TELEGRAM_OWNER_ID`: the only Telegram user whose private messages are treated as trade commands.
- `SOCKET_TOKEN`: the shared secret EAs send in HELLO. Without it the bridge does not start.

Other tunables (`BRIDGE_HOST`, `BRIDGE_PORT`, `TP_R`, `DEFAULT_RISK_USD`) are constants in `src/config.js`.

## Architecture

`src/index.js` starts the Telegram bot (long polling, `src/bot.js`) and the TCP bridge (`src/bridge/tcp.js`).

**Telegram** (`src/outputs/telegram.js`): one shared grammY `bot` instance with the auto-retry plugin. It also exports `buildKeyboard`, which builds copy-to-clipboard order buttons from ATR levels (TP = `getTpR()`, R = `DEFAULT_RISK_USD`). Nothing on this branch calls it; it is kept for use with `/tpr`. HTML-escape any dynamic text with `esc` from `src/utils.js`.

**Runtime settings** (`src/settings.js`): `TP_R` in config is only the default. The owner changes it with `/tpr <value>` (0.5–10); it is persisted to `data/settings.json` (gitignored) and read via `getTpR()`. `/tpr` alone shows the current value.

**Bridge MT5** (`src/bridge/`, `mt5/ea.mq5`)
- **Command syntax** (case-insensitive): `BUY|SELL <entry>[-<entry2>] SL <p> TP <p> R<usd>`, `SL <p>`, `TP <p>`, `BE`, `CANCEL`, `CLOSE [BUY|SELL]`. With two entries, R is split equally. The syntax is defined in `command.js` (`parseCommand`). `buildKeyboard` and `orderKeyboard` produce copy-button text in this same syntax, so they must stay in sync.
- **`command.js`**: pure functions. `parseCommand` validates the command: SL and TP must be on the correct side of the entry, and R is required. `toEaLines` turns it into flat JSON lines, one per entry, e.g. `{"id","type":"BUY","entry","sl","tp","risk"}`, `{"type":"SL","price"}`, `{"type":"BE"}`. The EA's JSON parser is naive, so keep payloads flat (no nesting, no arrays). `orderKeyboard` adds copy buttons (entry, TP, 1R/2R/3R/5R, SL) under the bot's reply to an order.
- **`tcp.js`**: a line-based TCP server on `BRIDGE_PORT` 3002. It does HELLO+token auth, PING/PONG, and drops EAs after 90 s of silence. `broadcast` sends to every authenticated EA; there are no groups.
- **`bot.js`**: `message:text` is registered after the commands and only handles private chats from `TELEGRAM_OWNER_ID`. `/ea` lists connected EAs. `/tpr` shows or changes `TP_R`.
- **`mt5/ea.mq5`**:
  - Lot size comes from `risk` and the distance to SL (`CalcLotForRisk`). `MAX_RISK_MONEY` is a per-account cap.
  - For BUY/SELL it places a LIMIT order at entry. If price has already moved past entry in the favourable direction, it opens at MARKET instead, with the lot recomputed.
  - `SL`/`TP`/`BE` apply to every open gold position. `CANCEL` deletes Buy/Sell Limits. `CLOSE` closes open gold positions, either all or one side, including manual trades unless `CLOSE_ONLY_OWN_POSITIONS` is set.
