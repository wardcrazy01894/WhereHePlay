import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
// node:sqlite needs Node >= 22.5 (package.json `engines`).
import { DatabaseSync } from 'node:sqlite'
import worker from './api.mjs'
import {
  validateScore,
  validateBoardQuery,
  mergeStreaks,
  validateName,
  validateUsername,
  scoreForMarks,
  advanceStreak,
  validDateKeys,
  safeEqual,
  ensurePlayer,
  submitAndRank,
  readBoard,
  readPlayer,
  readHistory,
  updateStreak,
  validatePlayerQuery,
  PLAYER_SCORES_LIMIT,
  pruneIfDue,
  pruneOrphanPlayers,
  registerAccount,
  adoptAnonymous,
  validateGuesses,
  dayIsOver,
  MAX_GUESSES_JSON,
  MAX_TOKENS_PER_ACCOUNT,
} from './api-lib.mjs'
import { guessesOf, readGuesses } from '../src/lib/guesses.ts'
import { giveUp, guess, newQuestion, takeHint } from '../src/lib/game.ts'
import { marks as marksOf } from '../src/lib/share.ts'

/** Minimal D1-shaped adapter over node:sqlite running the REAL migrations. */
function d1(db) {
  const wrap = (sql, args) => ({
    // Like D1: `.all()` resolves to `{ results }`, not a bare array.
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
function freshDb() {
  const raw = new DatabaseSync(':memory:')
  const dir = new URL('./migrations/', import.meta.url)
  for (const f of readdirSync(dir).sort())
    raw.exec(readFileSync(new URL(f, dir), 'utf8'))
  return d1(raw)
}

const tok = (c) => c.repeat(48)
const PASS = 'ab'.repeat(32)
const today = () => new Date().toISOString().slice(0, 10)

let db
let env
beforeEach(() => {
  db = freshDb()
  const allow = { limit: async () => ({ success: true }) }
  env = {
    DB: db,
    ALLOWED_ORIGIN: 'https://example.test',
    RATE_LIMITER: allow,
    LOGIN_LIMITER: allow,
  }
})

async function post(path, body, e = env, origin = 'https://example.test') {
  const res = await worker.fetch(
    new Request('https://api.test' + path, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    e,
    { waitUntil: () => {} },
  )
  return { status: res.status, body: await res.json() }
}

describe('mergeStreaks', () => {
  const s = (current, best, last_played_date) => ({
    current,
    best,
    last_played_date,
  })
  it('one side missing: the other', () => {
    const a = s(2, 4, '2026-11-11')
    expect(mergeStreaks(undefined, a)).toBe(a)
    expect(mergeStreaks(a, undefined)).toBe(a)
  })
  it('same day: the larger count', () => {
    expect(mergeStreaks(s(2, 2, '2026-11-11'), s(5, 6, '2026-11-11'))).toEqual(
      s(5, 6, '2026-11-11'),
    )
  })
  it('consecutive days chain, in either argument order', () => {
    const through10 = s(3, 3, '2026-11-10')
    const on11 = s(1, 1, '2026-11-11')
    expect(mergeStreaks(through10, on11)).toEqual(s(4, 4, '2026-11-11'))
    expect(mergeStreaks(on11, through10)).toEqual(s(4, 4, '2026-11-11'))
  })
  it('a gap: the newer run stands, but best is never lost', () => {
    expect(mergeStreaks(s(9, 9, '2026-11-01'), s(2, 2, '2026-11-11'))).toEqual(
      s(2, 9, '2026-11-11'),
    )
  })
})

describe('validation', () => {
  const now = new Date('2026-11-11T12:00:00Z')
  const good = {
    token: tok('a'),
    board: 'nfl',
    date: '2026-11-11',
    marks: '43210',
    score: 250,
  }

  it('accepts a consistent submission', () => {
    expect(validateScore(good, now).ok).toBe(true)
  })
  it('accepts the beginner and Sicko Mode boards', () => {
    for (const board of [
      'nfl-beginner',
      'nba-beginner',
      'mixed-beginner',
      'nfl-sicko',
      'nba-sicko',
      'mixed-sicko',
    ]) {
      expect(validateScore({ ...good, board }, now).ok).toBe(true)
      expect(validateBoardQuery({ board, date: good.date }, now).ok).toBe(true)
    }
    expect(validateScore({ ...good, board: 'beginner' }, now).ok).toBe(false)
    expect(validateScore({ ...good, board: 'nfl-sicko-x' }, now).ok).toBe(false)
  })
  it('rejects a score that does not match the marks', () => {
    expect(validateScore({ ...good, score: 500 }, now).error).toBe(
      'invalid score',
    )
  })
  it('rejects bad marks, boards, tokens and far-away dates', () => {
    expect(validateScore({ ...good, marks: '4321' }, now).ok).toBe(false)
    expect(validateScore({ ...good, marks: '43215', score: 250 }, now).ok).toBe(
      false,
    )
    expect(validateScore({ ...good, board: 'mlb' }, now).ok).toBe(false)
    expect(validateScore({ ...good, token: 'short' }, now).ok).toBe(false)
    expect(validateScore({ ...good, date: '2026-11-20' }, now).ok).toBe(false)
    expect(validateScore({ ...good, date: '2026-02-30' }, now).ok).toBe(false)
  })
  it('date window is UTC today −2..+1', () => {
    expect([...validDateKeys(now)].sort()).toEqual([
      '2026-11-09',
      '2026-11-10',
      '2026-11-11',
      '2026-11-12',
    ])
  })
  it('scoreForMarks adds the ladder', () => {
    expect(scoreForMarks('44444')).toBe(500)
    expect(scoreForMarks('00000')).toBe(0)
    expect(scoreForMarks('43210')).toBe(250)
  })
  it('names: trimmed, length-checked, charset-checked, filtered', () => {
    expect(validateName('  Spicy   Al ').value).toBe('Spicy Al')
    expect(validateName('A').ok).toBe(false)
    expect(validateName('x'.repeat(21)).ok).toBe(false)
    expect(validateName('<script>').ok).toBe(false)
    expect(validateName('F.u.c.k You').ok).toBe(false)
    expect(validateName("D'Angelo O-Neal Jr.").ok).toBe(true)
    expect(validateName('José Peña').ok).toBe(true)
  })
  it('names: lookalikes, fullwidth forms and leetspeak do not beat the filter', () => {
    expect(validateName('ｆｕｃｋ you').ok).toBe(false) // fullwidth → NFKC
    expect(validateName('sh1t head').ok).toBe(false) // leet
    expect(validateName('f\u00fack').ok).toBe(false) // accent folded
    expect(validateName('\u0455hit').ok).toBe(false) // Cyrillic ѕ: not Latin
    expect(validateName('\u0410dmin').ok).toBe(false) // Cyrillic А lookalike
    expect(validateName('a\u200bb').ok).toBe(false) // zero-width space
    expect(validateName('Ａｌ').value).toBe('Al') // fullwidth is normalised
    expect(validateName('Player 1').ok).toBe(true)
  })
  it('usernames are lowercased and restricted', () => {
    expect(validateUsername(' SpicyAl_1 ').value).toBe('spicyal_1')
    expect(validateUsername('ab').ok).toBe(false)
    expect(validateUsername('has space').ok).toBe(false)
  })
  it('safeEqual compares hex strings', () => {
    expect(safeEqual('abcd', 'abcd')).toBe(true)
    expect(safeEqual('abcd', 'abce')).toBe(false)
    expect(safeEqual('abcd', 'abc')).toBe(false)
  })
})

describe('advanceStreak', () => {
  it('starts, continues, holds and resets', () => {
    const a = advanceStreak(null, '2026-11-11')
    expect(a).toMatchObject({ current: 1, best: 1 })
    const b = advanceStreak(a, '2026-11-12')
    expect(b).toMatchObject({ current: 2, best: 2 })
    expect(advanceStreak(b, '2026-11-12')).toMatchObject({ current: 2 })
    expect(advanceStreak(b, '2026-11-14')).toMatchObject({
      current: 1,
      best: 2,
    })
    // An older day never rewinds it.
    expect(advanceStreak(b, '2026-11-10')).toMatchObject({
      current: 2,
      last_played_date: '2026-11-12',
    })
  })
})

describe('scores + board (real SQL)', () => {
  const NOW = 1_800_000_000_000
  const day = '2026-11-11'
  const sub = async (t, score, marks, at = NOW) => {
    const p = await ensurePlayer(db, tok(t), at)
    return submitAndRank(
      db,
      { board: 'nfl', date: day, score, marks },
      p.id,
      at,
    )
  }

  it('the first result stands; a replay cannot improve it', async () => {
    expect(await sub('a', 250, '43210')).toMatchObject({
      score: 250,
      rank: 1,
      total: 1,
    })
    expect(await sub('a', 500, '44444')).toMatchObject({
      score: 250,
      rank: 1,
      total: 1,
    })
  })
  it('ties share a rank; the board orders ties by who finished first', async () => {
    await sub('a', 300, '44400', NOW)
    await sub('b', 500, '44444', NOW + 1)
    expect(await sub('c', 300, '44400', NOW + 2)).toMatchObject({
      rank: 2,
      total: 3,
    })
    const me = await ensurePlayer(db, tok('c'), NOW)
    const board = await readBoard(db, 'nfl', day, me.id)
    expect(board.total).toBe(3)
    expect(board.entries.map((e) => e.score)).toEqual([500, 300, 300])
    expect(board.entries[2].you).toBe(true)
    expect(board.entries[0].name).toBe('Anonymous')
    // Nothing identifying leaks: the id is the row number /player is asked
    // with, never a username or a token.
    expect(board.entries.map((e) => e.id)).toContain(me.id)
    expect(Object.keys(board.entries[0]).sort()).toEqual([
      'id',
      'marks',
      'name',
      'score',
      'streak',
    ])
  })
  it('boards are independent per mode and day', async () => {
    await sub('a', 300, '44400')
    expect((await readBoard(db, 'nba', day)).total).toBe(0)
    expect((await readBoard(db, 'nfl', '2026-11-12')).total).toBe(0)
  })
  it('a second concurrent register on the same player is refused, not faked', async () => {
    const p = await ensurePlayer(db, tok('a'), NOW)
    // Both requests read the player before either wrote (username still null).
    expect((await registerAccount(db, p, 'first_one', PASS)).ok).toBe(true)
    const second = await registerAccount(db, p, 'second_one', PASS)
    expect(second).toMatchObject({ ok: false, status: 409 })
    expect(
      db
        .prepare('SELECT username FROM players WHERE id = ?1')
        .bind(p.id)
        .first().username,
    ).toBe('first_one')
  })
  it('prunes stale anonymous players with nothing to their name, and only those', async () => {
    const OLD = NOW - 90 * 86_400_000
    await ensurePlayer(db, tok('a'), OLD) // stale, empty → pruned
    await sub('b', 100, '40000', OLD) // stale but has a score → kept
    const acct = await ensurePlayer(db, tok('c'), OLD) // stale but an account → kept
    await registerAccount(db, acct, 'keeper', PASS)
    await ensurePlayer(db, tok('d'), NOW) // empty but recent → kept
    expect(await pruneOrphanPlayers(db, NOW - 30 * 86_400_000)).toBe(1)
    expect(db.prepare('SELECT COUNT(*) AS n FROM players').first().n).toBe(3)
    expect(db.prepare('SELECT COUNT(*) AS n FROM tokens').first().n).toBe(3)
  })
  it('pruneIfDue runs once per UTC day', async () => {
    const now = new Date('2026-11-11T00:00:00Z')
    expect(await pruneIfDue(db, now)).toBe(0)
    expect(await pruneIfDue(db, now)).toBeNull()
  })
})

describe('player stats (real SQL)', () => {
  const NOW = 1_800_000_000_000
  const play = async (t, board, date, marks) => {
    const p = await ensurePlayer(db, tok(t), NOW)
    const row = { board, date, marks, score: scoreForMarks(marks) }
    await submitAndRank(db, row, p.id, NOW)
    await updateStreak(db, row, p.id, NOW)
    return p.id
  }

  it('validatePlayerQuery: a board, a day and a row id', () => {
    const ok = { board: 'nfl', date: '2026-12-14', id: 7 }
    expect(validatePlayerQuery(ok)).toEqual({
      ok: true,
      value: { ...ok, token: null },
    })
    // The caller's token is optional; a bad one is simply not theirs.
    expect(validatePlayerQuery({ ...ok, token: tok('a') }).value.token).toBe(
      tok('a'),
    )
    expect(validatePlayerQuery({ ...ok, token: 'nope' }).value.token).toBeNull()
    expect(validatePlayerQuery({ ...ok, board: 'golf' }).ok).toBe(false)
    expect(validatePlayerQuery({ ...ok, date: '2026-02-30' }).ok).toBe(false)
    for (const id of [0, -1, 1.5, '7', null, undefined, 2 ** 60])
      expect(validatePlayerQuery({ ...ok, id }).ok).toBe(false)
    expect(validatePlayerQuery(null).ok).toBe(false)
  })

  it('every result and streak of a player listed on that board that day', async () => {
    const a = await play('a', 'nfl', '2026-12-13', '44444')
    await play('a', 'nfl', '2026-12-14', '43210')
    await play('a', 'mixed-sicko', '2026-12-14', '00000')
    const b = await play('b', 'nfl', '2026-12-14', '11111')
    await db
      .prepare(`UPDATE players SET name = 'Al', username = 'al' WHERE id = ?1`)
      .bind(a)
      .run()

    const got = await readPlayer(db, 'nfl', '2026-12-14', a)
    expect(got).toEqual({
      name: 'Al',
      streaks: [
        { board: 'mixed-sicko', current: 1, best: 1, last: '2026-12-14' },
        { board: 'nfl', current: 2, best: 2, last: '2026-12-14' },
      ],
      // Newest first; no score (the marks say it), nothing but the result.
      scores: [
        { board: 'mixed-sicko', date: '2026-12-14', marks: '00000' },
        { board: 'nfl', date: '2026-12-14', marks: '43210' },
        { board: 'nfl', date: '2026-12-13', marks: '44444' },
      ],
    })
    // Never a username or a token.
    expect(JSON.stringify(got)).not.toMatch(/username|token|"al"/)
    expect((await readPlayer(db, 'nfl', '2026-12-14', b)).name).toBe(
      'Anonymous',
    )
  })

  it('opens nothing for a player who is not on that board that day', async () => {
    const a = await play('a', 'nfl', '2026-12-13', '44444')
    expect(await readPlayer(db, 'nfl', '2026-12-14', a)).toBeNull()
    expect(await readPlayer(db, 'nba', '2026-12-13', a)).toBeNull()
    expect(await readPlayer(db, 'nfl', '2026-12-13', a + 99)).toBeNull()
  })

  it('at most `limit` results, the newest ones', async () => {
    expect(PLAYER_SCORES_LIMIT).toBeGreaterThanOrEqual(400 * 6)
    const a = await play('a', 'nfl', '2026-12-12', '44444')
    await play('a', 'nfl', '2026-12-13', '44444')
    await play('a', 'nfl', '2026-12-14', '44444')
    const got = await readPlayer(db, 'nfl', '2026-12-12', a, { limit: 2 })
    expect(got.scores.map((r) => r.date)).toEqual(['2026-12-14', '2026-12-13'])
  })

  it('only the rows the board shows: its top, and the caller’s own', async () => {
    const day = '2026-12-14'
    const at = async (t, marks, when) => {
      const p = await ensurePlayer(db, tok(t), NOW)
      const row = {
        board: 'nfl',
        date: day,
        marks,
        score: scoreForMarks(marks),
      }
      await submitAndRank(db, row, p.id, when)
      return p.id
    }
    const first = await at('a', '44444', NOW)
    const tied = await at('b', '44440', NOW + 1)
    const later = await at('c', '44440', NOW + 2) // same score, finished later
    const last = await at('d', '00000', NOW + 3)
    const top = (id, n, callerId = null) =>
      readPlayer(db, 'nfl', day, id, { top: n, callerId })
    // A board of two rows lists a and b — the order /board uses.
    expect(await top(first, 2)).not.toBeNull()
    expect(await top(tied, 2)).not.toBeNull()
    expect(await top(later, 2)).toBeNull()
    expect(await top(last, 2)).toBeNull()
    expect(await top(later, 3)).not.toBeNull()
    // Outside the top, a row is on the board for its own player only.
    expect(await top(last, 2, last)).not.toBeNull()
    expect(await top(last, 2, first)).toBeNull()
    // The real board is the top TOP_LIMIT.
    expect(await readPlayer(db, 'nfl', day, last)).not.toBeNull()
  })

  it('readHistory: every kept result of one player, newest first, capped', async () => {
    const a = await play('a', 'nfl', '2026-12-13', '44444')
    await play('a', 'mixed', '2026-12-14', '43210')
    await play('a', 'nfl', '2026-12-14', '00000')
    await play('b', 'nfl', '2026-12-14', '11111')
    expect(await readHistory(db, a)).toEqual([
      { board: 'mixed', date: '2026-12-14', marks: '43210' },
      { board: 'nfl', date: '2026-12-14', marks: '00000' },
      { board: 'nfl', date: '2026-12-13', marks: '44444' },
    ])
    expect(await readHistory(db, a, 1)).toHaveLength(1)
    expect(await readHistory(db, null)).toEqual([])
  })

  it('the scores_player index exists (migration 0002)', async () => {
    const idx = await db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'index'`)
      .all()
    expect(idx.results.map((r) => r.name)).toContain('scores_player')
  })
})

describe('worker routes', () => {
  it('/history: the caller’s own results, and nobody else’s', async () => {
    const date = today()
    await post('/score', {
      token: tok('a'),
      board: 'mixed',
      date,
      score: 250,
      marks: '43210',
    })
    await post('/score', {
      token: tok('b'),
      board: 'mixed',
      date,
      score: 500,
      marks: '44444',
    })
    const mine = await post('/history', { token: tok('a') })
    expect(mine.status).toBe(200)
    expect(mine.body).toEqual({
      ok: true,
      scores: [{ board: 'mixed', date, marks: '43210' }],
    })
    // A token the server has never seen has no history (and creates nothing).
    expect((await post('/history', { token: tok('c') })).body.scores).toEqual(
      [],
    )
    expect(db.prepare('SELECT COUNT(*) AS n FROM players').first().n).toBe(2)
    expect((await post('/history', { token: 'nope' })).status).toBe(400)
  })
  it('/player: the stats behind a board row, 404 for anyone not on it', async () => {
    const date = today()
    const body = { token: tok('a'), board: 'nfl', date }
    await post('/score', { ...body, score: 250, marks: '43210' })
    const board = await post('/board', body)
    const { id } = board.body.entries[0]
    expect(Number.isSafeInteger(id)).toBe(true)
    const got = await post('/player', { board: 'nfl', date, id })
    expect(got.status).toBe(200)
    expect(got.body).toMatchObject({
      ok: true,
      name: 'Anonymous',
      scores: [{ board: 'nfl', date, marks: '43210' }],
      streaks: [{ board: 'nfl', current: 1, best: 1, last: date }],
    })
    expect(
      (await post('/player', { board: 'nfl', date, id, token: tok('a') }))
        .status,
    ).toBe(200)
    expect((await post('/player', { board: 'nba', date, id })).status).toBe(404)
    expect(
      (await post('/player', { board: 'nfl', date, id: 'x' })).status,
    ).toBe(400)
  })

  it('fails closed without a rate limiter and rejects foreign origins', async () => {
    expect(
      (
        await post(
          '/me',
          { token: tok('a') },
          { ...env, RATE_LIMITER: undefined },
        )
      ).status,
    ).toBe(503)
    expect(
      (await post('/me', { token: tok('a') }, env, 'https://evil.test')).status,
    ).toBe(403)
  })
  it('429s when rate limited', async () => {
    const e = {
      ...env,
      RATE_LIMITER: { limit: async () => ({ success: false }) },
    }
    expect((await post('/me', { token: tok('a') }, e)).status).toBe(429)
  })
  it('score → board → name round trip', async () => {
    const date = today()
    const s = await post('/score', {
      token: tok('a'),
      board: 'mixed',
      date,
      score: 500,
      marks: '44444',
    })
    expect(s.body).toMatchObject({
      ok: true,
      rank: 1,
      total: 1,
      streak: { current: 1, best: 1 },
    })
    expect(
      (await post('/name', { token: tok('a'), name: 'Spicy Al' })).body.name,
    ).toBe('Spicy Al')
    const b = await post('/board', { board: 'mixed', date, token: tok('a') })
    expect(b.body.entries).toEqual([
      {
        name: 'Spicy Al',
        score: 500,
        marks: '44444',
        streak: 1,
        you: true,
        id: expect.any(Number),
      },
    ])
  })
  it('register, then log in from another device and keep the same player', async () => {
    const date = today()
    await post('/score', {
      token: tok('a'),
      board: 'nfl',
      date,
      score: 100,
      marks: '40000',
    })
    const reg = await post('/register', {
      token: tok('a'),
      username: 'SpicyAl',
      pass: PASS,
    })
    expect(reg.body).toMatchObject({
      ok: true,
      username: 'spicyal',
      name: 'spicyal',
    })
    // Same username again, and re-registering the same device, both refuse.
    expect(
      (
        await post('/register', {
          token: tok('b'),
          username: 'spicyal',
          pass: PASS,
        })
      ).status,
    ).toBe(409)
    expect(
      (
        await post('/register', {
          token: tok('a'),
          username: 'other',
          pass: PASS,
        })
      ).status,
    ).toBe(409)

    expect(
      (await post('/login', { username: 'spicyal', pass: 'cd'.repeat(32) }))
        .status,
    ).toBe(401)
    expect(
      (await post('/login', { username: 'nobody', pass: PASS })).status,
    ).toBe(401)
    const login = await post('/login', { username: 'spicyal', pass: PASS })
    expect(login.status).toBe(200)
    const newToken = login.body.token
    expect(newToken).toMatch(/^[0-9a-f]{48}$/)
    // The new device sees the account's existing score as its own.
    const b = await post('/board', { board: 'nfl', date, token: newToken })
    expect(b.body.entries[0]).toMatchObject({ score: 100, you: true })

    await post('/logout', { token: newToken })
    expect((await post('/me', { token: newToken })).body.username).toBeNull()
    // The original device is still signed in.
    expect((await post('/me', { token: tok('a') })).body.username).toBe(
      'spicyal',
    )
  })
  it("/me carries the player's streaks and recent scores to another device", async () => {
    const date = today()
    const old = new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10)
    await post('/score', {
      token: tok('a'),
      board: 'nfl',
      date,
      score: 250,
      marks: '43210',
    })
    await post('/score', {
      token: tok('a'),
      board: 'mixed-beginner',
      date,
      score: 500,
      marks: '44444',
    })
    // Someone else's result, and one of ours from outside the window.
    await post('/score', {
      token: tok('f'),
      board: 'nba',
      date,
      score: 0,
      marks: '00000',
    })
    await db
      .prepare(
        `INSERT INTO scores (board, date, player_id, score, marks, created_at)
         SELECT 'nba', ?1, id, 100, '40000', 1 FROM players ORDER BY id LIMIT 1`,
      )
      .bind(old)
      .run()
    await post('/register', { token: tok('a'), username: 'synced', pass: PASS })
    const phone = (await post('/login', { username: 'synced', pass: PASS }))
      .body.token
    const me = (await post('/me', { token: phone })).body
    expect(me.username).toBe('synced')
    expect(me.scores).toEqual([
      { board: 'mixed-beginner', date, score: 500, marks: '44444' },
      { board: 'nfl', date, score: 250, marks: '43210' },
    ])
    expect(me.streaks).toEqual([
      { board: 'mixed-beginner', current: 1, best: 1, last: date },
      { board: 'nfl', current: 1, best: 1, last: date },
    ])
    // A token the server has never seen: empty, not an error.
    expect((await post('/me', { token: tok('c') })).body).toMatchObject({
      ok: true,
      username: null,
      scores: [],
      streaks: [],
    })
  })
  it("signing in folds the device's anonymous player into the account: one row on the board, not two", async () => {
    const date = today()
    const yesterday = new Date(Date.now() - 86_400_000)
      .toISOString()
      .slice(0, 10)
    // The account exists (made on a computer) and has a 3-day NFL streak
    // through yesterday; it also already played today's NBA daily.
    await post('/register', { token: tok('a'), username: 'merged', pass: PASS })
    await post('/score', {
      token: tok('a'),
      board: 'nba',
      date,
      score: 500,
      marks: '44444',
    })
    await db
      .prepare(
        `INSERT INTO streaks (board, player_id, current, best, last_played_date, updated_at)
         SELECT 'nfl', id, 3, 3, ?1, 1 FROM players WHERE username = 'merged'`,
      )
      .bind(yesterday)
      .run()
    // On the phone, not signed in: today's NFL and NBA dailies, as "Anonymous".
    for (const [board, score, marks] of [
      ['nfl', 250, '43210'],
      ['nba', 0, '00000'],
    ])
      await post('/score', { token: tok('b'), board, date, score, marks })
    expect(
      (await post('/board', { board: 'nfl', date })).body.entries,
    ).toHaveLength(1)

    // Sign in on the phone, handing over the phone's own token.
    const login = await post('/login', {
      username: 'merged',
      pass: PASS,
      token: tok('b'),
    })
    expect(login.body.ok).toBe(true)
    const phone = login.body.token

    // NFL: the anonymous result is now the account's — still ONE row.
    const nfl = (await post('/board', { board: 'nfl', date, token: phone }))
      .body
    expect(nfl.total).toBe(1)
    expect(nfl.entries).toEqual([
      {
        name: 'merged',
        score: 250,
        marks: '43210',
        streak: 4,
        you: true,
        id: expect.any(Number),
      },
    ])
    // NBA: the account's own earlier result stands; the anonymous one is gone.
    const nba = (await post('/board', { board: 'nba', date, token: phone }))
      .body
    expect(nba.total).toBe(1)
    expect(nba.entries[0]).toMatchObject({ score: 500, you: true })
    // The anonymous player no longer exists, and its token is dead.
    expect(db.prepare('SELECT COUNT(*) AS n FROM players').first().n).toBe(1)
    expect((await post('/me', { token: tok('b') })).body.username).toBeNull()
    expect((await post('/me', { token: tok('b') })).body.scores).toEqual([])
  })
  it('signing in never folds one ACCOUNT into another, and ignores a bad or unknown token', async () => {
    const date = today()
    await post('/register', { token: tok('a'), username: 'first', pass: PASS })
    await post('/register', { token: tok('b'), username: 'second', pass: PASS })
    await post('/score', {
      token: tok('b'),
      board: 'nfl',
      date,
      score: 250,
      marks: '43210',
    })
    for (const token of [tok('b'), tok('c'), 'nope', undefined])
      expect(
        (await post('/login', { username: 'first', pass: PASS, token })).body
          .ok,
      ).toBe(true)
    // second's result is still second's.
    const b = await post('/board', { board: 'nfl', date, token: tok('b') })
    expect(b.body.entries).toEqual([
      {
        name: 'second',
        score: 250,
        marks: '43210',
        streak: 1,
        you: true,
        id: expect.any(Number),
      },
    ])
    // A wrong password merges nothing.
    await post('/score', {
      token: tok('d'),
      board: 'nba',
      date,
      score: 0,
      marks: '00000',
    })
    await post('/login', {
      username: 'first',
      pass: 'cd'.repeat(32),
      token: tok('d'),
    })
    expect((await post('/me', { token: tok('d') })).body.scores).toHaveLength(1)
  })
  it('caps device sessions per account', async () => {
    await post('/register', { token: tok('a'), username: 'capped', pass: PASS })
    for (let i = 0; i < MAX_TOKENS_PER_ACCOUNT + 3; i++)
      await post('/login', { username: 'capped', pass: PASS })
    const n = db.prepare('SELECT COUNT(*) AS n FROM tokens').first().n
    expect(n).toBe(MAX_TOKENS_PER_ACCOUNT)
  })
  it('login is gated by its own limiter', async () => {
    const e = {
      ...env,
      LOGIN_LIMITER: { limit: async () => ({ success: false }) },
    }
    expect(
      (await post('/login', { username: 'spicyal', pass: PASS }, e)).status,
    ).toBe(429)
    expect(
      (
        await post(
          '/login',
          { username: 'spicyal', pass: PASS },
          { ...env, LOGIN_LIMITER: undefined },
        )
      ).status,
    ).toBe(503)
  })
  it('rejects garbage', async () => {
    expect((await post('/nope', {})).status).toBe(404)
    expect((await post('/name', { token: tok('a'), name: 'x' })).status).toBe(
      400,
    )
    expect(
      (
        await post('/score', {
          token: tok('a'),
          board: 'nfl',
          date: today(),
          score: 500,
          marks: '00000',
        })
      ).status,
    ).toBe(400)
  })
})

describe('guesses on the leaderboard', () => {
  const NOW = new Date('2026-12-11T15:00:00Z')
  const day = '2026-12-11'
  const him = { s: ['auburn'] }
  const wrong = (q, id) => guess(q, him, id)
  const right = (q) => guess(q, him, 'auburn')
  /** A day as the client holds it, each question played a different way. */
  const GAME = {
    mode: 'nfl',
    dateKey: day,
    lineup: ['nfl-NewtCa00', 'nba-jamesle01', 'nfl-A.J.00', 'nfl-d', 'nba-e'],
    questions: [
      right(newQuestion()),
      right(wrong(newQuestion(), 'alabama')),
      right(wrong(takeHint(newQuestion()), 'ohio-state')),
      giveUp(takeHint(newQuestion())),
      wrong(wrong(wrong(wrong(newQuestion(), 'a'), 'b'), 'c'), 'd'),
    ],
  }
  const MARKS = marksOf(GAME.questions)
  const SENT = guessesOf(GAME)
  const SCORE = scoreForMarks(MARKS)
  const sub = async (t, guesses, over = {}) => {
    const p = await ensurePlayer(db, tok(t), NOW.getTime())
    await submitAndRank(
      db,
      { board: 'nfl', date: day, score: SCORE, marks: MARKS, guesses, ...over },
      p.id,
      NOW.getTime(),
    )
    return p
  }
  const stored = (v) => (v === null ? null : JSON.parse(v))
  /** The longest ids the worker takes, on every step of every question. */
  const LONGEST = SENT.map(() => ({
    k: 'nfl-' + 'k'.repeat(40),
    s: Array(4).fill('s'.repeat(40)),
  }))

  describe('validateGuesses', () => {
    it('takes exactly what the client sends, and the client reads it back', () => {
      expect(MARKS).toBe('43200')
      const json = validateGuesses(SENT, MARKS)
      expect(stored(json)).toEqual(SENT)
      expect(readGuesses(stored(json), MARKS)).toHaveLength(5)
    })
    it('takes the longest ids on every step, within what a row may hold', () => {
      const json = validateGuesses(LONGEST, '00000')
      expect(json).not.toBeNull()
      expect(json.length).toBeLessThanOrEqual(MAX_GUESSES_JSON)
    })
    it('takes every player and school in the dataset', () => {
      const load = (f) =>
        JSON.parse(readFileSync(new URL(`../public/${f}`, import.meta.url)))
      const players = load('players.json').map((p) => p.id)
      const schools = load('schools.json').map((x) => x.id)
      const n = Math.max(players.length, schools.length)
      for (let i = 0; i < n; i += 5) {
        const sent = [0, 1, 2, 3, 4].map((j) => ({
          k: players[(i + j) % players.length],
          s: [schools[(i + j) % schools.length]],
        }))
        expect(validateGuesses(sent, '33333'), JSON.stringify(sent)).not.toBe(
          null,
        )
      }
    })
    it('refuses anything else', () => {
      const edit = (i, q) => SENT.map((x, j) => (j === i ? { ...x, ...q } : x))
      for (const bad of [
        undefined,
        null,
        'x',
        {},
        [],
        SENT.slice(1),
        [...SENT, SENT[0]],
        [null, ...SENT.slice(1)],
        edit(0, { k: 'no key' }),
        edit(0, { k: 'mlb-troutmi01' }),
        edit(0, { k: 'nfl-' + 'a'.repeat(41) }),
        edit(0, { k: 7 }),
        edit(1, { s: 'alabama' }),
        edit(1, { s: [7] }),
        // A step is a school id, never text someone typed.
        edit(1, { s: ['Alabama'] }),
        edit(1, { s: ['<b>'] }),
        edit(1, { s: ['line\nbreak'] }),
        edit(1, { s: ['s'.repeat(41)] }),
        edit(1, { s: [''] }),
        // A question got right at the second stage has one step before it.
        edit(1, { s: [] }),
        edit(1, { s: ['a', 'b'] }),
        // A missed question has at most one step per stage.
        edit(4, { s: ['a', 'b', 'c', 'd', 'e'] }),
      ])
        expect(validateGuesses(bad, MARKS)).toBeNull()
    })
    it('a score with bad guesses is still a score, without them', () => {
      const body = {
        token: tok('a'),
        board: 'nfl',
        date: day,
        marks: MARKS,
        score: SCORE,
      }
      expect(
        validateScore({ ...body, guesses: [{ k: 'x' }] }, NOW),
      ).toMatchObject({ ok: true, value: { guesses: null } })
      expect(validateScore(body, NOW).value.guesses).toBeNull()
      expect(
        stored(validateScore({ ...body, guesses: SENT }, NOW).value.guesses),
      ).toEqual(SENT)
    })
  })

  it('dayIsOver: from the second UTC day after it', () => {
    expect(dayIsOver(day, new Date('2026-12-12T23:59:59Z'))).toBe(false)
    expect(dayIsOver(day, new Date('2026-12-13T00:00:00Z'))).toBe(true)
  })
  it('someone who finished the daily sees the guesses of everyone on its board', async () => {
    await sub('a', validateGuesses(SENT, MARKS))
    const b = await sub('b', null)
    const board = await readBoard(db, 'nfl', day, b.id, NOW)
    expect(board.locked).toBeUndefined()
    expect(board.entries.map((e) => e.guesses)).toEqual([SENT, undefined])
  })
  it('nobody else does while the day is still being played somewhere', async () => {
    await sub('a', validateGuesses(SENT, MARKS))
    const other = await ensurePlayer(db, tok('c'), NOW.getTime())
    // A result on another board, or another day, opens nothing here.
    await submitAndRank(
      db,
      { board: 'nfl-sicko', date: day, score: SCORE, marks: MARKS },
      other.id,
      NOW.getTime(),
    )
    for (const viewer of [null, other.id]) {
      const board = await readBoard(db, 'nfl', day, viewer, NOW)
      expect(board.locked).toBe(true)
      expect(board.entries).toHaveLength(1)
      expect(board.entries[0]).not.toHaveProperty('guesses')
    }
    // The day after is still that day somewhere on Earth…
    const next = new Date('2026-12-12T23:59:00Z')
    expect((await readBoard(db, 'nfl', day, null, next)).locked).toBe(true)
  })
  it('anyone does once the day is over everywhere', async () => {
    await sub('a', validateGuesses(SENT, MARKS))
    const later = new Date('2026-12-13T00:00:00Z')
    const board = await readBoard(db, 'nfl', day, null, later)
    expect(board.locked).toBeUndefined()
    expect(board.entries[0].guesses).toEqual(SENT)
  })
  it('a result sent again fills in guesses it did not have, and never replaces any', async () => {
    const a = await sub('a', null)
    const read = async () =>
      (await readBoard(db, 'nfl', day, a.id, NOW)).entries[0].guesses
    expect(await read()).toBeUndefined()
    await sub('a', validateGuesses(SENT, MARKS))
    expect(await read()).toEqual(SENT)
    const other = SENT.map((q) => ({ ...q, k: 'nba-zz' }))
    await sub('a', validateGuesses(other, MARKS))
    expect(await read()).toEqual(SENT)
  })
  it('guesses for a different result than the one that stands are not kept', async () => {
    const a = await sub('a', null)
    await sub(
      'a',
      validateGuesses(
        SENT.map((q) => ({ ...q, s: [] })),
        '44444',
      ),
      { marks: '44444', score: 500 },
    )
    const board = await readBoard(db, 'nfl', day, a.id, NOW)
    expect(board.entries[0]).not.toHaveProperty('guesses')
  })
  it('a stored value that is not guesses is served as none', async () => {
    const a = await sub('a', '{"not":"a list"}')
    const b = await sub('b', 'not json')
    const board = await readBoard(db, 'nfl', day, a.id, NOW)
    expect(board.entries.map((e) => e.id).sort()).toEqual([a.id, b.id].sort())
    for (const e of board.entries) expect(e).not.toHaveProperty('guesses')
  })
  it('signing in after playing takes the guesses along with the result', async () => {
    await sub('a', validateGuesses(SENT, MARKS))
    const acct = await ensurePlayer(db, tok('b'), NOW.getTime())
    await registerAccount(db, acct, 'keeper', PASS)
    expect(await adoptAnonymous(db, tok('a'), acct.id, NOW.getTime())).toBe(
      true,
    )
    const board = await readBoard(db, 'nfl', day, acct.id, NOW)
    expect(board.entries).toHaveLength(1)
    expect(board.entries[0].guesses).toEqual(SENT)
  })
  it('/score takes guesses and /board serves them to a player on that board', async () => {
    const date = today()
    const body = { board: 'nfl', date, score: 0, marks: '00000' }
    // The largest guesses a client can send still fit in a request.
    const a = await post('/score', {
      ...body,
      token: tok('a'),
      guesses: LONGEST,
    })
    expect(a.body).toMatchObject({ ok: true, rank: 1 })
    const seen = await post('/board', { board: 'nfl', date, token: tok('a') })
    expect(seen.body.entries[0].guesses).toEqual(LONGEST)
    const anon = await post('/board', { board: 'nfl', date })
    expect(anon.body.locked).toBe(true)
    expect(anon.body.entries[0]).not.toHaveProperty('guesses')
  })
})
