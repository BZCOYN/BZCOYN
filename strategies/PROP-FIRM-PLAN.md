# Prop firm plan

PLAN ONLY. Not coded. This is for the next build.

## Account type on connect

After the access code, the user chooses:

- Personal account
- Prop firm account

Personal keeps the current behaviour. Prop firm opens the rule form below before the bot can start.

## Prop firm form

- Prop firm name (list, plus custom)
- Step: Step 1, Step 2, Funded
- Drawdown type: balance-based or trailing
- Daily loss limit (amount or percent)
- Max daily loss (hard stop for the day)
- Max floating loss
- Max open orders (default 5)
- Max lot size
- Commission per lot (so the robot can refuse a lot that costs too much in commission)
- News lock (optional): pause around high-impact news
- Hold time before trail: minimum minutes a basket must stay open before break-even or trailing is allowed. Some firms punish early close. After the timer, normal trail and target rules apply.
- Daily target still works. Hitting the target closes everything and stops, even during the hold window.

## Rules the robot must not break

- Never open if daily loss is already at the limit.
- Never open if floating loss is at the limit.
- Never open a lot whose commission plus the stop risk exceeds the remaining daily budget.
- Trailing drawdown accounts: the stop is measured from the high-water equity, not the start balance.
- Balance-based accounts: the stop is measured from the start-of-day balance.
- If the hold timer is set, break-even and trail wait until it expires. The target can still close the basket early.

## Not in this build

None of the above is in the live robot yet. Current robot is personal-account scalping only.
