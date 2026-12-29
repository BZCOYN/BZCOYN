# Strategies

Every strategy document you send is stored here. The robot does not read the PDF at trade time. The rules are coded into `api/bzcoyn/tickwireBot.ts` after the PDF is reviewed. The PDF stays here so the rules can be checked later.

## How they combine

More strategies make the robot better only when they are stacked as filters, not as competing entry buttons.

- One primary strategy decides the trade. Right now that is Eagle Way.
- Extra strategies act as confirmations. A trade is taken only when the primary agrees and the extra filters do not veto.
- They are never OR'd together. That is what made the robot open random buys and sells.
- If two strategies disagree on direction, the robot waits. No trade.

When you send a new PDF it is added here, its rules are written into a short note, and only the parts that improve the primary logic are coded in.

## Active

| Strategy | Role | Source |
|---|---|---|
| Eagle Way (Bacardi Fx) | Primary entry | `Eagle-Way-notes.md` |

## Pending

None yet. Drop the next PDF and it goes in this folder.
