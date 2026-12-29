# Strategy stack

Every PDF has its own vote. There are 28. Two of them abstain when they cannot read this market (SMT needs a second pair, Nasdaq open failure is a session setup).

## Vote

Each check counts how many of the 28 say up and how many say down. The activity log shows the full count and every name.

## When a trade is taken

1. One side must have more votes than the other, and at least 8.
2. That side must agree with the higher-timeframe trend when the trend is known.
3. A sniper entry in that direction must be ready: Eagle Way, pullback, structure, FVG, or scalp.
4. If the count agrees but no entry is ready, it waits and the log still shows the count.

## Log

- Waiting: `18 up, 6 down of 26 · Eagle Way up, Market Structure up, ...`
- Trade: the entry that took it, then the same count, then every strategy that agreed.

## Tie

Equal up and down is a tie. There is no tie-break.

- 10 up, 10 down: no side. It waits. Monitor says Scanning.
- 9 up, 8 down: up has the lead, but it still needs 8 or more and the higher-timeframe trend must agree or be unknown.
- If the trend says the other way, it waits even when the count has a winner.
- A strategy with no read does not vote, so it cannot create or break a tie.
