// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import type { League, Player, Tier } from '../types'

// The API endpoint is read when src/lib/api.ts loads, so everything that
// reaches it is imported after the stub.
vi.stubEnv('VITE_API_ENDPOINT', 'https://api.test')
const { saveDaily } = await import('../lib/storage')
const { questionFromMark } = await import('../lib/sync')
const { Stats } = await import('./Stats')

const TODAY = '2026-12-14'
const TOKEN = 'a'.repeat(48)
const players: Player[] = []
for (const l of ['nfl', 'nba'] as League[])
  for (const t of ['easy', 'medium', 'hard'] as Tier[])
    for (let i = 0; i < 8; i++)
      players.push({
        id: `${l}-${t}-${i}`,
        n: `${l} ${t} ${i}`,
        l,
        s: ['a'],
        c: 'SEC',
        y: 2010,
        t,
        e: 0,
        d: ['b', 'c', 'd'],
      })

let calls: { path: string; body: Record<string, unknown> }[]
let answer: { ok: boolean; body: unknown }
beforeEach(() => {
  localStorage.clear()
  calls = []
  answer = {
    ok: true,
    body: {
      ok: true,
      scores: [
        { board: 'mixed', date: TODAY, marks: '43210' },
        { board: 'mixed', date: '2026-12-13', marks: '44444' },
        { board: 'nfl', date: TODAY, marks: '00000' },
      ],
    },
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({
        path: new URL(url).pathname,
        body: JSON.parse(String(init.body)),
      })
      return { ok: answer.ok, json: async () => answer.body }
    }),
  )
  // One daily finished on this device.
  saveDaily({
    mode: 'nfl',
    dateKey: TODAY,
    lineup: players.slice(0, 5).map((p) => p.id),
    questions: [...'44444'].map(questionFromMark),
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const value = (el: HTMLElement, term: string) =>
  within(el).getByText(term, { selector: 'dt' }).nextElementSibling?.textContent
const card = (name: string) =>
  screen.getByRole('heading', { level: 3, name }).closest('section')!

describe('Stats: the account’s results from every device', () => {
  it('adds the days the worker has that this device does not — the same days a leaderboard row’s 📊 shows', async () => {
    render(<Stats players={players} today={TODAY} token={TOKEN} />)
    // At once, from this device alone, saying more is on its way…
    expect(
      screen.getByText(/Loading your results from every device/),
    ).toBeTruthy()
    expect(value(card('NFL'), 'Days played')).toBe('1')
    // …then with the Grab Bag days played elsewhere.
    const mixed = (
      await screen.findByRole('heading', { level: 3, name: 'Grab Bag' })
    ).closest('section')!
    expect(calls).toEqual([{ path: '/history', body: { token: TOKEN } }])
    expect(value(mixed, 'Days played')).toBe('2')
    expect(value(mixed, 'Average')).toBe('375')
    // The day saved here stands as saved (the worker's copy is the same day).
    expect(value(card('NFL'), 'Average')).toBe('500')
    expect(value(card('All games'), 'Dailies finished')).toBe('3')
    expect(screen.getByText(/on every device/)).toBeTruthy()
  })

  it('an older worker or no connection: this device’s days, and it says so', async () => {
    answer = { ok: false, body: { error: 'not found' } }
    render(<Stats players={players} today={TODAY} token={TOKEN} />)
    expect(
      await screen.findByText(/Couldn’t reach the leaderboard/),
    ).toBeTruthy()
    expect(value(card('NFL'), 'Days played')).toBe('1')
    expect(
      screen.queryByRole('heading', { level: 3, name: 'Grab Bag' }),
    ).toBeNull()
  })
})
