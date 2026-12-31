/**
 * Pure helpers, validation and D1 queries for the WhereHePlay API worker.
 *
 * Kept OUT of the entry module on purpose: the Workers runtime rejects any
 * non-handler named export on the entry, and everything here is unit-tested
 * without a Worker (worker/*.test.mjs run the real migrations on node:sqlite).
 *
 * Trust model (docs/PLAN.md §Leaderboard): scores are computed in the browser,
 * so a determined cheat can post a perfect day. Anti-cheat is a non-goal; the
 * controls here stop accidents, drive-by abuse and account takeover.
 */

// One per daily game: the three modes, and each mode's second daily — the
// beginner daily through 2026-11-13, Sicko Mode from 2026-11-14 (a new game:
// its own boards and streaks). The beginner boards stay for their old rows
// (`boardId` in src/types.ts).
export const BOARDS = new Set([
  'nfl',
  'nba',
  'mixed',
  'nfl-beginner',
  'nba-beginner',
  'mixed-beginner',
  'nfl-sicko',
  'nba-sicko',
  'mixed-sicko',
])
export const QUESTIONS = 5
/** Points per mark character ('4' = photo only … '1' = multiple choice). */
export const MARK_POINTS = { 4: 100, 3: 75, 2: 50, 1: 25, 0: 0 }
export const TOP_LIMIT = 50
/** The id of the player a question asked, as `players.json` writes it. */
const PLAYER_KEY = /^(nfl|nba)-[A-Za-z0-9._'-]{1,40}$/
/** A school id, as `schools.json` writes it. */
const SCHOOL_ID = /^[a-z0-9-]{1,40}$/
/** Longest stored guesses, as JSON: the longest ids on every step of every
 *  question come to about 1,150 characters. A backstop — a board serves up
 *  to TOP_LIMIT of these in one answer. */
export const MAX_GUESSES_JSON = 1500
/**
 * Most results `/player` returns: every board of every day still kept (six
 * dailies a day, RETENTION_DAYS of them) with room to spare.
 */
export const PLAYER_SCORES_LIMIT = 2500
export const RETENTION_DAYS = 400
export const MAX_TOKENS_PER_ACCOUNT = 10
/** Server half of the split KDF — small because Workers Free allows ~10 ms CPU. */
export const SERVER_KDF_ITERATIONS = 1000

// ---- CORS / origin ------------------------------------------------------------

export function allowedOrigins(env) {
  return (env.ALLOWED_ORIGIN || '*')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}
export function originAllowed(env, origin) {
  const list = allowedOrigins(env)
  return list.includes('*') || (origin && list.includes(origin))
}
export function cors(env, origin) {
  const list = allowedOrigins(env)
  const allow = list.includes('*')
    ? '*'
    : origin && list.includes(origin)
      ? origin
      : list[0] || '*'
  return {
    'Access-Control-Allow-Origin': allow,
    Vary: 'Origin',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
  }
}

// ---- Dates --------------------------------------------------------------------

export function utcDateKey(now) {
  return now.toISOString().slice(0, 10)
}
export function isValidDateKey(key) {
  if (typeof key !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return false
  const d = new Date(key + 'T00:00:00Z')
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === key
}
/**
 * Puzzle days accepted for a submission at `now`. The puzzle day is the
 * player's LOCAL day (UTC−12..UTC+14), and someone may finish just after
 * their midnight, so the window is [UTC today − 2, UTC today + 1].
 */
export function validDateKeys(now) {
  const DAY = 86_400_000
  return new Set(
    [-2, -1, 0, 1].map((d) => utcDateKey(new Date(now.getTime() + d * DAY))),
  )
}
export function previousDateKey(dateKey) {
  const d = new Date(dateKey + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() - 1)
  return d.toISOString().slice(0, 10)
}
export function cutoffDateKey(now, days = RETENTION_DAYS) {
  return utcDateKey(new Date(now.getTime() - days * 86_400_000))
}

// ---- Validation ---------------------------------------------------------------

const fail = (status, error) => ({ ok: false, status, error })

export function isValidToken(t) {
  return typeof t === 'string' && /^[0-9a-f]{48}$/.test(t)
}

export function scoreForMarks(marks) {
  return [...marks].reduce((sum, m) => sum + MARK_POINTS[m], 0)
}

/**
 * The guesses behind a result (`Guesses` in src/lib/guesses.ts), as the row
 * stores them: compact JSON, or null for anything that is not exactly one
 * `{ k, s }` per question — `k` the id of the player asked, `s` what happened
 * before the question ended, in order: the school id of a wrong guess, or
 * null for a hint taken. Ids only: nothing anyone typed is kept or shown.
 * The steps must be ones the marks allow: a question got right at stage n
 * has exactly n before it, a missed one at most one per stage. Never an
 * error: bad guesses are dropped and the score stands without them.
 */
export function validateGuesses(raw, marks) {
  if (!Array.isArray(raw) || raw.length !== QUESTIONS) return null
  const stages = Object.keys(MARK_POINTS).length - 1
  const out = []
  for (const [i, q] of raw.entries()) {
    if (!q || typeof q.k !== 'string' || !PLAYER_KEY.test(q.k)) return null
    if (!Array.isArray(q.s)) return null
    const mark = Number(marks[i])
    if (mark > 0 ? q.s.length !== stages - mark : q.s.length > stages)
      return null
    for (const step of q.s) {
      if (step === null) continue
      if (typeof step !== 'string' || !SCHOOL_ID.test(step)) return null
    }
    out.push({ k: q.k, s: [...q.s] })
  }
  const json = JSON.stringify(out)
  return json.length > MAX_GUESSES_JSON ? null : json
}

export function validateScore(body, now = new Date()) {
  if (!isValidToken(body?.token)) return fail(400, 'invalid token')
  const board = String(body?.board ?? '')
  if (!BOARDS.has(board)) return fail(400, 'unknown board')
  const date = String(body?.date ?? '')
  if (!isValidDateKey(date) || !validDateKeys(now).has(date))
    return fail(400, 'date out of range')
  const marks = body?.marks
  if (
    typeof marks !== 'string' ||
    !new RegExp(`^[0-4]{${QUESTIONS}}$`).test(marks)
  )
    return fail(400, 'invalid marks')
  // The score must be exactly what the marks add up to.
  if (body?.score !== scoreForMarks(marks)) return fail(400, 'invalid score')
  return {
    ok: true,
    value: {
      token: body.token,
      board,
      date,
      marks,
      score: body.score,
      guesses: validateGuesses(body?.guesses, marks),
    },
  }
}

export function validateBoardQuery(body) {
  const board = String(body?.board ?? '')
  if (!BOARDS.has(board)) return fail(400, 'unknown board')
  const date = String(body?.date ?? '')
  if (!isValidDateKey(date)) return fail(400, 'invalid date')
  const token = isValidToken(body?.token) ? body.token : null
  return { ok: true, value: { board, date, token } }
}

/** `/player`: the board row whose player's stats are asked for. */
export function validatePlayerQuery(body) {
  const board = body?.board
  if (typeof board !== 'string' || !BOARDS.has(board))
    return fail(400, 'unknown board')
  const date = body?.date
  if (!isValidDateKey(date)) return fail(400, 'invalid date')
  const id = body?.id
  if (!Number.isSafeInteger(id) || id < 1) return fail(400, 'invalid player')
  // The caller's own token, if any: it opens their own row outside the top.
  const token = isValidToken(body?.token) ? body.token : null
  return { ok: true, value: { board, date, id, token } }
}

/**
 * Words a display name or username may not contain (matched on the letters
 * only, so "f.u.c.k" and "FUCK" are caught). Deliberately short, and free of
 * short fragments that sit inside real names (Hancock, Dickinson, "Spicy"):
 * this stops the obvious, it is not a moderation system (an admin can rename by hand —
 * docs/OPERATIONS.md).
 */
const BLOCKED = [
  'fuck',
  'shit',
  'cunt',
  'nigg',
  'faggot',
  'bitch',
  'whore',
  'slut',
  'rapist',
  'nazi',
  'hitler',
  'kike',
  'porn',
  'pussy',
]
/** Digits and symbols commonly swapped in for letters. */
const LEET = {
  0: 'o',
  1: 'i',
  3: 'e',
  4: 'a',
  5: 's',
  7: 't',
  '@': 'a',
  $: 's',
  '!': 'i',
}

export function isClean(text) {
  // Fold compatibility forms (fullwidth letters) and accents, undo leetspeak,
  // then match on the bare letters. Names are Latin-script only (see
  // validateName), so lookalike letters from other scripts never get here.
  const letters = text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[0134578@$!]/g, (c) => LEET[c])
    .replace(/[^a-z]/g, '')
  return !BLOCKED.some((w) => letters.includes(w))
}

/**
 * Display name: 2–20 chars of Latin letters (accents allowed), digits, space
 * and _ . - '. NFKC first, so fullwidth and other compatibility forms become
 * plain characters; Latin-only, so a Cyrillic or Greek lookalike cannot
 * impersonate another player or slip a blocked word past the filter.
 */
export function validateName(raw) {
  if (typeof raw !== 'string') return fail(400, 'invalid name')
  const name = raw.normalize('NFKC').replace(/\s+/g, ' ').trim()
  if (name.length < 2 || name.length > 20)
    return fail(400, 'name must be 2 to 20 characters')
  if (!/^[\p{Script=Latin}0-9 _.'-]+$/u.test(name))
    return fail(400, "name can use letters, numbers, spaces and _ . - '")
  if (!isClean(name)) return fail(400, 'pick a different name')
  return { ok: true, value: name }
}

/** Username: 3–20 of a-z 0-9 _ (stored lowercased). */
export function validateUsername(raw) {
  if (typeof raw !== 'string') return fail(400, 'invalid username')
  const username = raw.trim().toLowerCase()
  if (!/^[a-z0-9_]{3,20}$/.test(username))
    return fail(400, 'username must be 3 to 20 letters, numbers or _')
  if (!isClean(username)) return fail(400, 'pick a different username')
  return { ok: true, value: username }
}

/** The client-derived password key: 64 hex chars (PBKDF2-SHA256 output). */
export function isValidPass(p) {
  return typeof p === 'string' && /^[0-9a-f]{64}$/.test(p)
}

// ---- Crypto -------------------------------------------------------------------

const hex = (buf) =>
  Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join(
    '',
  )

export async function sha256Hex(text) {
  return hex(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)),
  )
}
export function randomHex(bytes) {
  const b = new Uint8Array(bytes)
  crypto.getRandomValues(b)
  return hex(b)
}

/**
 * Passwords use a SPLIT KDF: the browser stretches the password (PBKDF2,
 * 150k iterations, salted with the username) and sends only that derived key;
 * the server stretches it again with a random per-account salt before
 * storing. The plaintext password never leaves the device, the expensive
 * part runs on the client (Workers Free = ~10 ms CPU), and the stored hash is
 * not directly replayable as a login.
 */
export async function hashPass(pass, saltHex) {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(pass),
    'PBKDF2',
    false,
    ['deriveBits'],
  )
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: enc.encode(saltHex),
      iterations: SERVER_KDF_ITERATIONS,
    },
    key,
    256,
  )
  return hex(bits)
}

/** Constant-time comparison of two equal-length hex strings. */
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length)
    return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

// ---- Players + tokens ---------------------------------------------------------

/** The player row for a bearer token, or null. */
export async function playerForToken(db, token) {
  const row = await db
    .prepare(
      `SELECT p.id, p.name, p.username FROM tokens t
       JOIN players p ON p.id = t.player_id WHERE t.token_hash = ?1`,
    )
    .bind(await sha256Hex(token))
    .first()
  return row ?? null
}

/** Like playerForToken, but creates an anonymous player on first sight. */
export async function ensurePlayer(db, token, now) {
  const existing = await playerForToken(db, token)
  if (existing) return existing
  const tokenHash = await sha256Hex(token)
  const created = await db
    .prepare(
      `INSERT INTO players (name, created_at) VALUES ('', ?1) RETURNING id`,
    )
    .bind(now)
    .first()
  // Two first requests can race; the loser's INSERT is ignored and its
  // orphan player row is harmless (no token points at it).
  await db
    .prepare(
      `INSERT OR IGNORE INTO tokens (token_hash, player_id, created_at) VALUES (?1, ?2, ?3)`,
    )
    .bind(tokenHash, created.id, now)
    .run()
  return playerForToken(db, token)
}

export async function renamePlayer(db, playerId, name) {
  await db
    .prepare(`UPDATE players SET name = ?1 WHERE id = ?2`)
    .bind(name, playerId)
    .run()
}

/**
 * Turn the token's player into an account. Returns `{ ok }` or a 409 when the
 * player already has one or the username is taken (the UNIQUE index decides
 * races). An empty display name defaults to the username.
 */
export async function registerAccount(db, player, username, pass) {
  if (player.username) return fail(409, 'this device is already signed in')
  const taken = await db
    .prepare(`SELECT 1 AS x FROM players WHERE username = ?1`)
    .bind(username)
    .first()
  if (taken) return fail(409, 'that username is taken')
  const salt = randomHex(16)
  const hash = await hashPass(pass, salt)
  const name = player.name || username
  let changed
  try {
    const res = await db
      .prepare(
        `UPDATE players SET username = ?1, pass_salt = ?2, pass_hash = ?3, name = ?4
         WHERE id = ?5 AND username IS NULL`,
      )
      .bind(username, salt, hash, name, player.id)
      .run()
    changed = res?.meta?.changes ?? 0
  } catch {
    return fail(409, 'that username is taken')
  }
  // 0 rows: a concurrent request registered this player first.
  if (changed !== 1) return fail(409, 'this device is already signed in')
  return { ok: true, value: { name, username } }
}

/** A salt to burn equal work on when the username does not exist. */
const DUMMY_SALT = '00000000000000000000000000000000'

/**
 * Verify a login and mint a fresh token for this device. The same error and
 * the same amount of hashing whether the username exists or not.
 */
export async function loginAccount(db, username, pass, now, deviceToken) {
  const row = await db
    .prepare(
      `SELECT id, name, username, pass_salt, pass_hash FROM players WHERE username = ?1`,
    )
    .bind(username)
    .first()
  const hash = await hashPass(pass, row?.pass_salt ?? DUMMY_SALT)
  if (!row || !safeEqual(hash, row.pass_hash))
    return fail(401, 'wrong username or password')
  // What this device did before signing in becomes the account's.
  await adoptAnonymous(db, deviceToken, row.id, now)
  const token = randomHex(24)
  await db
    .prepare(
      `INSERT INTO tokens (token_hash, player_id, created_at) VALUES (?1, ?2, ?3)`,
    )
    .bind(await sha256Hex(token), row.id, now)
    .run()
  // Keep only the newest few device sessions per account.
  await db
    .prepare(
      `DELETE FROM tokens WHERE player_id = ?1 AND token_hash NOT IN (
         SELECT token_hash FROM tokens WHERE player_id = ?1
         ORDER BY created_at DESC, token_hash LIMIT ?2)`,
    )
    .bind(row.id, MAX_TOKENS_PER_ACCOUNT)
    .run()
  return { ok: true, value: { token, name: row.name, username: row.username } }
}

/**
 * Two streak rows for the same board, as one. The later last-played day
 * decides the count (same day: the larger); when the two days are
 * consecutive the run is unbroken, so it is at least the earlier count + 1.
 */
export function mergeStreaks(a, b) {
  if (!a) return b
  if (!b) return a
  const [older, newer] =
    a.last_played_date <= b.last_played_date ? [a, b] : [b, a]
  let current
  if (older.last_played_date === newer.last_played_date)
    current = Math.max(older.current, newer.current)
  else if (previousDateKey(newer.last_played_date) === older.last_played_date)
    current = Math.max(newer.current, older.current + 1)
  else current = newer.current
  return {
    current,
    best: Math.max(a.best, b.best, current),
    last_played_date: newer.last_played_date,
  }
}

/**
 * Fold the ANONYMOUS player behind `deviceToken` into account `accountId`:
 * its results move over (where the account already has one for that board
 * and day, the account's stands), its streaks are merged, and the anonymous
 * player and its tokens are deleted — so signing in after playing leaves one
 * row on the leaderboard, not an "Anonymous" twin. Holding the token is the
 * proof of owning that anonymous identity. Does nothing for a bad or unknown
 * token, or one that belongs to an account (accounts are never merged).
 */
export async function adoptAnonymous(db, deviceToken, accountId, now) {
  if (!isValidToken(deviceToken)) return false
  const from = await playerForToken(db, deviceToken)
  if (!from || from.username || from.id === accountId) return false
  await db
    .prepare(
      `INSERT OR IGNORE INTO scores (board, date, player_id, score, marks, created_at, guesses)
       SELECT board, date, ?2, score, marks, created_at, guesses FROM scores WHERE player_id = ?1`,
    )
    .bind(from.id, accountId)
    .run()
  // Found through streaks_player (migration 0004), not by walking the table.
  const streaks = (id) =>
    db
      .prepare(
        `SELECT board, current, best, last_played_date FROM streaks WHERE player_id = ?1`,
      )
      .bind(id)
      .all()
  const theirs = (await streaks(from.id)).results ?? []
  const mine = new Map(
    ((await streaks(accountId)).results ?? []).map((r) => [r.board, r]),
  )
  for (const row of theirs) {
    const next = mergeStreaks(mine.get(row.board), row)
    await db
      .prepare(
        `INSERT INTO streaks (board, player_id, current, best, last_played_date, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(board, player_id) DO UPDATE SET
           current = excluded.current, best = excluded.best,
           last_played_date = excluded.last_played_date, updated_at = excluded.updated_at`,
      )
      .bind(
        row.board,
        accountId,
        next.current,
        next.best,
        next.last_played_date,
        now,
      )
      .run()
  }
  // Still-anonymous only: if the same device registered this player as an
  // account in the meantime, nothing of it is deleted. (A score posted with
  // the old token in this instant would be lost — acceptable for a game.)
  for (const table of ['scores', 'streaks', 'tokens'])
    await db.prepare(dropIfAnonymousSql(table)).bind(from.id).run()
  await db
    .prepare(`DELETE FROM players WHERE id = ?1 AND username IS NULL`)
    .bind(from.id)
    .run()
  return true
}

/**
 * Delete player ?1's rows of `table` (scores, streaks or tokens) if that
 * player is still anonymous. The check reads that ONE player row; written as
 * `player_id IN (SELECT id FROM players WHERE username IS NULL)` it listed
 * every anonymous player there is — nearly the whole table — three times per
 * sign-in.
 */
export const dropIfAnonymousSql = (table) =>
  `DELETE FROM ${table} WHERE player_id = ?1
     AND EXISTS (SELECT 1 FROM players WHERE id = ?1 AND username IS NULL)`

/** Deletes token ?1 if it belongs to an account — one player row read. */
export const LOGOUT_SQL = `
  DELETE FROM tokens WHERE token_hash = ?1 AND EXISTS (
    SELECT 1 FROM players p
    WHERE p.id = tokens.player_id AND p.username IS NOT NULL)`

/** Sign this device out of an ACCOUNT (anonymous tokens are left alone). */
export async function logoutToken(db, token) {
  await db
    .prepare(LOGOUT_SQL)
    .bind(await sha256Hex(token))
    .run()
}

// ---- Scores + streaks ---------------------------------------------------------

/**
 * How many results a board has for a day (?1, ?2). Read from `score_counts`
 * (migration 0004: results per score, kept by triggers) — at most 21 rows,
 * however many played. Counting the `scores` rows read every one of them on
 * every leaderboard view (docs/OPERATIONS.md §D1 read budget).
 */
export const BOARD_TOTAL_SQL = `
  SELECT COALESCE(SUM(n), 0) AS total FROM score_counts
  WHERE board = ?1 AND date = ?2`

/**
 * The standing of player ?3's stored result on board ?1, day ?2: its score
 * (`mine`, by primary key), how many results beat it and how many there are
 * — the last two in ONE pass over that day's `score_counts` (at most 21
 * rows). It used to count `scores` rows: every better one, then all of them.
 */
export const STANDING_SQL = `
  SELECT
    (SELECT score FROM scores
      WHERE board = ?1 AND date = ?2 AND player_id = ?3) AS mine,
    COALESCE(SUM(n), 0) AS total,
    COALESCE(SUM(CASE WHEN score > (SELECT score FROM scores
      WHERE board = ?1 AND date = ?2 AND player_id = ?3)
      THEN n ELSE 0 END), 0) AS better
  FROM score_counts WHERE board = ?1 AND date = ?2`

/**
 * Store the player's result for (board, date) — the FIRST one stands — and
 * return the standing of whatever is stored. Ties share a rank.
 *
 * `guesses` (JSON from validateGuesses, or null) are kept beside the result
 * they belong to: written once, on a row that has none and whose marks are
 * the ones sent. So a result from before guesses were kept gains them when
 * its device sends it again, and nothing ever replaces a row's guesses.
 */
export async function submitAndRank(
  db,
  { board, date, score, marks, guesses = null },
  playerId,
  now,
) {
  const insert = db
    .prepare(
      `INSERT OR IGNORE INTO scores (board, date, player_id, score, marks, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
    )
    .bind(board, date, playerId, score, marks, now)
  const standing = db.prepare(STANDING_SQL).bind(board, date, playerId)
  const keep = db
    .prepare(
      `UPDATE scores SET guesses = ?4 WHERE board = ?1 AND date = ?2
         AND player_id = ?3 AND guesses IS NULL AND marks = ?5`,
    )
    .bind(board, date, playerId, guesses, marks)
  const results = await db.batch(
    guesses === null ? [insert, standing] : [insert, keep, standing],
  )
  const row = results.at(-1).results[0]
  return {
    score: Number(row.mine),
    rank: Number(row.better) + 1,
    total: Number(row.total),
  }
}

/** Same-day replay keeps the count, the next day adds one, a gap restarts. */
export function advanceStreak(prev, dateKey) {
  if (prev && dateKey < prev.last_played_date)
    return {
      current: prev.current,
      best: prev.best,
      last_played_date: prev.last_played_date,
    }
  let current
  if (!prev) current = 1
  else if (prev.last_played_date === dateKey) current = prev.current
  else if (prev.last_played_date === previousDateKey(dateKey))
    current = prev.current + 1
  else current = 1
  return {
    current,
    best: Math.max(prev?.best ?? 0, current),
    last_played_date: dateKey,
  }
}

export async function updateStreak(db, { board, date }, playerId, now) {
  const prev = await db
    .prepare(
      `SELECT current, best, last_played_date FROM streaks WHERE board = ?1 AND player_id = ?2`,
    )
    .bind(board, playerId)
    .first()
  const next = advanceStreak(prev, date)
  await db
    .prepare(
      `INSERT INTO streaks (board, player_id, current, best, last_played_date, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT(board, player_id) DO UPDATE SET
         current = excluded.current, best = excluded.best,
         last_played_date = excluded.last_played_date, updated_at = excluded.updated_at`,
    )
    .bind(board, playerId, next.current, next.best, next.last_played_date, now)
    .run()
  return { current: next.current, best: next.best }
}

const BOARD_COLS = `p.name AS name, s.score AS score, s.marks AS marks, s.player_id AS pid,
    s.guesses AS guesses,
    CASE WHEN st.last_played_date = s.date THEN st.current ELSE 0 END AS streak`
const BOARD_FROM = `FROM scores s JOIN players p ON p.id = s.player_id
    LEFT JOIN streaks st ON st.board = s.board AND st.player_id = s.player_id`
/**
 * The top ?3 rows of board ?1 on day ?2. Walks `scores_rank` in order and
 * stops at the limit (only rows tying on score AND finish time are sorted),
 * with the name and streak of each row looked up by key: about four rows
 * read per row shown, however many played.
 */
export const BOARD_TOP_SQL = `
  SELECT ${BOARD_COLS} ${BOARD_FROM} WHERE s.board = ?1 AND s.date = ?2
  ORDER BY s.score DESC, s.created_at ASC, s.player_id ASC LIMIT ?3`

/**
 * The day's board: top TOP_LIMIT by score (earlier finisher first on ties)
 * with display names and each player's current streak (shown only on the
 * latest day they played — an older day's board shows 0, since streak history
 * is not kept), plus the caller's own row when they are outside the top. Never exposes
 * usernames or tokens. A row's `id` is its player's row number, which is
 * what that player's stats are asked for with (`readPlayer`).
 *
 * A row also carries its player's `guesses` (see validateGuesses) where it
 * has them — but they name the day's players, so only for a caller with a
 * result of their own on this board that day, or once that day is over
 * everywhere (`dayIsOver`). Otherwise no row has any and the board says
 * `locked: true`.
 */
export async function readBoard(
  db,
  board,
  date,
  playerId = null,
  now = new Date(),
) {
  const top = db.prepare(BOARD_TOP_SQL).bind(board, date, TOP_LIMIT)
  const count = db.prepare(BOARD_TOTAL_SQL).bind(board, date)
  const mine = db
    .prepare(
      `SELECT ${BOARD_COLS} ${BOARD_FROM} WHERE s.board = ?1 AND s.date = ?2 AND s.player_id = ?3`,
    )
    .bind(board, date, playerId ?? -1)
  const [topRes, countRes, mineRes] = await db.batch([top, count, mine])
  const own = mineRes.results[0]
  const open = !!own || dayIsOver(date, now)
  const shape = (r) => {
    const guesses = open ? storedGuesses(r) : null
    return {
      name: r.name || 'Anonymous',
      score: Number(r.score),
      marks: r.marks,
      streak: Number(r.streak) || 0,
      id: Number(r.pid),
      ...(guesses ? { guesses } : {}),
      ...(playerId != null && r.pid === playerId ? { you: true } : {}),
    }
  }
  const entries = topRes.results.map(shape)
  if (own && !entries.some((e) => e.you)) entries.push(shape(own))
  return {
    total: Number(countRes.results[0].total) || 0,
    entries,
    ...(open ? {} : { locked: true }),
  }
}

/**
 * Is puzzle day `date` over for every player? It is each player's LOCAL day,
 * and the last place on Earth (UTC−12) leaves it at noon UTC the day after:
 * so, from the UTC day after that one.
 */
export function dayIsOver(date, now) {
  return date < previousDateKey(utcDateKey(now))
}

/** A score row's guesses, re-checked against its marks; null for none. */
function storedGuesses(row) {
  if (typeof row.guesses !== 'string') return null
  try {
    const raw = JSON.parse(row.guesses)
    return validateGuesses(raw, row.marks) === null ? null : raw
  } catch {
    return null
  }
}

/**
 * How many rows readBoard orders ahead of the row with score ?3, finish time
 * ?4 and player ?5 on board ?1, day ?2 — counted only up to ?6, which is all
 * "is it in the top ?6?" needs. Three index ranges (a better score; the same
 * score, finished earlier; the same instant, a lower player id) and a LIMIT,
 * so it reads at most ?6 rows. As one `score > ?3 OR (score = ?3 AND …)` it
 * read every row at that score or better — and scores tie in their hundreds
 * (everyone with a perfect day). `+player_id` keeps the last range on the
 * rank index: the primary key would walk the day's players below ?5.
 */
export const AHEAD_SQL = `
  SELECT COUNT(*) AS n FROM (
    SELECT 1 FROM scores WHERE board = ?1 AND date = ?2 AND score > ?3
    UNION ALL
    SELECT 1 FROM scores WHERE board = ?1 AND date = ?2 AND score = ?3
      AND created_at < ?4
    UNION ALL
    SELECT 1 FROM scores WHERE board = ?1 AND date = ?2 AND score = ?3
      AND created_at = ?4 AND +player_id < ?5
    LIMIT ?6)`

/**
 * This player's streaks (?1), in board order — through `streaks_player`
 * (migration 0004). Before it, every /me, /player and sign-in walked the
 * whole streaks table.
 */
export const PLAYER_STREAKS_SQL = `
  SELECT board, current, best, last_played_date AS last FROM streaks
  WHERE player_id = ?1 ORDER BY board`

/**
 * A player's stats, for anyone looking at a board they are on: the display
 * name, every streak, and the results still kept (board, day and marks),
 * newest first and at most `limit`. The client counts them (`serverStats` in
 * src/lib/stats.ts).
 *
 * Asked for by a row of a board — `id` is that row's — and null unless
 * `/board` shows that row to this caller: it is in that board's top `top`
 * that day (the same order: score, then who finished first), or it is the
 * caller's own (`callerId`). Ids are small and sequential, so without this
 * anyone could walk them and read the history of players no board lists.
 * Never a username or a token.
 *
 * Reads the player's rows through the (player_id, date) index of migration
 * 0002; without it the answer is the same, read by walking the table.
 */
export async function readPlayer(
  db,
  board,
  date,
  id,
  { callerId = null, limit = PLAYER_SCORES_LIMIT, top = TOP_LIMIT } = {},
) {
  const listed = await db
    .prepare(
      `SELECT p.name AS name, s.score AS score, s.created_at AS at
       FROM scores s JOIN players p ON p.id = s.player_id
       WHERE s.board = ?1 AND s.date = ?2 AND s.player_id = ?3`,
    )
    .bind(board, date, id)
    .first()
  if (!listed) return null
  if (id !== callerId) {
    // How many rows readBoard orders ahead of this one.
    const ahead = await db
      .prepare(AHEAD_SQL)
      .bind(board, date, listed.score, listed.at, id, top)
      .first()
    if (Number(ahead.n) >= top) return null
  }
  const streaks = db.prepare(PLAYER_STREAKS_SQL).bind(id)
  const scores = db
    .prepare(
      `SELECT board, date, marks FROM scores WHERE player_id = ?1
       ORDER BY date DESC, board ASC LIMIT ?2`,
    )
    .bind(id, limit)
  const [st, sc] = await db.batch([streaks, scores])
  return {
    name: listed.name || 'Anonymous',
    streaks: st.results.map((r) => ({
      board: r.board,
      current: Number(r.current),
      best: Number(r.best),
      last: r.last,
    })),
    scores: sc.results.map((r) => ({
      board: r.board,
      date: r.date,
      marks: r.marks,
    })),
  }
}

/**
 * A player's own kept results (board, day and marks), newest first and at
 * most `limit` — what the stats page adds to the days saved on the device,
 * so a day played elsewhere counts. Only ever the caller's own rows.
 */
export async function readHistory(db, playerId, limit = PLAYER_SCORES_LIMIT) {
  if (playerId == null) return []
  const res = await db
    .prepare(
      `SELECT board, date, marks FROM scores WHERE player_id = ?1
       ORDER BY date DESC, board ASC LIMIT ?2`,
    )
    .bind(playerId, limit)
    .all()
  return (res.results ?? []).map((r) => ({
    board: r.board,
    date: r.date,
    marks: r.marks,
  }))
}

/**
 * What another device needs to pick up where this player left off: every
 * streak, and the results still inside the submission window (so "today",
 * whatever the device's time zone). Only ever the caller's own rows.
 */
export async function readProgress(db, playerId, now) {
  if (playerId == null) return { streaks: [], scores: [] }
  const since = [...validDateKeys(now)].sort()[0]
  const streaks = db.prepare(PLAYER_STREAKS_SQL).bind(playerId)
  const scores = db
    .prepare(
      `SELECT board, date, score, marks FROM scores
       WHERE player_id = ?1 AND date >= ?2 ORDER BY date, board`,
    )
    .bind(playerId, since)
  const [st, sc] = await db.batch([streaks, scores])
  return {
    streaks: st.results.map((r) => ({
      board: r.board,
      current: Number(r.current),
      best: Number(r.best),
      last: r.last,
    })),
    scores: sc.results.map((r) => ({
      board: r.board,
      date: r.date,
      score: Number(r.score),
      marks: r.marks,
    })),
  }
}

/**
 * Deletes every result older than ?1. Names the boards so each one's old
 * days are reached through an index that starts (board, date): only the rows
 * deleted are read. A bare `date < ?1` has no index to use and read the
 * whole table once a day. (A result can only be stored for a board in BOARDS
 * — validateScore — so none is out of reach.)
 */
export const PRUNE_SCORES_SQL = `DELETE FROM scores WHERE board IN (${[
  ...BOARDS,
]
  .map((b) => `'${b}'`)
  .join(', ')}) AND date < ?1`

export async function pruneOldScores(db, cutoff) {
  const res = await db.prepare(PRUNE_SCORES_SQL).bind(cutoff).run()
  return res?.meta?.changes ?? 0
}

/**
 * Which players the orphan prune removes (?1: created before). Both "has no
 * score" and "has no streak" are keyed lookups (scores_player,
 * streaks_player); it still visits every anonymous player once a day.
 */
export const ORPHAN_PLAYERS_WHERE = `username IS NULL AND created_at < ?1
    AND id NOT IN (SELECT player_id FROM scores)
    AND id NOT IN (SELECT player_id FROM streaks)`

/** How long an anonymous player who never finished a daily is kept. */
export const ORPHAN_DAYS = 30

/**
 * Delete anonymous players (and their tokens) created before `cutoffMs` that
 * have no score and no streak — every first /score or /name from a new token
 * creates a row, so without this the table only grows. Accounts are never
 * touched. A pruned device simply gets a new row on its next write.
 */
export async function pruneOrphanPlayers(db, cutoffMs) {
  const orphans = `SELECT id FROM players WHERE ${ORPHAN_PLAYERS_WHERE}`
  await db
    .prepare(`DELETE FROM tokens WHERE player_id IN (${orphans})`)
    .bind(cutoffMs)
    .run()
  const res = await db
    .prepare(`DELETE FROM players WHERE ${ORPHAN_PLAYERS_WHERE}`)
    .bind(cutoffMs)
    .run()
  return res?.meta?.changes ?? 0
}

/** Run the retention prune at most once per UTC day (meta.last_prune). */
export async function pruneIfDue(db, now) {
  const today = utcDateKey(now)
  const row = await db
    .prepare(`SELECT value FROM meta WHERE key = 'last_prune'`)
    .first()
  if (row?.value === today) return null
  const removed = await pruneOldScores(db, cutoffDateKey(now))
  await pruneOrphanPlayers(db, now.getTime() - ORPHAN_DAYS * 86_400_000)
  await db
    .prepare(
      `INSERT INTO meta (key, value, updated_at) VALUES ('last_prune', ?1, ?2)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(today, now.getTime())
    .run()
  return removed
}
