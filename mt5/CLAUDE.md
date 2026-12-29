# mt5/service.mq5

An MT5 **service** (`#property service`), not an Expert Advisor, since 7.00. It is still called "the EA" everywhere: `/ea`, `EA_ID`, "→ 1 EA". The protocol and the inputs are in the comments at the top of the file. There is no compiler here: the owner compiles and installs it in MetaEditor. Say so whenever it changes, and raise `#property version`.

A comment on the same line as an `input` replaces its name in the MT5 dialog, so comment inputs on the line above.

## Service, not EA

- It needs no chart. The EA was removed whenever its chart was closed, or a template or another profile was applied.
- It receives no events: no timer, `OnTradeTransaction` or `OnChartEvent`. Anything new (a fill, an SL hit) must be polled from `RunStep`. `Symbol()` is empty, so always pass the symbol.
- `RunStep` runs every `SOCKET_TIMER_MS` (100 ms) to read the socket; everything else runs once per second.
- MT5 starts it before the login is done and, unlike an EA, does not reload it on a new login. `RunStep` does the reset, so a new global that depends on the account must be reset there too.
- An old EA left on a chart of the same account doubles every order: `/ea` must list each account once.
- MetaQuotes' own VPS copies only charts that have an EA, and its docs do not mention services: assume a service does not run there. The last EA is 6.50, `mt5/ea.mq5` in git history, with the same protocol and records.

## Orders and levels

- **Orders** (`PlaceSignalOrder`): a LIMIT at the entry, or MARKET when price has already passed the entry in the favourable direction. The lot comes from the risk and the distance to SL (`LossPerLot`, rounded down by `FloorVolume`) and is recomputed for MARKET, where `MARKET_LOT_CAP` limits it. `MAX_RISK_MONEY` is a cap per account.
- After a TIMEOUT the order may already be on the server, so it is never sent again automatically.
- **Symbols** (`ResolveSymbolFor`): the exact name, else the *shortest* broker name that starts with it (`BTCUSD` → `BTCUSDm`). Gold has its own list, `GOLD_CANDIDATES`.
- `SL`, `TP`, `BE`, `CANCEL` and `CLOSE` act on the whole pair, manual trades included. `CANCEL_ONLY_OWN_ORDERS` and `CLOSE_ONLY_OWN_POSITIONS` limit the last two to the EA's own.
- `RunJobs` sends closes, cancels and SL/TP moves as an async batch, then retries what is left. A netting account closes only once, because closing twice would open the other side.

## Records that survive a restart

Terminal GlobalVariables: `fxexp_<login>_<ticket>` (expiry the broker refused, the EA cancels the LIMIT itself) and `fxbe_<login>_<ticket>_<beMin>_<beOffset>` (auto BE).

## Auto BE (`CheckAutoBe`)

- It counts from the fill (`ORDER_TIME_DONE`), not from when the order was placed. While the order is losing it waits, then moves only that position's SL. It needs no server connection.
- `BeTarget` is shared with the `BE` command and never moves SL backwards.
- Once SL has moved the record is deleted and the EA leaves the position alone, so the owner can move SL by hand.
- It uses `TimeCurrent()`, which stands still while the market is closed.
- In the first minute after the terminal reconnects no record is deleted for a missing position: the list may still be loading.
