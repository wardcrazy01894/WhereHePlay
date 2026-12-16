import { describe, it, expect } from 'vitest'
import type { Player } from '../types'
import {
  type Stage,
  STAGE_POINTS,
  choices,
  giveUp,
  guess,
  mark,
  newQuestion,
  steps,
  takeHint,
  totalPoints,
} from './game'

const player: Player = {
  id: 'nfl-NewtCa00',
  n: 'Cam Newton',
  l: 'nfl',
  s: ['auburn', 'florida'],
  c: 'SEC',
  y: 2010,
  t: 'easy',
  h: 'x',
  d: ['alabama', 'tennessee', 'kentucky'],
}

describe('question ladder', () => {
  it('a right answer is worth the current stage', () => {
    expect(guess(newQuestion(), player, 'auburn')).toMatchObject({
      done: true,
      correct: true,
      points: 100,
    })
    const afterHints = takeHint(takeHint(newQuestion()))
    expect(guess(afterHints, player, 'auburn').points).toBe(50)
  })
  it('any school he played for counts', () => {
    expect(guess(newQuestion(), player, 'florida').correct).toBe(true)
  })
  it('a wrong typed guess costs a stage and is remembered', () => {
    const q = guess(newQuestion(), player, 'alabama')
    expect(q).toMatchObject({ stage: 1, done: false, wrong: ['alabama'] })
    expect(guess(q, player, 'auburn').points).toBe(75)
  })
  it('a wrong multiple-choice pick ends the question with 0', () => {
    const last = takeHint(takeHint(takeHint(newQuestion())))
    expect(last.stage).toBe(3)
    expect(takeHint(last)).toBe(last)
    expect(guess(last, player, 'alabama')).toMatchObject({
      done: true,
      correct: false,
      points: 0,
    })
    expect(guess(last, player, 'auburn').points).toBe(25)
  })
  it('"I don\'t know" ends it for 0 at any stage', () => {
    expect(giveUp(newQuestion())).toMatchObject({
      done: true,
      gaveUp: true,
      points: 0,
    })
    expect(giveUp(takeHint(newQuestion())).points).toBe(0)
  })
  it('nothing changes once a question is done', () => {
    const done = guess(newQuestion(), player, 'auburn')
    expect(guess(done, player, 'alabama')).toBe(done)
    expect(takeHint(done)).toBe(done)
    expect(giveUp(done)).toBe(done)
  })
  it('marks and totals', () => {
    const a = guess(newQuestion(), player, 'auburn')
    const b = guess(takeHint(newQuestion()), player, 'auburn')
    const c = giveUp(newQuestion())
    expect([a, b, c].map(mark).join('')).toBe('430')
    expect(totalPoints([a, b, c])).toBe(175)
    expect(STAGE_POINTS).toEqual([100, 75, 50, 25])
  })
})

describe('choices', () => {
  it('is the finishing school plus the three decoys, in a stable order', () => {
    const c = choices(player)
    expect([...c].sort()).toEqual([
      'alabama',
      'auburn',
      'kentucky',
      'tennessee',
    ])
    expect(choices({ ...player, d: [...player.d].reverse() })).toEqual(c)
  })
  it('does not always put the answer in the same slot', () => {
    const slots = new Set<number>()
    for (let i = 0; i < 40; i++)
      slots.add(choices({ ...player, id: `p${i}` }).indexOf('auburn'))
    expect(slots.size).toBeGreaterThan(2)
  })
})

describe('steps: what happened on the way, in order', () => {
  const wrong = (q: ReturnType<typeof newQuestion>, id: string) =>
    guess(q, player, id)
  const right = (q: ReturnType<typeof newQuestion>) =>
    guess(q, player, 'auburn')

  it('a wrong guess remembers the stage it was made at', () => {
    expect(wrong(takeHint(newQuestion()), 'alabama').wrongAt).toEqual([1])
    expect(right(newQuestion()).wrongAt).toBeUndefined()
  })
  it('is each wrong guess and each hint taken, as they came', () => {
    expect(steps(right(newQuestion()))).toEqual([])
    expect(steps(right(wrong(newQuestion(), 'alabama')))).toEqual(['alabama'])
    expect(steps(right(wrong(takeHint(newQuestion()), 'alabama')))).toEqual([
      null,
      'alabama',
    ])
    expect(steps(right(takeHint(wrong(newQuestion(), 'alabama'))))).toEqual([
      'alabama',
      null,
    ])
    expect(steps(giveUp(takeHint(newQuestion())))).toEqual([null])
  })
  it('a missed multiple choice ends with the wrong tap', () => {
    const typed = wrong(wrong(wrong(newQuestion(), 'a'), 'b'), 'c')
    expect(steps(wrong(typed, 'd'))).toEqual(['a', 'b', 'c', 'd'])
    const hinted = takeHint(takeHint(takeHint(newQuestion())))
    expect(steps(wrong(hinted, 'd'))).toEqual([null, null, null, 'd'])
  })
  it('nothing for a question still open', () => {
    expect(steps(newQuestion())).toBeNull()
    expect(steps(wrong(newQuestion(), 'alabama'))).toBeNull()
  })
  it('a save from before stages were kept: only when it can have gone one way', () => {
    const old = (q: ReturnType<typeof newQuestion>) => {
      const { wrongAt: _, ...rest } = q
      return rest
    }
    // Every stage climbed was a wrong guess, or none was.
    expect(steps(old(right(wrong(wrong(newQuestion(), 'a'), 'b'))))).toEqual([
      'a',
      'b',
    ])
    expect(steps(old(right(takeHint(takeHint(newQuestion())))))).toEqual([
      null,
      null,
    ])
    expect(
      steps(old(wrong(wrong(wrong(wrong(newQuestion(), 'a'), 'b'), 'c'), 'd'))),
    ).toEqual(['a', 'b', 'c', 'd'])
    // One hint and one wrong guess: which came first is not known.
    expect(steps(old(right(wrong(takeHint(newQuestion()), 'a'))))).toBeNull()
  })
  it('stages that cannot be right are not believed', () => {
    const q = right(wrong(takeHint(newQuestion()), 'a'))
    expect(steps({ ...q, wrongAt: [5 as Stage] })).toBeNull()
    expect(steps({ ...q, wrongAt: [0, 1] })).toBeNull()
    expect(steps({ ...q, wrong: 'a' as unknown as string[] })).toBeNull()
  })
})
