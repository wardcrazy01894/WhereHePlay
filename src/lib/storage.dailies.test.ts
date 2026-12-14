// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { type DailyGame, allDailies, saveDaily } from './storage'
import { questionFromMark } from './sync'

const game = (over: Partial<DailyGame>): DailyGame => ({
  mode: 'nfl',
  dateKey: '2026-12-14',
  lineup: ['a', 'b', 'c', 'd', 'e'],
  questions: [...'44444'].map(questionFromMark),
  ...over,
})

beforeEach(() => localStorage.clear())

describe('allDailies', () => {
  it('nothing saved: nothing', () => {
    expect(allDailies()).toEqual([])
  })

  it('every daily saved on the device, oldest first, whatever the game', () => {
    saveDaily(game({ dateKey: '2026-12-14' }))
    saveDaily(game({ mode: 'mixed', variant: 'sicko', dateKey: '2026-12-13' }))
    saveDaily(game({ mode: 'nba', variant: 'beginner', dateKey: '2026-11-12' }))
    saveDaily(game({ mode: 'nba', dateKey: '2026-12-14' }))
    expect(
      allDailies().map((g) => [g.mode, g.variant ?? 'standard', g.dateKey]),
    ).toEqual([
      ['nba', 'beginner', '2026-11-12'],
      ['mixed', 'sicko', '2026-12-13'],
      ['nba', 'standard', '2026-12-14'],
      ['nfl', 'standard', '2026-12-14'],
    ])
  })

  it('skips other keys, other apps, launch-day (v1) data and broken saves', () => {
    saveDaily(game({}))
    localStorage.setItem('whp:v2:identity', '{"token":"x"}')
    localStorage.setItem('whp:v2:stats:nfl', '{"current":1,"best":1}')
    localStorage.setItem(
      'whp:v1:daily:nfl:2026-11-11',
      JSON.stringify(game({})),
    )
    localStorage.setItem('other:daily:nfl:2026-12-14', '{}')
    localStorage.setItem('whp:v2:daily:nfl:2026-12-13', '{not json')
    localStorage.setItem(
      'whp:v2:daily:golf:2026-12-13',
      JSON.stringify(game({})),
    )
    localStorage.setItem(
      'whp:v2:daily:nfl:2026-02-30',
      JSON.stringify(game({})),
    )
    localStorage.setItem(
      'whp:v2:daily:nfl:2026-12-12:x',
      JSON.stringify(game({})),
    )
    // A save under another day's key is not that day's.
    localStorage.setItem(
      'whp:v2:daily:nba:2026-12-12',
      JSON.stringify(game({})),
    )
    expect(allDailies()).toHaveLength(1)
  })
})
