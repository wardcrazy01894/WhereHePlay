# Operations

## What runs where, and what it costs

| Piece          | Where                                  | Cost    |
| -------------- | -------------------------------------- | ------- |
| Site           | GitHub Pages (public repo)             | $0      |
| CI / deploy    | GitHub Actions (public repo)           | $0      |
| API + database | Cloudflare Workers Free + D1 Free      | $0      |
| Photos         | hotlinked (league CDNs, Wikimedia)     | $0      |
| Domain         | whereheplay.com (Cloudflare Registrar) | ~$10/yr |

Free-tier headroom: Workers Free allows 100,000 requests/day and D1 Free 5 GB
and 5 million row reads/day; a finished daily is two or three requests.

## Live site

**https://whereheplay.com/** — `.github/workflows/deploy.yml` builds and
publishes on every push to `main`. The old address,
https://wardcrazy01894.github.io/WhereHePlay/, redirects there.

If the first deploy fails at "Configure Pages" with _Resource not accessible
by integration_, enable Pages once and re-run the job:

```bash
gh api -X POST repos/wardcrazy01894/WhereHePlay/pages -f build_type=workflow
```

Repo **Variables** (Settings → Secrets and variables → Actions → Variables),
baked into the bundle at build time:

- `VITE_API_ENDPOINT` — the worker URL. Unset → no leaderboard or accounts.
- `VITE_CF_BEACON_TOKEN` — optional Cloudflare Web Analytics.

After changing a Variable, re-run the deploy workflow (Actions → deploy → Run
workflow).

Open tabs pick up a new deploy by themselves within about five minutes, or
the next time the tab is focused (docs/PLAN.md §Auto-update). To confirm what
is live: `curl https://whereheplay.com/version.json`
should print the short hash of `main`.

## API worker

Deployed **by hand** with wrangler; it never deploys from CI.

The D1 database `whp-api` already exists (created 2026-11-11; its id is in
`worker/wrangler.toml`). To bring the worker up the first time:

```bash
npx wrangler login                      # if not already logged in
npm run worker:migrate                  # create the tables (remote)
npm run worker:deploy                   # prints the workers.dev URL
gh variable set VITE_API_ENDPOINT -b "https://whp-api.<account>.workers.dev"
gh workflow run deploy
```

Afterwards: `npm run worker:deploy` for code changes; `npm run worker:migrate`
**before** deploying code that needs a new migration.

Cross-device sync also lives in the worker (`/me` returns the player's
streaks and recent results): until it is redeployed the site behaves as
before — nothing syncs, nothing breaks.

The stats page adds the player's results from other devices through
`/history`: until `npm run worker:deploy` is run it shows the device's own
days and says the leaderboard could not be reached.

Player stats (the 📊 on a leaderboard row) are the `/player` route plus the
`id` on `/board` rows: until `npm run worker:deploy` is run the rows have no
📊 and nothing else changes. Migration `0002_scores_by_player.sql` adds the
index `/player` reads through (`npm run worker:migrate`); it is an index
only, so the route also works — by walking the table — before it is applied.

Guesses on the leaderboard (a name opens what that player guessed) need
migration `0003_guesses.sql` — a new `scores.guesses` column — and this one
is **not** optional: the worker's `/board` and `/login` read and copy that
column, so **run `npm run worker:migrate` first, then `npm run
worker:deploy`**. Deploying the code without the column breaks every
leaderboard. The other order is safe: the old worker ignores the column.
Until the worker is redeployed the site sends guesses the old worker
ignores, and names on the board stay plain text. Results from before the
deploy gain their guesses when the device that played them next opens that
day's results (inside the submission window).

The D1 read budget work (below) needs migration `0004_read_budget.sql` — an
index on `streaks`, and the `score_counts` table with the triggers that keep
it — and this one is **not** optional either: the worker's `/board` and
`/score` read `score_counts`, so **run `npm run worker:migrate` first, then
`npm run worker:deploy`**. Deploying the code without the table breaks every
leaderboard and every submit. The other order is safe, and worth doing at
once: the old worker keeps counting the rows itself, the triggers start
keeping the counts, and the index alone ends the most expensive read (a
player's streaks). The migration counts the results already stored.

**After migrating, and before deploying, check it took.** A `score_counts`
table that exists without its backfill does not make the new worker fail —
it just reports a total of 0. This must return `3, 1, 0, 0`:

```bash
npx wrangler d1 execute whp-api --remote -c worker/wrangler.toml --command \
  "SELECT (SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name LIKE 'scores_count_%') AS triggers, (SELECT COUNT(*) FROM sqlite_master WHERE name='streaks_player') AS idx, (SELECT COUNT(*) FROM (SELECT board,date,score,COUNT(*) FROM scores GROUP BY 1,2,3 EXCEPT SELECT board,date,score,n FROM score_counts)) AS missing, (SELECT COUNT(*) FROM (SELECT board,date,score,n FROM score_counts EXCEPT SELECT board,date,score,COUNT(*) FROM scores GROUP BY 1,2,3)) AS stale"
```

If `worker:migrate` fails with `incomplete input [code: 7500]` (D1's remote
migration path splits statements itself and has mishandled trigger bodies),
do NOT deploy; the current worker keeps working. Apply the file through the
import path instead — `npx wrangler d1 execute whp-api --remote -c
worker/wrangler.toml --file worker/migrations/0004_read_budget.sql` (the
database can be briefly unavailable while it runs) — then record it, or the
next `migrations apply` retries the same file and blocks later migrations:
`INSERT INTO d1_migrations (name) VALUES ('0004_read_budget.sql')`. Run the
check again before deploying.

A new leaderboard board (e.g. the `-sicko` boards) is a worker code
change: until `npm run worker:deploy` is run, the deployed worker answers
`unknown board`, and that daily plays normally but shows "The leaderboard is
unavailable right now." No migration is involved (`board` is free text).

- `ALLOWED_ORIGIN` in `worker/wrangler.toml` must list every origin the site
  is served from (add a custom domain here before cutting over).
- The two `[[ratelimits]]` bindings need no account resource. The worker
  refuses to run without `RATE_LIMITER`.
- There is no cron trigger (the account's free slots are used by other
  projects); old scores are pruned lazily from `/score`.
- Logs: `npx wrangler tail -c worker/wrangler.toml`.

### D1 read budget

D1 bills **rows read**, and the Workers Free plan allows **5,000,000 a day
(resets 00:00 UTC) across the whole Cloudflare account** — every game's
database shares it. Past the cap, D1 queries fail until the reset: here the
leaderboard, accounts and sync vanish (the game itself still plays), and the
other games' backends fail with it. A sibling game hit the cap's warning on
2026-12-30 with ~800 players in a day, so this worker's reads were measured
and the ones that grew with the data were reshaped (migration 0004):

| Read                                  | When                        | Rows read before                   | Now                 |
| ------------------------------------- | --------------------------- | ---------------------------------- | ------------------- |
| a player's streaks                    | `/me` (every page load)     | the whole `streaks` table          | that player's (≤ 9) |
| a board's total                       | `/board`                    | every result of the day (N)        | ≤ 21                |
| a submit's rank and total             | `/score`                    | N + every better result            | ≤ 23                |
| "is this row in the top 50?"          | `/player`                   | every result at that score or over | ≤ 51                |
| is the device's player anonymous?     | sign-in (×3), sign-out      | every anonymous player / account   | 1                   |
| the retention prune                   | once a day                  | the whole `scores` table           | 4 per row deleted   |
| the top 50 with names and streaks     | `/board`                    | about 200                          | unchanged           |
| "which anonymous players are unused?" | once a day (the lazy prune) | every anonymous player, + streaks  | every anon. player  |

Measured on a local D1 with 1,000 results on a board: `/board` went from
about 1,200 rows to 210, `/score`'s standing from 1,000–1,450 to 9, `/me`'s
streaks from 2,000 to 3. A finished game with its board view and page load
now costs about 300 rows however many people play, where it cost several
thousand at 1,000 players — the day's total grew with the **square** of the
player count and now grows in line with it.

How: `score_counts` holds how many results stand at each score per board and
day (a score is one of 21 values), kept exact by triggers on `scores`, so
"how many played" and "how many beat this" never count rows. Hand edits to
`scores` (below) are followed by the same triggers — except `INSERT OR
REPLACE` over an existing result, which does not fire the delete trigger and
leaves the count one too high (the worker never does that). Should the counts ever
be doubted, this rebuilds them from the rows:

```bash
npx wrangler d1 execute whp-api --remote -c worker/wrangler.toml --command \
  "DELETE FROM score_counts; INSERT INTO score_counts (board, date, score, n) SELECT board, date, score, COUNT(*) FROM scores GROUP BY board, date, score"
```

`worker/api-plans.test.mjs` pins the query plans, so a change that makes a
request walk a day or a table again fails CI. A new trigger must keep
`BEGIN`/`END` in upper case and LF line endings — D1's remote migration
splitter breaks it otherwise (also pinned there).

What is left: a board view reads about 210 rows (four per row shown), so
5M rows is roughly 15,000–20,000 finished games a day across the account
with nothing else running; the next step would be a stored snapshot of each
board (as CampusPinShowdown has) or the Workers Paid plan ($5/month, 25
billion rows read a month). The once-a-day orphan prune still visits every
anonymous player.

To see what is spending the budget:

```bash
npx wrangler d1 insights whp-api --timePeriod 1d --sort-type sum \
  --sort-by reads --limit 12 --json -c worker/wrangler.toml
```

Look at `totalRowsRead` and `avgRowsRead` per query. A query whose average
grows with the day's player count, or with the age of the database, is the
one to fix.

### Bug reports (the `GH_TOKEN` secret)

In-app bug reports become GitHub issues through the worker's `/bug` route.
It needs one secret; until it is set the route answers 503 and the site
offers a prefilled issue link instead.

1. GitHub → Settings → Developer settings → Fine-grained tokens → Generate:
   resource owner `wardcrazy01894`, **only** the `WhereHePlay` repository,
   repository permission **Issues: Read and write** (nothing else).
2. `npx wrangler secret put GH_TOKEN -c worker/wrangler.toml` and paste it.
   No redeploy needed.
3. Send a test report from the site; it should appear under Issues with the
   labels `bug` and `from-app`. (Player requests from "Is he in the game?"
   use the same route and arrive labelled `player-request`.)

When the token expires reports quietly fall back to the prefilled link;
`npx wrangler tail -c worker/wrangler.toml` shows `bug: github issue create
failed` with GitHub's reason. Rotate by repeating step 1–2.

By-hand admin (there is no admin UI):

```bash
# Rename an offensive display name
npx wrangler d1 execute whp-api --remote -c worker/wrangler.toml \
  --command "UPDATE players SET name = '' WHERE name = 'the bad name'"
# Forgotten password: free the username (their scores stay on the old player)
npx wrangler d1 execute whp-api --remote -c worker/wrangler.toml \
  --command "UPDATE players SET username = NULL, pass_salt = NULL, pass_hash = NULL WHERE username = 'someone'"
```

## Share image (link-preview card)

`public/og-image.png` (1200×630) is the picture X, iMessage, Slack and Discord
show when someone posts a link to the site. **X shows no card at all for a
page without one** — a reply linking here went out bare on 2026-12-23 because
the page had the text tags only. `src/lib/socialCard.test.ts` now fails if the
image, its tags or `summary_large_image` go missing.

Its source is `scripts/og-image/index.html`; after a branding change run
`npm run og-image` (a headless Chrome screenshot, `scripts/og-image.mjs`;
`CHROME=` overrides the binary) and commit the PNG. The card carries the
game's own name and colours only: no player photos, no team or league marks.
The `og:image`/`twitter:image` URLs in `index.html` are absolute and must be
on the domain in `public/CNAME` (the test checks) — change them with the
domain.

X keeps a link's card for about a week, so a link posted before a change
keeps its old look for a while; a new post of the same link, or one with
`?v=2` on the end, picks up the new card.

## Custom domain

**whereheplay.com**, cut over on 2026-11-11.

- **Registrar + DNS:** Cloudflare (the same account as the worker). Records,
  all **DNS only** (grey cloud — GitHub must terminate TLS to issue its
  certificate): four apex `A` records to GitHub Pages
  (`185.199.108.153`, `.109.153`, `.110.153`, `.111.153`) and
  `CNAME www → wardcrazy01894.github.io`.
- **GitHub Pages:** custom domain set on the repo (Settings → Pages, or
  `gh api -X PUT repos/wardcrazy01894/WhereHePlay/pages -f cname=whereheplay.com`),
  HTTPS enforced once the certificate is issued. `public/CNAME` carries the
  domain in every build. `www` redirects to the apex.
- **Site:** `vite.config.ts` `base` is `'/'`.
- **Worker:** `ALLOWED_ORIGIN` lists `https://whereheplay.com` and
  `https://www.whereheplay.com` (plus the old github.io origin). It has to be
  deployed with the new origins **before** the site moves, or the
  leaderboard, accounts and bug reports are refused there.

Side effect of any domain move: browser storage is per address, so streaks,
the saved name and the sign-in on the old address do not carry over. People
with an account just sign in again; anonymous streaks restart.

## Repo settings

`bash scripts/protect-main.sh` applies branch protection: PR-only, three
required checks (strict), admins included, conversation resolution, no
force-push or deletion, squash merge, delete branch on merge. Also enabled:
Dependabot alerts and security updates, secret scanning with push protection.

## Dependency updates

`.github/dependabot.yml`: weekly, npm and GitHub Actions; minor and patch
updates arrive as one grouped PR per ecosystem, majors individually.
TypeScript majors are ignored until typescript-eslint supports them. Actions
are pinned by commit SHA. Dependency PRs get the same review as any other.

## Refreshing the data

See docs/DATA.md §Rebuilding. Do it in a PR; the dataset guard tests run in CI.
