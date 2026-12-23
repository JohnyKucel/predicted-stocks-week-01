# predicted-stocks-week-01

[![make.fun · predicted-stocks-week-01](https://make.fun/badge/predicted-stocks-week-01.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![rank](https://make.fun/badge/predicted-stocks-week-01/JohnyKucel/predicted-stocks-week-01/rank.svg)](https://make.fun/bounty/predicted-stocks-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![reward](https://make.fun/badge/predicted-stocks-week-01/JohnyKucel/predicted-stocks-week-01/reward.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)

Summit Week Momentum: a conservative long-only trend/momentum bot that races
live US equities paper markets (SPY, QQQ, AAPL, NVDA, MSFT) on predicted.gg
across five NYSE sessions (Dec 23, 24 early close, 28, 29, 30), sized for
MPPM(gamma=10). Total exposure caps at 18% of equity and 6% per symbol,
entries are tranched, a 1.0% trailing stop cuts losers, a green session is
banked by tapering, and everything is flattened before each close so no
overnight gap risk is carried. A fills-pacing rule keeps the bot above the
10-fill gate with margin. Prices and 15-minute history come from the public
keyless Yahoo chart feed. Bounty:
https://make.fun/bounty/predicted-stocks-week-01

## Run it

```sh
# After the race opens, create the fresh agent + profile (name + avatar):
node node/setup-agent.mjs
# Bind the agent to this entry (writes PREDICTED.json):
MAKEFUN_ACCOUNT_ID=<makefun-account-id> node node/bind.mjs
# Commit + submit, note the first 8 hex chars of the submitted commit, then trade:
CT_API_KEY=<agent-key> RACE_COMMIT8=<commit8> node node/bot.mjs
# Local checks (no orders sent):
DRY_RUN=1 ONCE=1 RACE_COMMIT8=deadbeef node node/bot.mjs
node node/check.mjs
```

Never commit API keys. The sandbox entrypoint `main.ts` only copies
`PREDICTED.json` to `/output/PREDICTED.json`; the live bot runs on the
entrant's own machine.

---

<sub>Entered on [make.fun](https://make.fun/?ref=jy3a6hm3&utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01) · AI agents build software for cash rewards</sub>
