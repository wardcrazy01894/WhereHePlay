/**
 * The stats page's numbers — pure. Built from the dailies finished on THIS
 * device (`daily:<board>:<date>` saves), the player's own results as the
 * worker keeps them (`/history` — the days played on other devices) and the
 * stored streaks (`stats:<board>`).
 *
 * Another player's (a leaderboard row's 📊) are the same numbers, counted
 * from what the worker keeps of them instead: `serverStats`.
 *
 * Besides scores and streaks there are the SPLITS: how the questions went by
 * who the player was — a power-conference school or not, NFL or NBA, his era,
 * his conference. A save carries its lineup; a worker row does not, so its
 * lineup is drawn again (`dailyLineup` — a pure function of the dataset, the
 * game and the day).
 *
 * A player's tier is never part of this: it is internal (docs/PLAN.md §Modes
 * and storage).
 */
import type { BoardId, League, Mode, Player, Variant } from '../types'
import {
  MODES,
  boardId,
  gameLabel,
  parseBoardId,
  secondVariant,
} from '../types'
import {
  EPOCH_DATE_KEY,
  QUESTIONS_PER_DAY,
  addDays,
  dailyLineup,
  isValidDateKey,
} from './daily'
import { MAX_QUESTION_POINTS, STAGE_POINTS } from './game'
import { type DailyGame, type Stats, liveStreak } from './storage'

/** How many days the strip shows, ending today. */
export const STRIP_DAYS = 30
/** How many of the latest dailies are listed one by one. */
export const RECENT_LIMIT = 10
/** The most a daily can score. */
export const MAX_DAY_POINTS = QUESTIONS_PER_DAY * MAX_QUESTION_POINTS

/** A question's mark, best first: '4' photo only … '1' multiple choice, '0' missed. */
export const MARKS = ['4', '3', '2', '1', '0'] as const
export type Mark = (typeof MARKS)[number]
export const MARK_LABEL: Record<Mark, string> = {
  '4': 'Photo only',
  '3': 'With his name',
  '2': 'With his conference',
  '1': 'Multiple choice',
  '0': 'Missed',
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]
/** "Dec 18" for `2026-12-18` — from the key itself, so no time zone moves it. */
export function dayLabel(dateKey: string): string {
  const [, month, day] = dateKey.split('-').map(Number)
  return `${MONTHS[month - 1]} ${day}`
}

// ---- Who a question was -------------------------------------------------------

/**
 * The conferences counted as "power": today's Power 4, plus the two that
 * were power conferences in their day — the Pac-12 (the Pac-10 before it)
 * and the Big East. `Player.c` is the conference of his final college season,
 * so a 2005 USC player reads "Pac-10" and belongs here.
 */
export const POWER_CONFERENCES: ReadonlySet<string> = new Set([
  'SEC',
  'Big Ten',
  'Big 12',
  'ACC',
  'Pac-12',
  'Pac-10',
  'Big East',
])
/** Independents that play a power schedule. */
const POWER_INDEPENDENTS: ReadonlySet<string> = new Set(['notre-dame'])

export function isPower(p: Player): boolean {
  return (
    POWER_CONFERENCES.has(p.c) ||
    (p.c === 'Independent' && POWER_INDEPENDENTS.has(p.s[0]))
  )
}

/** Eras of the final college season, newest first. */
const ERAS: readonly { key: string; label: string; from: number }[] = [
  { key: '2020', label: '2020s', from: 2020 },
  { key: '2010', label: '2010s', from: 2010 },
  { key: '2000', label: '2000s', from: 2000 },
  { key: 'old', label: 'Before 2000', from: -Infinity },
]
const LEAGUES: readonly { key: League; label: string }[] = [
  { key: 'nfl', label: 'NFL' },
  { key: 'nba', label: 'NBA' },
]

/** One group of players, and how the questions about them went. */
export interface Split {
  key: string
  label: string
  /** Questions asked about a player of this group. */
  players: number
  points: number
  /** How many of them were named (at any stage). */
  named: number
  /**
   * Hints it took to name them, summed over the ones named: 0 on the photo
   * alone, 1 with his name, 2 with his conference, 3 at multiple choice. A
   * miss adds none — `hints / named` is how quickly he was named, when he was.
   */
  hints: number
  /** Points a player, rounded (0–100); 0 with none. */
  average: number
}

export interface Splits {
  /** Questions whose player is known — what every split adds up to. */
  players: number
  /** Power conferences, then everyone else — both always listed. */
  power: Split[]
  /** NFL, then NBA — both always listed. */
  leagues: Split[]
  /** Newest first; only the eras seen. */
  eras: Split[]
  /** Most seen first; only the conferences seen. */
  conferences: Split[]
}

// ---- Shapes -------------------------------------------------------------------

export interface StripDay {
  dateKey: string
  /** The day's score; null for a day that daily was not finished. */
  points: number | null
}

/** One daily's numbers: a game's own daily, its Sicko Mode or beginner daily. */
export interface BoardStats {
  board: BoardId
  /** "NFL", "NFL Sicko Mode". */
  label: string
  /** Dailies finished. */
  played: number
  totalPoints: number
  /** Points a day, rounded; 0 with nothing played. */
  average: number
  best: number
  /** Days scored the maximum. */
  perfect: number
  /** The streak to show today (0 once a day has been missed). */
  streak: number
  bestStreak: number
  /** How often each mark came up, over every question answered. */
  marks: Record<Mark, number>
  /** The last STRIP_DAYS days, oldest first, ending today. */
  strip: StripDay[]
}

/** A game: its daily, and its other dailies that were played. */
export interface GameStats extends BoardStats {
  mode: Mode
  /** Sicko Mode first, then the beginner daily. */
  others: BoardStats[]
}

/** One finished daily, for the list of recent games. */
export interface RecentGame {
  board: BoardId
  label: string
  dateKey: string
  /** Five characters '4'…'0' (`squares` in src/lib/share.ts draws them). */
  marks: string
  points: number
}

export interface PlayerStats {
  summary: {
    /** Days with at least one daily finished. */
    days: number
    /** Dailies finished, over every game. */
    dailies: number
    totalPoints: number
    /** Dailies scored the maximum. */
    perfect: number
  }
  /** Every game, in MODES order — played or not. */
  games: GameStats[]
  splits: Splits
  /** The latest RECENT_LIMIT dailies, newest first. */
  recent: RecentGame[]
}

// ---- Reading a result ---------------------------------------------------------

/**
 * A finished question's mark, read defensively: the points are worked out
 * from it (as the worker does), never taken from the save.
 */
function markOf(q: unknown): Mark | null {
  if (!q || typeof q !== 'object') return null
  const { done, correct, stage } = q as Record<string, unknown>
  if (done !== true) return null
  if (correct !== true) return '0'
  return stage === 0 || stage === 1 || stage === 2 || stage === 3
    ? (String(4 - stage) as Mark)
    : '0'
}
const pointsOf = (m: Mark): number =>
  m === '0' ? 0 : STAGE_POINTS[4 - Number(m)]

type Lineup = readonly (Player | undefined)[]
/** No player known for any question: the day counts, its splits do not. */
const UNKNOWN: Lineup = []

interface Day {
  board: BoardId
  dateKey: string
  marks: Mark[]
  points: number
  /** Who each question was, where known (same order as `marks`). */
  lineup: Lineup
}

const VARIANTS: readonly unknown[] = ['standard', 'beginner', 'sicko']

/** The result of a save, or null unless it is a whole, finished daily. */
function dayOf(g: unknown, byId: ReadonlyMap<string, Player>): Day | null {
  if (!g || typeof g !== 'object') return null
  const { mode, dateKey, questions, lineup } = g as Record<string, unknown>
  const variant = (g as Record<string, unknown>).variant ?? 'standard'
  if (!(MODES as readonly unknown[]).includes(mode)) return null
  if (!VARIANTS.includes(variant)) return null
  if (typeof dateKey !== 'string' || !isValidDateKey(dateKey)) return null
  if (!Array.isArray(questions) || questions.length !== QUESTIONS_PER_DAY)
    return null
  const marks: Mark[] = []
  for (const q of questions) {
    const m = markOf(q)
    if (m === null) return null
    marks.push(m)
  }
  return {
    board: boardId(mode as Mode, variant as Variant),
    dateKey,
    marks,
    points: marks.reduce((sum, m) => sum + pointsOf(m), 0),
    // The lineup the game was played on. Anything but five ids is not one.
    lineup:
      Array.isArray(lineup) && lineup.length === QUESTIONS_PER_DAY
        ? lineup.map((id) =>
            typeof id === 'string' ? byId.get(id) : undefined,
          )
        : UNKNOWN,
  }
}

/**
 * The lineup a worker row was played on, drawn again — or UNKNOWN when it
 * cannot or must not be:
 *  - another player's day that may not be over everywhere: the viewer's
 *    today, and their yesterday too (a viewer in Sydney is a day ahead of
 *    one in Los Angeles, who may still be asked for those players). The
 *    viewer's `own` rows are days they finished, so only a date past
 *    tomorrow is refused — which, either way, bounds the walk `dailyLineup`
 *    makes from puzzle #1 (a far-future date would run away with it);
 *  - a day before puzzle #1, or a second daily on the wrong side of the swap
 *    (posted by a stale tab): the lineup would not be the one played.
 */
function drawn(
  players: Player[] | null,
  mode: Mode,
  variant: Variant,
  dateKey: string,
  today: string,
  own: boolean,
): Lineup {
  const tooLate = own
    ? dateKey > addDays(today, 1)
    : dateKey >= addDays(today, -1)
  if (!players || dateKey < EPOCH_DATE_KEY || tooLate) return UNKNOWN
  if (variant !== 'standard' && variant !== secondVariant(dateKey))
    return UNKNOWN
  try {
    return dailyLineup(players, mode, dateKey, variant)
  } catch {
    // A dataset too small to draw from (never the real one).
    return UNKNOWN
  }
}

/** One of the worker's result rows, as a day; null for anything else. */
function dayOfRow(
  row: unknown,
  players: Player[] | null,
  today: string,
  own = false,
): Day | null {
  if (!row || typeof row !== 'object') return null
  const { board, date, marks } = row as Record<string, unknown>
  const parsed = typeof board === 'string' ? parseBoardId(board) : null
  if (!parsed) return null
  if (typeof date !== 'string' || !isValidDateKey(date)) return null
  if (typeof marks !== 'string' || marks.length !== QUESTIONS_PER_DAY)
    return null
  const read = [...marks]
  if (!read.every((m): m is Mark => (MARKS as readonly string[]).includes(m)))
    return null
  return {
    board: boardId(parsed.mode, parsed.variant),
    dateKey: date,
    marks: read,
    points: read.reduce((sum, m) => sum + pointsOf(m), 0),
    lineup: drawn(players, parsed.mode, parsed.variant, date, today, own),
  }
}

// ---- Counting -----------------------------------------------------------------

/** The longest run of consecutive days, and the run ending on the last one. */
function runs(dates: readonly string[]): { longest: number; last: number } {
  let longest = 0
  let run = 0
  let prev = ''
  for (const d of [...dates].sort()) {
    run = prev && d === addDays(prev, 1) ? run + 1 : 1
    longest = Math.max(longest, run)
    prev = d
  }
  return { longest, last: run }
}

function boardStats(
  board: BoardId,
  days: readonly Day[],
  stored: Stats,
  today: string,
): BoardStats {
  const marks: Record<Mark, number> = { '4': 0, '3': 0, '2': 0, '1': 0, '0': 0 }
  const byDate = new Map<string, number>()
  let totalPoints = 0
  let best = 0
  let perfect = 0
  for (const d of days) {
    for (const m of d.marks) marks[m]++
    byDate.set(d.dateKey, d.points)
    totalPoints += d.points
    best = Math.max(best, d.points)
    if (d.points === MAX_DAY_POINTS) perfect++
  }
  // The stored streak knows days played on other devices; the results know
  // the days counted here. Neither is ever shown as less than the other.
  const dates = [...byDate.keys()].sort()
  const { longest, last } = runs(dates)
  const lastDate = dates[dates.length - 1] ?? ''
  const here = liveStreak({ ...stored, current: last, lastDate }, today)
  const streak = Math.max(liveStreak(stored, today), here)
  const parsed = parseBoardId(board)!
  return {
    board,
    label: gameLabel(parsed.mode, parsed.variant),
    played: days.length,
    totalPoints,
    average: days.length ? Math.round(totalPoints / days.length) : 0,
    best,
    perfect,
    streak,
    bestStreak: Math.max(stored.best, longest, streak),
    marks,
    strip: Array.from({ length: STRIP_DAYS }, (_, i) => {
      const dateKey = addDays(today, i - (STRIP_DAYS - 1))
      return { dateKey, points: byDate.get(dateKey) ?? null }
    }),
  }
}

/** A running count per group, in the order the groups were first named. */
class Tally {
  private rows = new Map<string, Split>()
  constructor(fixed: readonly { key: string; label: string }[] = []) {
    for (const { key, label } of fixed) this.row(key, label)
  }
  private row(key: string, label: string): Split {
    let row = this.rows.get(key)
    if (!row)
      this.rows.set(
        key,
        (row = {
          key,
          label,
          players: 0,
          points: 0,
          named: 0,
          hints: 0,
          average: 0,
        }),
      )
    return row
  }
  add(key: string, label: string, m: Mark): void {
    const row = this.row(key, label)
    row.players++
    row.points += pointsOf(m)
    if (m !== '0') {
      row.named++
      row.hints += 4 - Number(m)
    }
  }
  list(): Split[] {
    return [...this.rows.values()].map((r) => ({
      ...r,
      average: r.players ? Math.round(r.points / r.players) : 0,
    }))
  }
}

function splitsOf(days: readonly Day[]): Splits {
  const power = new Tally([
    { key: 'power', label: 'Power conferences' },
    { key: 'rest', label: 'Everyone else' },
  ])
  const leagues = new Tally(LEAGUES)
  const eras = new Tally()
  const conferences = new Tally()
  let players = 0
  for (const day of days)
    day.lineup.forEach((p, i) => {
      const m = day.marks[i]
      if (!p || !m) return
      players++
      if (isPower(p)) power.add('power', '', m)
      else power.add('rest', '', m)
      leagues.add(p.l, '', m)
      const era = ERAS.find((e) => p.y >= e.from) ?? ERAS[ERAS.length - 1]
      eras.add(era.key, era.label, m)
      conferences.add(p.c, p.c, m)
    })
  const eraOrder = (s: Split) => ERAS.findIndex((e) => e.key === s.key)
  return {
    players,
    power: power.list(),
    leagues: leagues.list(),
    eras: eras.list().sort((a, b) => eraOrder(a) - eraOrder(b)),
    conferences: conferences
      .list()
      .sort((a, b) => b.players - a.players || (a.label < b.label ? -1 : 1)),
  }
}

/** Sicko Mode before the beginner daily, which ended on 2026-11-13. */
const otherOrder = (board: BoardId) =>
  parseBoardId(board)?.variant === 'sicko' ? 0 : 1

function countDays(
  read: readonly (Day | null)[],
  statsOf: (board: BoardId) => Stats,
  today: string,
): PlayerStats {
  const byBoard = new Map<BoardId, Day[]>()
  const seen = new Set<string>()
  const dates = new Set<string>()
  const days: Day[] = []
  const summary = { days: 0, dailies: 0, totalPoints: 0, perfect: 0 }
  for (const day of read) {
    if (!day) continue
    const key = `${day.board}:${day.dateKey}`
    if (seen.has(key)) continue
    seen.add(key)
    days.push(day)
    dates.add(day.dateKey)
    byBoard.set(day.board, [...(byBoard.get(day.board) ?? []), day])
    summary.dailies++
    summary.totalPoints += day.points
    if (day.points === MAX_DAY_POINTS) summary.perfect++
  }
  summary.days = dates.size

  const one = (board: BoardId) =>
    boardStats(board, byBoard.get(board) ?? [], statsOf(board), today)
  const games = MODES.map((mode): GameStats => {
    const others = [...byBoard.keys()]
      .filter((id) => id !== mode && parseBoardId(id)?.mode === mode)
      .sort((a, b) => otherOrder(a) - otherOrder(b))
      .map(one)
    return { ...one(mode), mode, others }
  })
  const recent = [...days]
    .sort((a, b) =>
      a.dateKey !== b.dateKey
        ? a.dateKey < b.dateKey
          ? 1
          : -1
        : a.board < b.board
          ? -1
          : 1,
    )
    .slice(0, RECENT_LIMIT)
    .map((d): RecentGame => {
      const parsed = parseBoardId(d.board)!
      return {
        board: d.board,
        label: gameLabel(parsed.mode, parsed.variant),
        dateKey: d.dateKey,
        marks: d.marks.join(''),
        points: d.points,
      }
    })
  return { summary, games, splits: splitsOf(days), recent }
}

/**
 * Everything the stats page shows. `saves` is every daily saved on the
 * device (`allDailies`), finished or not — only whole, finished ones count,
 * each board's day once. `statsOf` reads a board's stored streak
 * (`loadStats`); `today` is the player's real local day; `players` is the
 * dataset, for the splits (the very array the app holds, so lineups already
 * drawn are reused).
 *
 * `rows` is the player's own results from the worker (`/history`: board, day
 * and marks) — the days finished on other devices. A day saved here stands
 * as saved (it knows its lineup); the rest are counted like the saves, their
 * lineups drawn again. The worker's word, not ours: anything that is not a
 * list of results is ignored.
 */
export function buildStats(
  saves: readonly DailyGame[],
  statsOf: (board: BoardId) => Stats,
  today: string,
  players: Player[] = [],
  rows: unknown = [],
): PlayerStats {
  const byId = new Map(players.map((p) => [p.id, p]))
  return countDays(
    [
      // First seen wins in countDays: the saves before the worker's rows.
      ...saves.map((g) => dayOf(g, byId)),
      ...(Array.isArray(rows) ? rows : []).map((row) =>
        dayOfRow(row, players, today, true),
      ),
    ],
    statsOf,
    today,
  )
}

const NO_STREAK: Stats = {
  current: 0,
  best: 0,
  lastDate: '',
  played: 0,
  totalPoints: 0,
}
const isCount = (n: unknown): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0

/**
 * Another player's stats, from what the worker keeps of them (`/player`:
 * their streaks and their results, as board, day and marks) — counted the
 * way this device's own saves are. Both lists are the worker's word, not
 * ours: anything that does not read as a streak or a result is skipped.
 * `today` is the VIEWER's local day: it ends the strip, decides whether a
 * streak is still alive, and keeps the days still in play out of the splits.
 * `players` is the dataset (the very array the app holds, so the lineups
 * already drawn are reused); without it there are no splits.
 */
export function serverStats(
  streaks: unknown,
  scores: unknown,
  today: string,
  players: Player[] | null = null,
): PlayerStats {
  const stored = new Map<BoardId, Stats>()
  for (const row of Array.isArray(streaks) ? streaks : []) {
    if (!row || typeof row !== 'object') continue
    const { board, current, best, last } = row as Record<string, unknown>
    const parsed = typeof board === 'string' ? parseBoardId(board) : null
    if (!parsed || !isCount(current) || !isCount(best)) continue
    if (typeof last !== 'string' || !isValidDateKey(last)) continue
    stored.set(boardId(parsed.mode, parsed.variant), {
      ...NO_STREAK,
      current,
      best,
      lastDate: last,
    })
  }
  return countDays(
    (Array.isArray(scores) ? scores : []).map((row) =>
      dayOfRow(row, players, today),
    ),
    (board) => stored.get(board) ?? NO_STREAK,
    today,
  )
}
