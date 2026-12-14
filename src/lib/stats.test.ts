import { describe, it, expect } from 'vitest'
import type { BoardId, League, Player, Tier } from '../types'
import { parseBoardId } from '../types'
import { addDays, dailyLineup } from './daily'
import { newQuestion } from './game'
import type { DailyGame, Stats } from './storage'
import { questionFromMark } from './sync'
import {
  MAX_DAY_POINTS,
  RECENT_LIMIT,
  STRIP_DAYS,
  buildStats,
  dayLabel,
  isPower,
  serverStats,
} from './stats'

const TODAY = '2026-12-14'

const pl = (
  id: string,
  l: League,
  c: string,
  y: number,
  school = 'a',
): Player => ({
  id,
  n: id,
  l,
  s: [school],
  c,
  y,
  t: 'easy',
  d: ['b', 'c', 'd'],
})

/** Five players: two SEC, a Big Ten, a MAC and a preps-to-pros. */
const FIVE = [
  pl('nfl-sec', 'nfl', 'SEC', 2021),
  pl('nba-sec', 'nba', 'SEC', 2012),
  pl('nfl-b10', 'nfl', 'Big Ten', 2015),
  pl('nfl-mac', 'nfl', 'MAC', 2003),
  pl('nba-hs', 'nba', 'No college', 1995, 'high-school'),
]
const IDS = FIVE.map((p) => p.id)

/** A finished daily with those marks ('4' photo only … '0' missed). */
function game(
  board: BoardId,
  dateKey: string,
  marks: string,
  lineup: string[] = IDS,
): DailyGame {
  const { mode, variant } = parseBoardId(board)!
  return {
    mode,
    ...(variant === 'standard' ? {} : { variant }),
    dateKey,
    lineup,
    questions: [...marks].map(questionFromMark),
  }
}
const NONE: Stats = {
  current: 0,
  best: 0,
  lastDate: '',
  played: 0,
  totalPoints: 0,
}
const none = () => NONE
const gameOf = (s: ReturnType<typeof buildStats>, mode: string) =>
  s.games.find((g) => g.mode === mode)!

describe('buildStats', () => {
  it('nothing played: every game listed, all zero', () => {
    const s = buildStats([], none, TODAY, FIVE)
    expect(s.summary).toEqual({
      days: 0,
      dailies: 0,
      totalPoints: 0,
      perfect: 0,
    })
    expect(s.games.map((g) => g.mode)).toEqual(['mixed', 'nfl', 'nba'])
    expect(s.games.every((g) => g.played === 0 && !g.others.length)).toBe(true)
    expect(s.splits.players).toBe(0)
    expect(s.recent).toEqual([])
  })

  it('counts whole, finished dailies — each board’s day once', () => {
    const half = game('nfl', '2026-12-12', '44444')
    half.questions[4] = newQuestion()
    const s = buildStats(
      [
        game('nfl', '2026-12-13', '44444'),
        game('nfl', '2026-12-13', '00000'), // the same day again
        game('nfl', '2026-12-14', '43210'),
        game('nba', '2026-12-14', '00000'),
        half,
        { ...game('nfl', '2026-12-10', '4444'), questions: [] },
        null as unknown as DailyGame,
      ],
      none,
      TODAY,
      FIVE,
    )
    expect(s.summary).toEqual({
      days: 2,
      dailies: 3,
      totalPoints: 500 + 250,
      perfect: 1,
    })
    const nfl = gameOf(s, 'nfl')
    expect(nfl.label).toBe('NFL')
    expect(nfl.played).toBe(2)
    expect(nfl.totalPoints).toBe(750)
    expect(nfl.average).toBe(375)
    expect(nfl.best).toBe(MAX_DAY_POINTS)
    expect(nfl.perfect).toBe(1)
    expect(nfl.marks).toEqual({ '4': 6, '3': 1, '2': 1, '1': 1, '0': 1 })
    expect(gameOf(s, 'nba').average).toBe(0)
    expect(gameOf(s, 'mixed').played).toBe(0)
  })

  it('Sicko Mode and the beginner daily sit under their game, Sicko first', () => {
    const s = buildStats(
      [
        game('nfl-beginner', '2026-11-12', '44444'),
        game('nfl-beginner', '2026-11-13', '44444'),
        game('nfl-sicko', '2026-12-14', '33333'),
      ],
      none,
      TODAY,
      FIVE,
    )
    const nfl = gameOf(s, 'nfl')
    expect(nfl.played).toBe(0)
    expect(nfl.others.map((o) => [o.board, o.label, o.played])).toEqual([
      ['nfl-sicko', 'NFL Sicko Mode', 1],
      ['nfl-beginner', 'NFL Beginner', 2],
    ])
    expect(nfl.others[0].average).toBe(375)
  })

  it('a streak is never shown as less than the stored one or the saves', () => {
    const saves = [
      game('nfl', '2026-12-12', '44444'),
      game('nfl', '2026-12-13', '44444'),
      game('nfl', '2026-12-14', '44444'),
    ]
    // The saves alone: three days running, ending today.
    let nfl = gameOf(buildStats(saves, none, TODAY, FIVE), 'nfl')
    expect([nfl.streak, nfl.bestStreak]).toEqual([3, 3])
    // The account knows more days (played elsewhere).
    const stored = { ...NONE, current: 9, best: 12, lastDate: TODAY }
    nfl = gameOf(
      buildStats(saves, (b) => (b === 'nfl' ? stored : NONE), TODAY, FIVE),
      'nfl',
    )
    expect([nfl.streak, nfl.bestStreak]).toEqual([9, 12])
    // A run that ended before yesterday is over; its best stays.
    nfl = gameOf(buildStats(saves.slice(0, 1), none, TODAY, FIVE), 'nfl')
    expect([nfl.streak, nfl.bestStreak]).toEqual([0, 1])
  })

  it('the strip is the last 30 days, oldest first, ending today', () => {
    const { strip } = gameOf(
      buildStats(
        [game('nfl', TODAY, '43210'), game('nfl', '2026-11-01', '44444')],
        none,
        TODAY,
        FIVE,
      ),
      'nfl',
    )
    expect(strip).toHaveLength(STRIP_DAYS)
    expect(strip[0]).toEqual({ dateKey: '2026-11-15', points: null })
    expect(strip[STRIP_DAYS - 1]).toEqual({ dateKey: TODAY, points: 250 })
  })

  it('recent games: newest first, capped', () => {
    const saves = Array.from({ length: RECENT_LIMIT + 3 }, (_, i) =>
      game('nfl', addDays(TODAY, -i), '44440'),
    )
    saves.push(game('mixed-sicko', TODAY, '00001'))
    const { recent } = buildStats(saves, none, TODAY, FIVE)
    expect(recent).toHaveLength(RECENT_LIMIT)
    expect(recent[0]).toEqual({
      board: 'mixed-sicko',
      label: 'Grab Bag Sicko Mode',
      dateKey: TODAY,
      marks: '00001',
      points: 25,
    })
    expect(recent[1]).toMatchObject({ board: 'nfl', dateKey: TODAY })
    expect(recent[2].dateKey).toBe(addDays(TODAY, -1))
  })
})

describe('splits (who the questions were)', () => {
  // SEC 100, SEC 75, Big Ten 50, MAC 25, No college 0.
  const s = buildStats([game('mixed', TODAY, '43210')], none, TODAY, FIVE)

  it('power conferences against everyone else', () => {
    expect(s.splits.players).toBe(5)
    expect(s.splits.power).toEqual([
      {
        key: 'power',
        label: 'Power conferences',
        players: 3,
        points: 225,
        named: 3,
        // Photo only, his name, his conference: 0 + 1 + 2 hints.
        hints: 3,
        average: 75,
      },
      {
        key: 'rest',
        label: 'Everyone else',
        players: 2,
        points: 25,
        named: 1,
        // Multiple choice is the third hint; a miss counts no hints.
        hints: 3,
        average: 13,
      },
    ])
  })

  it('by league, both always listed', () => {
    expect(
      s.splits.leagues.map((x) => [x.label, x.players, x.average]),
    ).toEqual([
      ['NFL', 3, 58], // 100 + 50 + 25
      ['NBA', 2, 38], // 75 + 0
    ])
    const nflOnly = buildStats(
      [game('nfl', TODAY, '44444', ['nfl-sec', 'nfl-b10', 'nfl-mac'])],
      none,
      TODAY,
      FIVE,
    )
    // A lineup that is not five players is not trusted for the splits.
    expect(nflOnly.splits.players).toBe(0)
    expect(nflOnly.splits.leagues.map((x) => x.players)).toEqual([0, 0])
  })

  it('by era of the final college season, newest first, only those seen', () => {
    expect(s.splits.eras.map((x) => [x.label, x.players])).toEqual([
      ['2020s', 1],
      ['2010s', 2],
      ['2000s', 1],
      ['Before 2000', 1],
    ])
    const one = buildStats(
      [game('nfl', TODAY, '44444', ['nfl-sec', 'x', 'x', 'x', 'x'])],
      none,
      TODAY,
      FIVE,
    )
    expect(one.splits.eras.map((x) => x.label)).toEqual(['2020s'])
  })

  it('by conference: most seen first, then by name', () => {
    expect(
      s.splits.conferences.map((x) => [x.label, x.players, x.average]),
    ).toEqual([
      ['SEC', 2, 88],
      ['Big Ten', 1, 50],
      ['MAC', 1, 25],
      ['No college', 1, 0],
    ])
  })

  it('a player no longer in the dataset is left out of the splits, not the totals', () => {
    const gone = buildStats(
      [game('nfl', TODAY, '44444', ['nfl-sec', 'gone', 'nfl-mac', 'x', 'y'])],
      none,
      TODAY,
      FIVE,
    )
    expect(gone.summary.totalPoints).toBe(500)
    expect(gone.splits.players).toBe(2)
    expect(gone.splits.power.map((x) => x.players)).toEqual([1, 1])
  })

  it('isPower: the Power 4, the Pac-12/Pac-10, the Big East and Notre Dame', () => {
    for (const c of ['SEC', 'Big Ten', 'Big 12', 'ACC', 'Pac-12', 'Pac-10'])
      expect(isPower(pl('x', 'nfl', c, 2010))).toBe(true)
    expect(isPower(pl('x', 'nba', 'Big East', 2010))).toBe(true)
    expect(isPower(pl('x', 'nfl', 'Independent', 2010, 'notre-dame'))).toBe(
      true,
    )
    expect(isPower(pl('x', 'nfl', 'Independent', 2010, 'byu'))).toBe(false)
    for (const c of ['AAC', 'Mountain West', 'MAC', 'No college', 'Ivy'])
      expect(isPower(pl('x', 'nfl', c, 2010))).toBe(false)
  })
})

// A dataset deep enough to draw from: eight per league and tier.
const players: Player[] = []
for (const l of ['nfl', 'nba'] as League[])
  for (const t of ['easy', 'medium', 'hard'] as Tier[])
    for (let i = 0; i < 8; i++)
      players.push({
        ...pl(`${l}-${t}-${i}`, l, i % 2 ? 'SEC' : 'MAC', 2010),
        t,
        e: 0,
      })

describe('buildStats with the account’s own results from the worker', () => {
  it('days played on another device count too; a day saved here is counted once, as saved', () => {
    const lineup = dailyLineup(players, 'nfl', TODAY).map((p) => p.id)
    const s = buildStats(
      [game('nfl', TODAY, '44444', lineup)],
      none,
      TODAY,
      players,
      [
        { board: 'nfl', date: TODAY, marks: '00000' }, // the same day
        { board: 'mixed', date: TODAY, marks: '43210' },
        { board: 'mixed', date: '2026-12-13', marks: '44444' },
        { board: 'golf', date: '2026-12-13', marks: '44444' },
        'junk',
      ],
    )
    expect(s.summary).toEqual({
      days: 2,
      dailies: 3,
      totalPoints: 500 + 250 + 500,
      perfect: 2,
    })
    expect(gameOf(s, 'nfl').totalPoints).toBe(500)
    const mixed = gameOf(s, 'mixed')
    expect([mixed.played, mixed.average, mixed.streak]).toEqual([2, 375, 2])
    // They are the player's own finished days: today's players count in the
    // splits (unlike another player's — see serverStats).
    expect(s.splits.players).toBe(15)
  })

  it('not a list (an older worker, a failed call): the saves alone', () => {
    const s = buildStats([game('nfl', TODAY, '44444')], none, TODAY, FIVE, {
      error: 'not found',
    })
    expect(s.summary.dailies).toBe(1)
  })

  it('a row dated past tomorrow is counted but never drawn (the walk is bounded)', () => {
    const s = buildStats([], none, TODAY, players, [
      { board: 'nfl', date: addDays(TODAY, 1), marks: '44444' },
      { board: 'nfl', date: addDays(TODAY, 400), marks: '44444' },
    ])
    expect(s.summary.dailies).toBe(2)
    expect(s.splits.players).toBe(5)
  })
})

describe('serverStats (another player, from the worker’s rows)', () => {
  it('counts the rows like saves, with the stored streaks', () => {
    const s = serverStats(
      [
        { board: 'nfl', current: 4, best: 7, last: TODAY },
        { board: 'nope', current: 1, best: 1, last: TODAY },
        { board: 'nba', current: -1, best: 1, last: TODAY },
        'junk',
      ],
      [
        { board: 'nfl', date: TODAY, marks: '44444' },
        { board: 'nfl', date: '2026-12-13', marks: '43210' },
        { board: 'nfl-sicko', date: '2026-12-13', marks: '00000' },
        { board: 'nfl', date: '2026-12-13', marks: '44444' }, // twice
        { board: 'nfl', date: '2026-02-30', marks: '44444' },
        { board: 'nfl', date: '2026-12-12', marks: '4444' },
        { board: 'nfl', date: '2026-12-12', marks: '4444x' },
        { board: 'golf', date: '2026-12-12', marks: '44444' },
        null,
      ],
      TODAY,
      players,
    )
    expect(s.summary).toEqual({
      days: 2,
      dailies: 3,
      totalPoints: 750,
      perfect: 1,
    })
    const nfl = gameOf(s, 'nfl')
    expect([nfl.played, nfl.streak, nfl.bestStreak]).toEqual([2, 4, 7])
    expect(nfl.others.map((o) => o.board)).toEqual(['nfl-sicko'])
    expect(gameOf(s, 'nba').bestStreak).toBe(0)
  })

  it('not lists: nothing on record', () => {
    const s = serverStats(undefined, { nope: 1 }, TODAY, players)
    expect(s.summary.dailies).toBe(0)
  })

  it('the splits come from the lineup that day had — but never a day that may still be in play somewhere', () => {
    const day = '2026-12-12'
    const s = serverStats(
      [],
      [
        { board: 'nfl', date: day, marks: '43210' },
        // Today's players are someone's answers until the day is over —
        // and the viewer's yesterday is still today further west.
        { board: 'nfl', date: TODAY, marks: '44444' },
        { board: 'nfl', date: addDays(TODAY, -1), marks: '44444' },
        { board: 'nfl', date: addDays(TODAY, 1), marks: '44444' },
      ],
      TODAY,
      players,
    )
    expect(s.summary.dailies).toBe(4)
    expect(s.splits.players).toBe(5)
    const lineup = dailyLineup(players, 'nfl', day)
    const points = [100, 75, 50, 25, 0]
    const power = lineup.reduce(
      (sum, p, i) => sum + (p.c === 'SEC' ? points[i] : 0),
      0,
    )
    expect(s.splits.power[0].points).toBe(power)
    expect(s.splits.power[1].points).toBe(250 - power)
    expect(s.splits.leagues.map((x) => x.players)).toEqual([5, 0])
  })

  it('no lineup is drawn for a second daily on the wrong side of the swap, a day before puzzle #1, or without the dataset', () => {
    const rows = [
      { board: 'nfl-beginner', date: '2026-12-01', marks: '44444' },
      { board: 'nfl-sicko', date: '2026-11-12', marks: '44444' },
      { board: 'nfl', date: '2026-11-01', marks: '44444' },
    ]
    const s = serverStats([], rows, TODAY, players)
    expect(s.summary.dailies).toBe(3)
    expect(s.splits.players).toBe(0)
    const bare = serverStats(
      [],
      [{ board: 'nfl', date: '2026-12-12', marks: '44444' }],
      TODAY,
      null,
    )
    expect(bare.summary.dailies).toBe(1)
    expect(bare.splits.players).toBe(0)
    // A dataset too small to draw from is not an error either.
    expect(
      serverStats(
        [],
        [{ board: 'nfl', date: '2026-12-12', marks: '44444' }],
        TODAY,
        FIVE.slice(0, 2),
      ).splits.players,
    ).toBe(0)
  })
})

describe('dayLabel', () => {
  it('reads the key itself', () => {
    expect(dayLabel('2026-12-04')).toBe('Dec 4')
    expect(dayLabel('2027-01-31')).toBe('Jan 31')
  })
})
