// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react'
import type { BoardId, League, Player } from '../types'
import { parseBoardId } from '../types'
import { type DailyGame, saveDaily, saveStats } from '../lib/storage'
import { questionFromMark } from '../lib/sync'
import { Stats } from './Stats'

const TODAY = '2026-12-14'
const pl = (id: string, l: League, c: string, y: number): Player => ({
  id,
  n: id,
  l,
  s: ['a'],
  c,
  y,
  t: 'hard',
  d: ['b', 'c', 'd'],
})
const PLAYERS = [
  pl('nfl-sec', 'nfl', 'SEC', 2021),
  pl('nba-sec', 'nba', 'SEC', 2012),
  pl('nfl-b10', 'nfl', 'Big Ten', 2015),
  pl('nfl-mac', 'nfl', 'MAC', 2003),
  pl('nba-hs', 'nba', 'No college', 1995),
]

/** A finished daily with those marks ('4' photo only … '0' missed). */
function game(board: BoardId, dateKey: string, marks: string): DailyGame {
  const { mode, variant } = parseBoardId(board)!
  return {
    mode,
    ...(variant === 'standard' ? {} : { variant }),
    dateKey,
    lineup: PLAYERS.map((p) => p.id),
    questions: [...marks].map(questionFromMark),
  }
}

beforeEach(() => localStorage.clear())
afterEach(cleanup)

/** A "term: value" pair of a description list, as text. */
const value = (within_: HTMLElement, term: string) =>
  within(within_).getByText(term, { selector: 'dt' }).nextElementSibling
    ?.textContent
const card = (name: string | RegExp) =>
  screen.getByRole('heading', { level: 3, name }).closest('section')!
const cells = (row: HTMLElement) =>
  within(row)
    .getAllByRole('cell')
    .map((c) => c.textContent)

describe('Stats', () => {
  it('with nothing played: says so, and where the numbers come from', () => {
    render(<Stats players={PLAYERS} today={TODAY} />)
    expect(screen.getByRole('heading', { name: 'Your stats' })).toBeTruthy()
    expect(screen.getByText(/Nothing here yet/)).toBeTruthy()
    expect(
      screen.getByText(/history is per device; streaks follow your account/),
    ).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.queryByRole('heading', { level: 3 })).toBeNull()
  })

  it('all games, then a card per game played, with its streak', () => {
    saveDaily(game('nfl', '2026-12-13', '44444'))
    saveDaily(game('nfl', TODAY, '43210'))
    saveDaily(game('mixed', TODAY, '00000'))
    saveStats('nfl', {
      current: 6,
      best: 8,
      lastDate: TODAY,
      played: 0,
      totalPoints: 0,
    })
    render(<Stats players={PLAYERS} today={TODAY} />)

    const all = card('All games')
    expect(value(all, 'Days played')).toBe('2')
    expect(value(all, 'Dailies finished')).toBe('3')
    expect(value(all, 'Total points')).toBe('750')
    expect(value(all, 'Perfect games')).toBe('1')

    const nfl = card('NFL')
    expect(value(nfl, 'Days played')).toBe('2')
    expect(value(nfl, 'Average')).toBe('375')
    expect(value(nfl, 'Best')).toBe('500')
    expect(value(nfl, 'Streak')).toBe('🔥 6')
    expect(value(nfl, 'Best streak')).toBe('8')
    const marks = within(nfl).getByRole('list', { name: 'How you answered' })
    expect(
      within(marks)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      '🟩Photo only6',
      '🟨With his name1',
      '🟧With his conference1',
      '🟥Multiple choice1',
      '⬛Missed1',
    ])
    expect(
      within(nfl).getByRole('img', {
        name: 'Last 30 days: played 2, best 500',
      }),
    ).toBeTruthy()
    expect(card('Grab Bag')).toBeTruthy()
    expect(screen.getByText('Not played yet: NBA.')).toBeTruthy()
  })

  it('who you know: power conferences vs everyone else, leagues, eras, conferences', () => {
    // SEC 100, SEC 75, Big Ten 50, MAC 25, No college 0.
    saveDaily(game('mixed', TODAY, '43210'))
    render(<Stats players={PLAYERS} today={TODAY} />)
    const who = card('Who you know')
    const table = (name: string) => within(who).getByRole('table', { name })
    const row = (t: HTMLElement, name: string) =>
      within(t).getByRole('row', { name: new RegExp(`^${name}`) })

    const power = table('Power conferences vs everyone else')
    // Average points, average hints before naming him, share named, players
    // (the bar is decoration, hidden from readers).
    expect(
      within(power)
        .getAllByRole('columnheader')
        .map((h) => h.textContent),
    ).toEqual(['Group', 'Avg pts', 'Avg hints', 'Named', 'Players'])
    expect(cells(row(power, 'Power conferences'))).toEqual([
      '75',
      '1.0',
      '100%',
      '3',
    ])
    expect(cells(row(power, 'Everyone else'))).toEqual([
      '13',
      '3.0',
      '50%',
      '2',
    ])
    expect(within(who).getByText(/0 is on the photo alone/)).toBeTruthy()
    expect(within(who).getByText(/plus the Pac-12/)).toBeTruthy()

    const leagues = table('NFL vs NBA')
    expect(cells(row(leagues, 'NFL'))).toEqual(['58', '1.7', '100%', '3'])
    expect(cells(row(leagues, 'NBA'))).toEqual(['38', '1.0', '50%', '2'])

    expect(
      within(table('By era (final college season)'))
        .getAllByRole('rowheader')
        .map((h) => h.textContent),
    ).toEqual(['2020s', '2010s', '2000s', 'Before 2000'])
    expect(
      within(who)
        .getByText('Every conference seen')
        .closest('table')!
        .querySelectorAll('tbody th')[0].textContent,
    ).toBe('SEC')
    // A player's tier is internal: no split by it, no word of it.
    expect(who.textContent).not.toMatch(/easy|medium|hard|tier/i)
  })

  it('the scores come first: all games, each game, then who you know, then recent games', () => {
    saveDaily(game('mixed', TODAY, '43210'))
    saveDaily(game('nfl', TODAY, '44444'))
    render(<Stats players={PLAYERS} today={TODAY} />)
    expect(
      screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent),
    ).toEqual(['All games', 'Grab Bag', 'NFL', 'Who you know', 'Recent games'])
  })

  it('a league nobody asked about shows dashes, not zeros', () => {
    const nflOnly = PLAYERS.filter((p) => p.l === 'nfl')
    const five = [...nflOnly, ...nflOnly].slice(0, 5)
    saveDaily({
      ...game('nfl', TODAY, '44444'),
      lineup: five.map((p) => p.id),
    })
    render(<Stats players={PLAYERS} today={TODAY} />)
    const nba = within(screen.getByRole('table', { name: 'NFL vs NBA' }))
      .getByRole('rowheader', { name: 'NBA' })
      .closest('tr')!
    expect(cells(nba)).toEqual(['–', '–', '–', '0'])
  })

  it('Sicko Mode sits under its game; its row opens its charts', () => {
    saveDaily(game('nfl-sicko', TODAY, '33333'))
    render(<Stats players={PLAYERS} today={TODAY} />)
    const nfl = card('NFL')
    expect(
      within(nfl).getByText('No NFL daily finished here yet.'),
    ).toBeTruthy()
    const others = within(nfl).getByRole('table', { name: 'Other NFL dailies' })
    const toggle = within(others).getByRole('button', {
      name: 'NFL Sicko Mode',
    })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(cells(toggle.closest('tr')!)).toEqual(['1', '375', '375', '🔥 1'])
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(
      within(others).getByRole('list', { name: 'How you answered' }),
    ).toBeTruthy()
    fireEvent.click(toggle)
    expect(within(others).queryByRole('list')).toBeNull()
  })

  it('recent games, newest first: the day, the game, the squares, the score', () => {
    saveDaily(game('nfl', '2026-12-13', '44444'))
    saveDaily(game('nba-sicko', TODAY, '43210'))
    render(<Stats players={PLAYERS} today={TODAY} />)
    const list = screen.getByRole('list', { name: 'Recent games' })
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['Dec 14NBA Sicko Mode🟩🟨🟧🟥⬛250', 'Dec 13NFL🟩🟩🟩🟩🟩500'])
  })

  it('signed in, leaves out days that belong to another account on this device', () => {
    saveDaily({ ...game('nfl', '2026-12-12', '44444'), owner: 'someone' })
    saveDaily({ ...game('nfl', '2026-12-13', '44444'), owner: 'al' })
    saveDaily(game('nfl', TODAY, '44444')) // nobody's yet
    const first = render(
      <Stats players={PLAYERS} today={TODAY} username="al" />,
    )
    expect(value(card('NFL'), 'Days played')).toBe('2')
    first.unmount()
    // Signed out there is no telling whose they are: all count.
    render(<Stats players={PLAYERS} today={TODAY} />)
    expect(value(card('NFL'), 'Days played')).toBe('3')
  })
})
