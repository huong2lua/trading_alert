# src/calendar/

- **Always read events through `getFFEvents()`** (`store.js`). ForexFactory rate-limits aggressively and updates its feed hourly. The cache, the 6-minute cooldown (written *before* the request, so restarts cannot spam) and the longer wait on HTTP 429 are what keep the bot from being blocked.
- `api.js` keeps only USD events with High impact and turns times into UTC ISO strings. Day boundaries use Vietnam time (`src/format.js`), never UTC.
- `scheduler.js` ticks every 10 s and remembers what it sent in memory only. A restart inside a window can send the digest or an alert again, and a result sent after a restart is a plain message instead of a reply to its ⏰ alert.

## Results (`actuals.js`, `maybeResults`)

- The FF feed has no actual, so the number comes from the TradingView economic calendar (`TV_CAL_URL`). It needs no login but does need an `Origin` header.
- It is polled at most once a minute, and only while an event is waiting: from 30 s after its time until 30 min. Events at the same time go out together, or after 10 min with whatever has arrived. Speeches and statements have neither forecast nor previous and are skipped.
- `matchActual` pairs the two calendars by time and title words. When it finds nothing, the log says `Không lấy được kết quả tin USD lúc …`: check the TradingView title and add a row to `TV_ALIASES`.
- `usdBias` treats a higher number as good for USD, except for titles in `INVERSE_USD` (unemployment, jobless, claims).
