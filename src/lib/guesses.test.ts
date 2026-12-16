import { describe, it, expect } from 'vitest'
import type { Player } from '../types'
import { giveUp, guess, newQuestion, takeHint } from './game'
import type { DailyGame } from './storage'
import { guessesOf, readGuesses } from './guesses'

const player: Player = {
  id: 'nfl-NewtCa00',
  n: 'Cam Newton',
  l: 'nfl',
  s: ['auburn'],
  c: 'SEC',
  y: 2010,
  t: 'easy',
  h: 'x',
  d: ['alabama', 'tennessee', 'kentucky'],
}
const wrong = (q: ReturnType<typeof newQuestion>, id: string) =>
  guess(q, player, id)
const right = (q: ReturnType<typeof newQuestion>) => guess(q, player, 'auburn')

const GAME: DailyGame = {
  mode: 'nfl',
  dateKey: '2026-12-16',
  lineup: ['nfl-a', 'nfl-b', 'nfl-c', 'nfl-d', 'nfl-e'],
  questions: [
    right(newQuestion()),
    right(wrong(newQuestion(), 'alabama')),
    right(wrong(takeHint(newQuestion()), 'tennessee')),
    giveUp(takeHint(newQuestion())),
    wrong(wrong(wrong(wrong(newQuestion(), 'a'), 'b'), 'c'), 'd'),
  ],
}

describe('guessesOf: what a finished daily sends', () => {
  it('is one entry per question: who was asked, and the steps on the way', () => {
    expect(guessesOf(GAME)).toEqual([
      { k: 'nfl-a', s: [] },
      { k: 'nfl-b', s: ['alabama'] },
      { k: 'nfl-c', s: [null, 'tennessee'] },
      { k: 'nfl-d', s: [null] },
      { k: 'nfl-e', s: ['a', 'b', 'c', 'd'] },
    ])
  })
  it('nothing for a day still being played', () => {
    const questions = [...GAME.questions.slice(0, 4), newQuestion()]
    expect(guessesOf({ ...GAME, questions })).toBeNull()
  })
  it('nothing for a day rebuilt from another device: its guesses were made there', () => {
    expect(guessesOf({ ...GAME, synced: true })).toBeNull()
  })
  it('nothing when a question’s steps cannot be placed, or the save is off', () => {
    const { wrongAt: _, ...old } = GAME.questions[2]
    const questions = GAME.questions.map((q, i) => (i === 2 ? old : q))
    expect(guessesOf({ ...GAME, questions })).toBeNull()
    expect(guessesOf({ ...GAME, lineup: GAME.lineup.slice(1) })).toBeNull()
  })
})

describe('readGuesses: a board row’s guesses, untrusted', () => {
  const sent = guessesOf(GAME)
  it('reads back what was sent', () => {
    expect(readGuesses(sent, '43200')).toEqual([
      { key: 'nfl-a', steps: [] },
      { key: 'nfl-b', steps: ['alabama'] },
      { key: 'nfl-c', steps: [null, 'tennessee'] },
      { key: 'nfl-d', steps: [null] },
      { key: 'nfl-e', steps: ['a', 'b', 'c', 'd'] },
    ])
  })
  it('anything but one well-formed entry per mark reads as none', () => {
    const edit = (i: number, q: object) =>
      sent!.map((x, j) => (j === i ? { ...x, ...q } : x))
    for (const bad of [
      undefined,
      null,
      'x',
      {},
      [],
      sent!.slice(1),
      edit(0, { k: 7 }),
      edit(1, { s: 'alabama' }),
      edit(1, { s: [7] }),
      edit(4, { s: ['a', 'b', 'c', 'd', 'e'] }),
      [null, ...sent!.slice(1)],
    ])
      expect(readGuesses(bad, '43200')).toBeNull()
  })
})
