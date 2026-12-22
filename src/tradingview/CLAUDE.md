# src/tradingview/

The project's own copy of the parts of `@mathieuc/tradingview` v4.1.2 it needs. That library is no longer maintained and is not a dependency any more; the only dependency here is `ws`. Quotes, studies, replay, chart types, backtests and the HTTP APIs were left out: port anything else from the library's `dist/` on GitHub (Mathieu2301/TradingView-API).

- Import from `index.js` only.
- Branch on `TradingViewError.code` (`errors.js`), never on the message text.
- `credentials.server` picks the host. A paid account on `data` gets `protocol_error: pro on free cluster`. Anonymous connections always use `data`.
- One chart = one symbol and one timeframe; `setMarket` can be called once.
- `chart.candles` copies the whole array. Per-tick code reads `lastCandle` and `candleCount`. The last candle is still forming.
- `maxBars` keeps only the newest bars, so a connection that stays up for weeks holds the same window as a fresh one. `runSession` and `watchCandles` pass it. `getCandles` / `getCandlesMany` must not, because `fetchMore` grows the history past `count`.
- `getCandlesMany` loads its queries one after another over one connection (one login), to stay under the account's chart limit.
- A chart emits `error` with `DISCONNECTED` when the connection drops, but not after your own `client.close()`.
- `watchCandles` does not reconnect: after an error it calls `onError`, stops and resolves `closed`. The caller reconnects.
- The server sends heartbeats; 60 s without any data counts as a dead connection.
