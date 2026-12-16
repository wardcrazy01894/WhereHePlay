/**
 * The question state machine — pure, no DOM.
 *
 * A question climbs a hint ladder; the earlier you answer, the more it is
 * worth:
 *   stage 0  photo only                 100
 *   stage 1  + his name                  75
 *   stage 2  + his college conference    50
 *   stage 3  multiple choice (4 taps)    25
 * A wrong typed guess costs the stage (it advances the ladder); a wrong
 * multiple-choice pick, or "I don't know" at any stage, ends it with 0.
 * Any school he played for counts as correct, not just the last one.
 */
import type { Player } from '../types'
import { hashString } from './daily'

export const STAGE_POINTS = [100, 75, 50, 25] as const
export const LAST_STAGE = 3
export const MAX_QUESTION_POINTS = STAGE_POINTS[0]

export type Stage = 0 | 1 | 2 | 3

export interface QuestionState {
  stage: Stage
  /** School ids guessed wrong so far, in order. */
  wrong: string[]
  /** The stage each wrong guess was made at, alongside `wrong` — what tells
   *  a wrong guess from a hint taken on the way (`steps`). Absent until the
   *  first wrong guess, and from a save that predates it. */
  wrongAt?: Stage[]
  done: boolean
  correct: boolean
  gaveUp: boolean
  points: number
}

export function newQuestion(): QuestionState {
  return {
    stage: 0,
    wrong: [],
    done: false,
    correct: false,
    gaveUp: false,
    points: 0,
  }
}

export function isCorrect(player: Player, schoolId: string): boolean {
  return player.s.includes(schoolId)
}

/** Submit an answer (typed at stages 0–2, tapped at stage 3). */
export function guess(
  q: QuestionState,
  player: Player,
  schoolId: string,
): QuestionState {
  if (q.done) return q
  if (isCorrect(player, schoolId))
    return { ...q, done: true, correct: true, points: STAGE_POINTS[q.stage] }
  const wrong = [...q.wrong, schoolId]
  const wrongAt = [...(q.wrongAt ?? []), q.stage]
  if (q.stage === LAST_STAGE) return { ...q, wrong, wrongAt, done: true }
  return { ...q, wrong, wrongAt, stage: (q.stage + 1) as Stage }
}

/** Ask for the next hint without guessing. No-op at the last stage. */
export function takeHint(q: QuestionState): QuestionState {
  if (q.done || q.stage === LAST_STAGE) return q
  return { ...q, stage: (q.stage + 1) as Stage }
}

/** "I don't know" — reveal the answer for 0. */
export function giveUp(q: QuestionState): QuestionState {
  if (q.done) return q
  return { ...q, done: true, gaveUp: true }
}

/**
 * What happened on the way to a finished question's end, in order: the
 * school id of each wrong guess, and `null` for a hint taken without
 * guessing — what a leaderboard row shows of another player's day
 * (src/lib/guesses.ts). A wrong multiple-choice pick, which ends the
 * question, is the last step.
 *
 * Null for a question still open, and for one whose steps cannot be placed:
 * a save from before `wrongAt` was kept says which schools were guessed but
 * not when, so it is only read when it can have gone one way (every stage
 * climbed was a wrong guess, or none was). A save is read back unchecked
 * (src/lib/storage.ts), so stages that do not fit are not believed either.
 */
export function steps(q: QuestionState): (string | null)[] | null {
  if (!q.done || !Array.isArray(q.wrong)) return null
  // Missed at multiple choice: the last wrong guess is the tap that ended it.
  const missedTap = !q.correct && !q.gaveUp
  if (missedTap && (q.stage !== LAST_STAGE || q.wrong.length === 0)) return null
  const typed = missedTap ? q.wrong.slice(0, -1) : q.wrong
  let at: number[] | null = null
  if (Array.isArray(q.wrongAt) && q.wrongAt.length === q.wrong.length) {
    at = q.wrongAt.slice(0, typed.length)
    const climbing = at.every(
      (s, i) => Number.isInteger(s) && s > (i ? at![i - 1] : -1) && s < q.stage,
    )
    if (!climbing) return null
  } else if (typed.length === q.stage) at = typed.map((_, i) => i)
  else if (typed.length === 0) at = []
  if (!at) return null
  const out: (string | null)[] = []
  for (let s = 0; s < q.stage; s++) {
    const i = at.indexOf(s)
    out.push(i === -1 ? null : typed[i])
  }
  if (missedTap) out.push(q.wrong[q.wrong.length - 1])
  return out
}

/**
 * The four multiple-choice options: where he finished plus the three decoys,
 * in an order that is fixed per player (so a reload can't reshuffle them).
 */
export function choices(player: Player): string[] {
  return [player.s[0], ...player.d].sort(
    (a, b) =>
      hashString(`${player.id}|${a}`) - hashString(`${player.id}|${b}`) ||
      (a < b ? -1 : 1),
  )
}

export function totalPoints(qs: QuestionState[]): number {
  return qs.reduce((sum, q) => sum + q.points, 0)
}

/**
 * One character per question for the share card / leaderboard:
 * '4' photo only … '1' multiple choice, '0' missed.
 */
export function mark(q: QuestionState): string {
  return q.correct ? String(4 - q.stage) : '0'
}
