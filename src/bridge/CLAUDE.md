# src/bridge/

A typed command (`src/bot.js`) and a `/cisd` arm (`src/autotrade.js`) take the same path: `parseCommand` → `sendToEas` (`toEaLines` → `broadcast`) → EA. The EA side is in `mt5/CLAUDE.md`.

## Commands (`command.js`)

- The full syntax is in the header comment, the user's version in `HELP` (`src/bot.js`). Pairs, aliases, digits and BE offsets are in `BRIDGE_SYMBOLS` (`src/config.js`); no prefix means gold.
- `@<id>` reaches only EAs whose `EA_ID` or account login matches. The copy buttons from `orderKeyboard` repeat the pair prefix and the `@id`, so pasting one back reaches the same place.
- With two entries, R is split equally. The server always sends the LIMIT expiry (from `/exp` when the command has no `EXP`), because the EA has no expiry input of its own.
- Lines to the EA are flat JSON, one per entry. `ALL BE` therefore carries `bases` and one `off_<PAIR>` key per pair; the EA skips positions on pairs it does not find there.
- An order's `id` (send time in base 36) is only for the EA's log. Nothing uses it to remove duplicates: an account connected from two terminals places every order twice.
- "✅ … → 1 EA" means the line was sent. The EA writes rejections only to its own log.

## TCP (`tcp.js`)

- Line-based, port 3002. An EA has 5 s to send HELLO with the token and is dropped after 90 s of silence.
- `startBridge({ onReady, onEvent })` gets its hooks from `autobe.js` in `src/index.js`. An error thrown in a hook is only logged.

## Auto BE (`autobe.js`)

The EA does the work, because only it knows when a LIMIT fills. The bot used to send one `BE` for the whole pair N minutes after *sending* the order: LIMITs that filled later never got it, losing positions were skipped for good, and other positions on the pair were moved too.

- While it is on, BUY/SELL lines carry `beMin` and `beOffset`. Orders already placed keep their own N.
- `/autobe off` sends `{"type":"AUTOBE","min":0}` and the EAs drop their records. An EA that connects while it is off gets the same line (`onEaReady`).
- The EA answers `BE_DONE` once the SL has really moved. Reports within 3 s become one silent 🔒 message.
- An EA older than 6.50 does not send `"autobe":1` in HELLO and cannot do it: the owner is told once per run, and `/ea` and `/autobe` mark it.

Measured on M15, July–December 2026, on candles with a CISD, a MACD BUY/SELL change or an RSI fan (TP 2R, LIMIT expiry 240 min, 12,676 filled orders):

| Rule | TP | break-even | SL |
| --- | --- | --- | --- |
| N = 30 | 20% | 36% | 42% |
| N = 60 | 23% | 25% | 50% |
| old rule | 24% | 22% | 53% |
| no BE | 30% | 0% | 67% |

On one week of M1 candles N = 1 gave 6/82/11, so a small N closes almost everything at break-even. Average R differs very little between the rules.

## `BE <min>` (`bedelay.js`)

A timer in the bot that later sends a plain `BE`: it moves every position on the pair, unlike auto BE. One timer per pair + `@id`, in memory only, so a restart loses it. A plain `BE` for the same pair and `@id` sends at once and drops the timer.
