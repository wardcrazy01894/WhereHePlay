// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react'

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
