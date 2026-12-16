// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react'
import type { Player, School } from '../types'

vi.stubEnv('VITE_API_ENDPOINT', 'https://api.test')
const { Leaderboard } = await import('./Leaderboard')

const DAY = '2026-12-14'
const TOKEN = 'a'.repeat(48)
let calls: { path: string; body: Record<string, unknown> }[]
let player: { ok: boolean; body: unknown }

beforeEach(() => {
  calls = []
  player = {
    ok: true,
    body: {
      ok: true,
      name: 'Al',
      streaks: [{ board: 'nfl', current: 3, best: 5, last: DAY }],
      scores: [
        { board: 'nfl', date: DAY, marks: '44444' },
        { board: 'nfl', date: '2026-12-13', marks: '43210' },
      ],
    },
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname
      calls.push({ path, body: JSON.parse(String(init.body)) })
      if (path === '/board')
        return {
          ok: true,
          json: async () => ({
            ok: true,
            total: 2,
            entries: [
              { name: 'Al', score: 500, marks: '44444', streak: 3, id: 7 },
              // A worker that predates row ids.
              { name: 'Old', score: 250, marks: '43210', streak: 0 },
            ],
          }),
        }
      return { ok: player.ok, json: async () => player.body }
    }),
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const show = () =>
  render(
    <Leaderboard
      mode="nfl"
      dateKey={DAY}
      token={TOKEN}
      today={DAY}
      players={null}
    />,
  )

describe('Leaderboard: a row opens its player’s stats', () => {
  it('a 📊 on every row that has an id — and only those', async () => {
    show()
    expect(
      await screen.findByRole('button', { name: 'Al’s stats' }),
    ).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Old’s stats' })).toBeNull()
  })

  it('asks the worker for that row, on that board and day, and shows the numbers', async () => {
    show()
    const open = await screen.findByRole('button', { name: 'Al’s stats' })
    fireEvent.click(open)
    const dialog = screen.getByRole('dialog', { name: 'Al’s stats' })
    expect(within(dialog).getByText('Loading…')).toBeTruthy()
    const nfl = (
      await within(dialog).findByRole('heading', { level: 3, name: 'NFL' })
    ).closest('section')!
    const last = calls[calls.length - 1]
    expect(last).toEqual({
      path: '/player',
      // The viewer's token rides along (in the body, like /board's): a row
      // outside the top is on the board for its own player only.
      body: { board: 'nfl', date: DAY, id: 7, token: TOKEN },
    })
    const value = (term: string) =>
      within(nfl).getByText(term, { selector: 'dt' }).nextElementSibling
        ?.textContent
    expect(value('Days played')).toBe('2')
    expect(value('Average')).toBe('375')
    expect(value('Streak')).toBe('🔥 3')
    expect(value('Best streak')).toBe('5')
    expect(within(dialog).getByText('How they answered')).toBeTruthy()
    expect(within(dialog).queryByText(/Nothing here yet/)).toBeNull()
  })

  it('Escape or Close shuts it, and focus goes back to the row’s 📊', async () => {
    show()
    const open = await screen.findByRole('button', { name: 'Al’s stats' })
    open.focus()
    fireEvent.click(open)
    const dialog = screen.getByRole('dialog')
    expect(document.activeElement).toBe(dialog)
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(open)
    fireEvent.click(open)
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }),
    )
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('says so when the worker cannot answer (an older worker: 404)', async () => {
    player = { ok: false, body: { error: 'not found' } }
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'Al’s stats' }))
    expect(
      await screen.findByText('These stats are unavailable right now.'),
    ).toBeTruthy()
  })
})

describe('Leaderboard: a name opens that player’s guesses', () => {
  const man = (id: string, n: string, school: string): Player => ({
    id,
    n,
    l: 'nfl',
    s: [school],
    c: 'SEC',
    y: 2010,
    t: 'easy',
    d: [],
  })
  const players = [
    man('nfl-a', 'Cam Newton', 'auburn'),
    man('nfl-b', 'Joe Burrow', 'lsu'),
    man('nfl-c', 'Tom Brady', 'michigan'),
    man('nfl-d', 'Josh Allen', 'wyoming'),
  ]
  const schools: School[] = [
    { id: 'alabama', name: 'Alabama' },
    { id: 'ohio-state', name: 'Ohio State' },
  ]
  const GUESSES = [
    { k: 'nfl-a', s: [] },
    { k: 'nfl-b', s: ['alabama'] },
    { k: 'nfl-c', s: [null, 'ohio-state'] },
    { k: 'nfl-d', s: [null] },
    { k: 'nfl-gone', s: ['alabama', 'ohio-state', 'no-such-school', 'lsu'] },
  ]
  const row = (name: string, more: object = {}) => ({
    name,
    score: 225,
    marks: '43200',
    streak: 0,
    ...more,
  })
  const serving = (body: object) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ ok: true, total: 2, ...body }),
      })),
    )
  const board = (data: object = { players, schools }) => (
    <Leaderboard mode="nfl" dateKey={DAY} token={TOKEN} today={DAY} {...data} />
  )

  it('each player asked, with the wrong guesses and hints on the way', async () => {
    serving({
      entries: [row('Ada', { guesses: GUESSES }), row('Bo', { you: true })],
    })
    render(board())
    const ada = await screen.findByRole('button', { name: /Ada/ })
    expect(ada.getAttribute('aria-expanded')).toBe('false')
    // No guesses came for Bo: just a name, as before.
    expect(screen.queryByRole('button', { name: /^Bo/ })).toBeNull()
    expect(screen.queryByText('✗ Alabama')).toBeNull()

    fireEvent.click(ada)
    expect(ada.getAttribute('aria-expanded')).toBe('true')
    const list = screen.getByRole('list', { name: 'Ada’s guesses' })
    const items = within(list).getAllByRole('listitem')
    expect(items).toHaveLength(5)
    const names = ['Cam Newton', 'Joe Burrow', 'Tom Brady', 'Josh Allen']
    names.forEach((n, i) => expect(items[i].textContent).toContain(n))
    const chips = (li: HTMLElement) =>
      within(li)
        .queryAllByText(/✗|Hint/)
        .map((c) => c.textContent)
    expect(chips(items[0])).toEqual([])
    expect(chips(items[1])).toEqual(['✗ Alabama'])
    expect(chips(items[2])).toEqual(['💡 Hint taken', '✗ Ohio State'])
    expect(chips(items[3])).toEqual(['💡 Hint taken'])
    // A player this dataset does not have still shows what was guessed — and
    // a school it does not have shows as its id.
    expect(items[4].textContent).toContain('No longer in the dataset')
    expect(chips(items[4])).toEqual([
      '✗ Alabama',
      '✗ Ohio State',
      '✗ no-such-school',
      '✗ lsu',
    ])
    // Each question carries its own square.
    expect(items.map((li) => [...(li.textContent ?? '')][0])).toEqual([
      '🟩',
      '🟨',
      '🟧',
      '⬛',
      '⬛',
    ])

    fireEvent.click(ada)
    expect(screen.queryByRole('list', { name: 'Ada’s guesses' })).toBeNull()
  })

  it('one row is open at a time', async () => {
    serving({
      entries: [
        row('Ada', { guesses: GUESSES }),
        row('Cy', { guesses: GUESSES }),
      ],
    })
    render(board())
    fireEvent.click(await screen.findByRole('button', { name: /Ada/ }))
    fireEvent.click(screen.getByRole('button', { name: /Cy/ }))
    expect(screen.queryByRole('list', { name: 'Ada’s guesses' })).toBeNull()
    expect(screen.getByRole('list', { name: 'Cy’s guesses' })).toBeTruthy()
  })

  it('the open row follows its player when the board is fetched again', async () => {
    const ada = row('Ada', { id: 1, guesses: GUESSES })
    const cy = row('Cy', { id: 2, guesses: GUESSES })
    serving({ entries: [ada, cy] })
    const view = render(board())
    fireEvent.click(await screen.findByRole('button', { name: 'Cy' }))
    // Someone new finishes above them both: every row moves down one.
    serving({ entries: [row('Zed', { id: 3, score: 500 }), ada, cy] })
    view.rerender(board({ players, schools, refreshKey: 1 }))
    expect(await screen.findByText('Zed')).toBeTruthy()
    expect(screen.getByRole('list', { name: 'Cy’s guesses' })).toBeTruthy()
    expect(screen.queryByRole('list', { name: 'Ada’s guesses' })).toBeNull()
  })

  it('guesses that do not read as guesses leave the name as it was', async () => {
    serving({ entries: [row('Ada', { guesses: [{ k: 'x' }] })] })
    render(board())
    expect(await screen.findByText('Ada')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Ada/ })).toBeNull()
  })

  it('without the dataset there is nothing to name the players with: no button', async () => {
    serving({ entries: [row('Ada', { guesses: GUESSES })] })
    render(board({ players: null, schools: null }))
    expect(await screen.findByText('Ada')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Ada/ })).toBeNull()
  })

  it('says how to see the guesses while the board keeps them back', async () => {
    serving({ entries: [row('Ada')], locked: true })
    render(board())
    expect(await screen.findByText('Ada')).toBeTruthy()
    expect(screen.getByText(/Finish this daily to see/)).toBeTruthy()
    cleanup()
    serving({ entries: [row('Ada')] })
    render(board())
    expect(await screen.findByText('Ada')).toBeTruthy()
    expect(screen.queryByText(/Finish this daily to see/)).toBeNull()
  })
})
