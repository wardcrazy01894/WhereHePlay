/**
 * D1 bills rows READ (5,000,000 a day on the Workers Free plan, shared by
 * every database on the account — docs/OPERATIONS.md §D1 read budget). These
 * tests pin the query PLANS of the request paths against real SQLite with the
 * real migrations, so a query cannot quietly go back to walking a whole day's
 * scores, or a whole table, on every request.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
// node:sqlite needs Node >= 22.5 (package.json `engines`).
import { DatabaseSync } from 'node:sqlite'
import {
  BOARDS,
  TOP_LIMIT,
  BOARD_TOP_SQL,
  BOARD_TOTAL_SQL,
  STANDING_SQL,
  AHEAD_SQL,
  PLAYER_STREAKS_SQL,
  PRUNE_SCORES_SQL,
  ORPHAN_PLAYERS_WHERE,
  LOGOUT_SQL,
  dropIfAnonymousSql,
  submitAndRank,
  readBoard,
  readPlayer,
  adoptAnonymous,
  pruneOldScores,
  ensurePlayer,
} from './api-lib.mjs'

const MIGRATIONS = new URL('./migrations/', import.meta.url)
const migrationFiles = () => readdirSync(MIGRATIONS).sort()

/** Minimal D1-shaped adapter over node:sqlite (as in api.test.mjs). */
function d1(db) {
  const wrap = (sql, args) => ({
    all: () => ({ results: db.prepare(sql).all(...args) }),
    run: () => {
      const info = db.prepare(sql).run(...args)
      return { meta: { changes: Number(info.changes) } }
    },
    first: () => db.prepare(sql).all(...args)[0] ?? null,
  })
  return {
    prepare: (sql) => ({
      ...wrap(sql, []),
      bind: (...args) => wrap(sql, args),
    }),
    batch: async (stmts) => stmts.map((s) => s.all()),
  }
}

let raw
let db
beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  for (const f of migrationFiles())
    raw.exec(readFileSync(new URL(f, MIGRATIONS), 'utf8'))
  db = d1(raw)
})

const plan = (sql) =>
  raw
    .prepare('EXPLAIN QUERY PLAN ' + sql)
    .all()
    .map((r) => r.detail)
const DAY = '2026-12-30'
const marksFor = (score) => {
  // Any five marks that add up to `score` (a multiple of 25, 0..500).
  let left = score / 25
  return Array.from({ length: 5 }, () => {
    const m = Math.min(4, left)
    left -= m
    return m
  }).join('')
}
const addPlayer = (name = '') =>
  Number(
    raw
      .prepare(`INSERT INTO players (name, created_at) VALUES (?, 1)`)
      .run(name).lastInsertRowid,
  )
const play = (playerId, score, { board = 'nfl', date = DAY, at = 1 } = {}) =>
  submitAndRank(
    db,
    { board, date, score, marks: marksFor(score) },
    playerId,
    at,
  )
/** What the counts table must always equal: the scores, grouped. */
const grouped = () =>
  raw
    .prepare(
      `SELECT board, date, score, COUNT(*) AS n FROM scores
       GROUP BY board, date, score ORDER BY board, date, score`,
    )
    .all()
const counted = () =>
  raw
    .prepare(
      `SELECT board, date, score, n FROM score_counts ORDER BY board, date, score`,
    )
    .all()

describe('score_counts — how many results at each score, kept by triggers', () => {
  it('follows every insert, ignored re-insert, delete and hand edit', async () => {
    const ids = Array.from({ length: 8 }, () => addPlayer())
    const scores = [500, 500, 475, 300, 300, 300, 0, 25]
    for (const [i, id] of ids.entries()) await play(id, scores[i])
    await play(ids[0], 100) // a replay: the first result stands
    await play(ids[0], 425, { board: 'nba' })
    await play(ids[1], 425, { date: '2026-12-29' })
    expect(counted()).toEqual(grouped())
    expect(counted()).toContainEqual({
      board: 'nfl',
      date: DAY,
      score: 300,
      n: 3,
    })

    raw.prepare(`DELETE FROM scores WHERE player_id = ?`).run(ids[3])
    raw.prepare(`DELETE FROM scores WHERE score = 475`).run()
    expect(counted()).toEqual(grouped()) // and no row is left at n = 0
    // An admin fixing a row by hand (OPERATIONS) is followed too.
    raw.prepare(`UPDATE scores SET score = 50 WHERE player_id = ?`).run(ids[6])
    raw
      .prepare(
        `UPDATE scores SET date = '2026-12-28' WHERE player_id = ? AND board = 'nba'`,
      )
      .run(ids[0])
    // A change that moves no result (guesses kept later) changes nothing.
    raw.prepare(`UPDATE scores SET guesses = '[]'`).run()
    expect(counted()).toEqual(grouped())
  })

  it('follows a sign-in that folds an anonymous player into an account', async () => {
    const tok = 'a'.repeat(48)
    const anon = await ensurePlayer(db, tok, 1)
    const acct = addPlayer('Acct')
    raw.prepare(`UPDATE players SET username = 'acct' WHERE id = ?`).run(acct)
    await play(anon.id, 300)
    await play(anon.id, 200, { board: 'nba' })
    await play(acct, 500) // the account's own result for nfl stands
    expect(await adoptAnonymous(db, tok, acct, 2)).toBe(true)
    expect(counted()).toEqual(grouped())
    expect(counted()).toEqual([
      { board: 'nba', date: DAY, score: 200, n: 1 },
      { board: 'nfl', date: DAY, score: 500, n: 1 },
    ])
  })

  it('the migration counts the results that were already there', () => {
    const old = new DatabaseSync(':memory:')
    const files = migrationFiles()
    const at = files.findIndex((f) => f.startsWith('0004'))
    expect(at).toBeGreaterThan(0)
    for (const f of files.slice(0, at))
      old.exec(readFileSync(new URL(f, MIGRATIONS), 'utf8'))
    const ins = old.prepare(
      `INSERT INTO scores (board, date, player_id, score, marks, created_at)
       VALUES ('nfl', ?, ?, ?, '00000', 1)`,
    )
    ins.run(DAY, 1, 500)
    ins.run(DAY, 2, 500)
    ins.run(DAY, 3, 25)
    ins.run('2026-12-29', 1, 500)
    old.exec(readFileSync(new URL(files[at], MIGRATIONS), 'utf8'))
    expect(
      old
        .prepare(`SELECT date, score, n FROM score_counts ORDER BY date, score`)
        .all(),
    ).toEqual([
      { date: '2026-12-29', score: 500, n: 1 },
      { date: DAY, score: 25, n: 1 },
      { date: DAY, score: 500, n: 2 },
    ])
  })

  it('every trigger is written the way D1’s remote migration splitter needs', () => {
    // `wrangler d1 migrations apply --remote` splits statements server-side
    // and only keeps a trigger body whole when BEGIN is upper case and the
    // file has LF line endings (cloudflare/workers-sdk #14991, #15314). The
    // local path does not go through it, so this can only be pinned here.
    for (const f of migrationFiles()) {
      const sql = readFileSync(new URL(f, MIGRATIONS), 'utf8')
      expect(sql, f).not.toContain('\r')
      const code = sql.replace(/--.*$/gm, '')
      if (!/create\s+trigger/i.test(code)) continue
      // Nothing in a comment that a splitter could take for a statement end.
      for (const comment of sql.match(/--.*$/gm) ?? [])
        expect(comment, f).not.toMatch(/;|\b(begin|end)\b/i)
      expect(code, f).not.toMatch(/\b(begin|end)\b/)
      expect(code, f).not.toMatch(/\b(Begin|End)\b/)
      expect(code.match(/\bBEGIN\b/g)?.length, f).toBe(
        code.match(/\bCREATE TRIGGER\b/g)?.length,
      )
    }
  })
})

describe('standing and totals are the same answers as counting the rows', () => {
  it('rank, total and score of a submit; total of a board', async () => {
    const ids = Array.from({ length: 30 }, () => addPlayer())
    const scores = ids.map((_, i) => ((i * 7) % 21) * 25)
    for (const [i, id] of ids.entries()) {
      const got = await play(id, scores[i], { at: i })
      const sofar = scores.slice(0, i + 1)
      expect(got).toEqual({
        score: scores[i],
        rank: sofar.filter((s) => s > scores[i]).length + 1,
        total: i + 1,
      })
    }
    // A replay reports the standing of the result that stands.
    expect(await play(ids[4], 0)).toEqual({
      score: scores[4],
      rank: scores.filter((s) => s > scores[4]).length + 1,
      total: 30,
    })
    await play(ids[0], 500, { board: 'nba' })
    expect((await readBoard(db, 'nfl', DAY)).total).toBe(30)
    expect((await readBoard(db, 'nba', DAY)).total).toBe(1)
    expect((await readBoard(db, 'mixed', DAY)).total).toBe(0)
  })

  it('a first result on an empty board is 1 of 1', async () => {
    expect(await play(addPlayer(), 0)).toEqual({ score: 0, rank: 1, total: 1 })
  })
})

describe('reads that must not grow with the day’s player count', () => {
  it('a board’s total comes from the counts (at most 21 rows), not the scores', () => {
    expect(plan(BOARD_TOTAL_SQL)).toEqual([
      'SEARCH score_counts USING PRIMARY KEY (board=? AND date=?)',
    ])
  })

  it('a submit’s standing: its own row by key, then one pass over the counts', () => {
    const p = plan(STANDING_SQL)
    expect(p).toContain(
      'SEARCH score_counts USING PRIMARY KEY (board=? AND date=?)',
    )
    const onScores = p.filter((d) => /\bscores\b/.test(d))
    expect(onScores.length).toBeGreaterThan(0)
    for (const d of onScores)
      expect(d).toBe(
        'SEARCH scores USING INDEX sqlite_autoindex_scores_1 (board=? AND date=? AND player_id=?)',
      )
  })

  it('the top list walks the rank index and stops at the limit', () => {
    const p = plan(BOARD_TOP_SQL)
    expect(p).toContain('SEARCH s USING INDEX scores_rank (board=? AND date=?)')
    expect(p).toContain('SEARCH p USING INTEGER PRIMARY KEY (rowid=?)')
    expect(p).toContain(
      'SEARCH st USING INDEX sqlite_autoindex_streaks_1 (board=? AND player_id=?) LEFT-JOIN',
    )
    // Sorting only rows that tie on score AND finish time: the LIMIT ends
    // the walk. "USE TEMP B-TREE FOR ORDER BY" would read the whole day.
    expect(p).toContain('USE TEMP B-TREE FOR LAST TERM OF ORDER BY')
    expect(p).not.toContain('USE TEMP B-TREE FOR ORDER BY')
  })

  it('“is this row on the board?” stops counting at the limit', async () => {
    const p = plan(AHEAD_SQL)
    expect(p.filter((d) => d.startsWith('SEARCH scores'))).toEqual([
      'SEARCH scores USING COVERING INDEX scores_rank (board=? AND date=? AND score>?)',
      'SEARCH scores USING COVERING INDEX scores_rank (board=? AND date=? AND score=? AND created_at<?)',
      'SEARCH scores USING INDEX scores_rank (board=? AND date=? AND score=? AND created_at=?)',
    ])
    expect(AHEAD_SQL).toMatch(/LIMIT \?6\)/)
    // …and it still draws the line where the board does, ties included:
    // same score → earlier finisher; same instant → lower player id.
    const ids = Array.from({ length: 6 }, (_, i) => addPlayer('P' + i))
    await play(ids[0], 500, { at: 5 })
    await play(ids[1], 500, { at: 3 })
    await play(ids[2], 500, { at: 3 })
    await play(ids[3], 475, { at: 1 })
    await play(ids[4], 500, { at: 9 })
    await play(ids[5], 0, { at: 0 })
    const order = [ids[1], ids[2], ids[0], ids[4], ids[3], ids[5]]
    expect((await readBoard(db, 'nfl', DAY)).entries.map((e) => e.id)).toEqual(
      order,
    )
    for (const top of [1, 2, 3, 4, 5, 6])
      for (const [i, id] of order.entries())
        expect(
          (await readPlayer(db, 'nfl', DAY, id, { top })) !== null,
          `row ${i + 1} with a top of ${top}`,
        ).toBe(i < top)
    expect(TOP_LIMIT).toBe(50)
  })
})

describe('reads that must not grow with the size of a table', () => {
  it('a player’s streaks are found by player, in board order, with no sort', () => {
    expect(plan(PLAYER_STREAKS_SQL)).toEqual([
      'SEARCH streaks USING INDEX streaks_player (player_id=?)',
    ])
  })

  it('the daily prune reaches old days through an index, board by board', async () => {
    const p = plan(PRUNE_SCORES_SQL)
    expect(p.join('\n')).not.toContain('SCAN')
    expect(p[0]).toMatch(
      /^SEARCH scores USING (COVERING )?INDEX \w+ \(board=\? AND date<\?\)$/,
    )
    // Every board is named: a board left out would never be pruned.
    const id = addPlayer()
    for (const board of BOARDS) {
      await play(id, 100, { board, date: '2025-01-01' })
      await play(id, 100, { board, date: DAY })
    }
    expect(await pruneOldScores(db, '2026-01-01')).toBe(BOARDS.size)
    expect(grouped().map((r) => r.date)).toEqual(Array.from(BOARDS, () => DAY))
    expect(counted()).toEqual(grouped())
  })

  it('the orphan prune no longer walks the streaks table', () => {
    const p = plan(`SELECT id FROM players WHERE ${ORPHAN_PLAYERS_WHERE}`)
    expect(p.join('\n')).not.toContain('SCAN streaks')
    expect(p).toContain('USING INDEX streaks_player FOR IN-OPERATOR')
    expect(p).toContain('USING INDEX scores_player FOR IN-OPERATOR')
  })

  it('folding in an anonymous player checks ONE player row, not all of them', () => {
    for (const table of ['scores', 'streaks', 'tokens']) {
      const p = plan(dropIfAnonymousSql(table))
      expect(p.join('\n'), table).not.toContain('SCAN')
      expect(p[0], table).toMatch(
        new RegExp(
          `^SEARCH ${table} USING (COVERING )?INDEX ${table}_player \\(player_id=\\?\\)$`,
        ),
      )
      expect(p, table).toContain(
        'SEARCH players USING INTEGER PRIMARY KEY (rowid=?)',
      )
    }
  })

  it('signing out checks ONE player row, not every account', () => {
    const p = plan(LOGOUT_SQL)
    expect(p[0]).toBe(
      'SEARCH tokens USING INDEX sqlite_autoindex_tokens_1 (token_hash=?)',
    )
    expect(p).toContain('SEARCH p USING INTEGER PRIMARY KEY (rowid=?)')
    expect(p.join('\n')).not.toContain('username')
  })
})
