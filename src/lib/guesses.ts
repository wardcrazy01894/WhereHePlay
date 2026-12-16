/**
 * A finished daily's guesses, as they travel to the leaderboard and back:
 * what a player's row opens to show the others who finished that daily
 * (docs/PLAN.md §API, "Guesses"). Pure, no DOM.
 *
 * One entry per question, in the order asked: the id of the player asked
 * (a lineup can differ from one device to the next: a dataset update keeps a
 * game already started on its own lineup) and the steps before the question
 * ended (`steps` in ./game) — the school id of each wrong guess, and `null`
 * for a hint taken without guessing. Ids only, never typed text. The worker
 * checks the same shape (`validateGuesses` in worker/api-lib.mjs).
 */
import { LAST_STAGE, steps } from './game'
import type { DailyGame } from './storage'

/** The wire form: `k` the id of the player asked, `s` the steps. */
export type Guesses = { k: string; s: (string | null)[] }[]

/** Most steps one question can have: one per stage of the ladder. */
const MAX_STEPS = LAST_STAGE + 1

/**
 * What to send with a finished day's score. Null when there is nothing true
 * to send: a day still being played, one rebuilt from another device (its
 * guesses were made there), or an old save whose hints cannot be placed.
 */
export function guessesOf(game: DailyGame): Guesses | null {
  const { lineup, questions } = game
  if (game.synced || lineup.length !== questions.length) return null
  const out: Guesses = []
  for (const [i, q] of questions.entries()) {
    const s = steps(q)
    if (!s || typeof lineup[i] !== 'string') return null
    out.push({ k: lineup[i], s })
  }
  return out
}

/** One question of another player's day. */
export interface Played {
  /** The id of the player asked. */
  key: string
  /** A wrong guess's school id, or null for a hint taken. */
  steps: (string | null)[]
}

/**
 * A leaderboard row's guesses as the worker served them — untrusted, so
 * anything but one well-formed entry per mark reads as none at all.
 */
export function readGuesses(raw: unknown, marks: string): Played[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length !== marks.length)
    return null
  const out: Played[] = []
  for (const entry of raw as ({ k?: unknown; s?: unknown } | null)[]) {
    if (!entry || typeof entry.k !== 'string' || !Array.isArray(entry.s))
      return null
    if (entry.s.length > MAX_STEPS) return null
    const list: (string | null)[] = []
    for (const step of entry.s as unknown[]) {
      if (step !== null && typeof step !== 'string') return null
      list.push(step)
    }
    out.push({ key: entry.k, steps: list })
  }
  return out
}
