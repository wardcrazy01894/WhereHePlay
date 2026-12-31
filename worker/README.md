# whp-api — WhereHePlay's API worker

Leaderboard, display names and optional accounts. Design and trust model:
[docs/PLAN.md §API](../docs/PLAN.md). Deploy and admin:
[docs/OPERATIONS.md §API worker](../docs/OPERATIONS.md).

| File                 | What                                                                                                            |
| -------------------- | --------------------------------------------------------------------------------------------------------------- |
| `api.mjs`            | Entry: routing, rate limits, origin check. Exports only `default`.                                              |
| `api-lib.mjs`        | Validation, crypto, all SQL. Unit-tested.                                                                       |
| `bug-lib.mjs`        | Bug report → GitHub issue: defanging, caps, the GitHub call.                                                    |
| `api.test.mjs`       | Tests against real SQLite (`node:sqlite`) with the real migrations.                                             |
| `bug.test.mjs`       | Tests for `/bug` (GitHub is stubbed).                                                                           |
| `api-plans.test.mjs` | Pins the query plans (D1 bills rows read) and the `score_counts` triggers.                                      |
| `migrations/`        | D1 schema. Numbered; never edit one that has been applied remotely.                                             |
| `wrangler.toml`      | Bindings: `DB`, `RATE_LIMITER`, `LOGIN_LIMITER`, `BUG_LIMITER`, `ALLOWED_ORIGIN`, `GH_REPO`; secret `GH_TOKEN`. |

Local:

```bash
npm run worker:migrate:local
npm run worker:dev        # http://localhost:8787
```

All routes are `POST` with JSON:

| Route       | Body                                         | Returns                               |
| ----------- | -------------------------------------------- | ------------------------------------- |
| `/score`    | `token, board, date, score, marks, guesses?` | `rank, total, score, streak`          |
| `/board`    | `board, date, token?`                        | `total, entries[], locked?`           |
| `/player`   | `board, date, id, token?`                    | `name, streaks[], scores[]`           |
| `/history`  | `token`                                      | `scores[]` (the caller's own, all)    |
| `/me`       | `token`                                      | `name, username, streaks[], scores[]` |
| `/name`     | `token, name`                                | `name, username`                      |
| `/register` | `token, username, pass`                      | `name, username`                      |
| `/login`    | `username, pass, token?`                     | `token, name, username`               |
| `/logout`   | `token`                                      | —                                     |
| `/bug`      | `message, context, logs`                     | `url` of the GitHub issue             |

`board` is one of `nfl`, `nba`, `mixed`, `nfl-beginner`, `nba-beginner`,
`mixed-beginner`, `nfl-sicko`, `nba-sicko`, `mixed-sicko` (`BOARDS` in
`api-lib.mjs`; the `-beginner` boards ended on 2026-11-13, Sicko Mode took
their place the next day); anything else is a 400.

`/board` rows carry an `id` (the player's row number); `/player` takes it,
with the board and day it was listed on, and returns that player's streaks
and kept results (board, date, marks) for the stats dialog — 404 unless
`/board` shows that row to the caller: in that board's top 50 that day, or
the caller's own (`token`).

`/score`'s optional `guesses` is what was guessed on the way: five
`{k, s}`, `k` the id of the player asked and `s` the school id of each wrong
guess, `null` for a hint taken. Kept beside the result when well-formed
(`validateGuesses`), dropped silently otherwise; needs migration
`0003_guesses.sql`. `/board` puts them on each row only for a caller with a
result on that board that day, or for anyone once the day is over everywhere;
otherwise it answers `locked: true` and no row has any.

`rank` and `total` (and `/board`'s `total`) are read from `score_counts` —
results per score, per board and day, kept by triggers on `scores`
(migration `0004_read_budget.sql`, which the worker needs: migrate before
deploying). D1 bills rows read, so no route counts or walks a day's rows:
[docs/OPERATIONS.md §D1 read budget](../docs/OPERATIONS.md).

`pass` is the client-derived key (64 hex chars), never the password.

`/login`'s optional `token` is the device's current token: if it belongs to an
anonymous player, that player's results and streaks are folded into the
account and the anonymous player is deleted.
