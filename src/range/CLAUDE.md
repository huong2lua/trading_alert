# src/range/

`README.md` in this folder (Vietnamese, for the owner) explains the numbers, the HAR model, the options and the files. Update it together with the code.

- The bot keeps its own D1 connection (`watchCandles`), separate from `runSession`. Tunables are in `RANGE_DEFAULTS` (`index.js`).
- A tick that only moves the close cannot change the range, so alerts are checked only on a new high or low (at most every 5 s, `alertCheckMs`) and the model is not refitted on every tick.
- `signalText` and `checkTargets` are not used yet. They are kept on purpose, for a range line in the signal message.
