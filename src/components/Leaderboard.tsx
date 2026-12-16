import { useEffect, useId, useMemo, useState } from 'react'
import type { BoardId, Mode, Player, School, Variant } from '../types'
import {
  MODES,
  MODE_LABEL,
  boardId,
  SECOND_DAILY_NAME,
  gameLabel,
  secondVariant,
} from '../types'
import { type Board, fetchBoard } from '../lib/api'
import { getDateKey } from '../lib/daily'
import { type Played, readGuesses } from '../lib/guesses'
import { squares } from '../lib/share'
import { PlayerStats } from './PlayerStats'

interface Props {
  mode: Mode
  variant?: Variant
  dateKey: string
  token: string
  /** Bumped by the parent when a score or name changed, to refetch. */
  refreshKey?: number
  /** Given on the standalone screen: shows the mode and variant tabs. */
  onModeChange?: (m: Mode, v: Variant) => void
  /** The dataset, for the splits of a player's stats (a row's 📊) and to
   *  name the players behind a row's guesses. */
  players?: Player[] | null
  /** The schools, to name a row's wrong guesses. Without both (still
   *  loading) the rows are names only. */
  schools?: School[] | null
  /** The viewer's real local day, for a player's stats (default: now's). */
  today?: string
}

/** The day's board for a mode: rank, name (which opens that player's
 *  guesses, where the worker sent them), squares, score, streak — and a
 *  button that opens that player's stats. */
export function Leaderboard({
  mode,
  variant = 'standard',
  dateKey,
  token,
  refreshKey,
  onModeChange,
  players,
  schools,
  today,
}: Props) {
  // What was fetched, and for which board and day: rows are only ever shown
  // (and a row's guesses only ever open) under the heading they belong to.
  const [loaded, setLoaded] = useState<{
    key: string
    board: Board | null
    error: string
  }>()
  const key = `${boardId(mode, variant)}|${dateKey}`
  const board = loaded?.key === key ? loaded.board : null
  const error = loaded?.key === key ? loaded.error : ''

  useEffect(() => {
    let live = true
    fetchBoard(boardId(mode, variant), dateKey, token).then((r) => {
      if (!live) return
      setLoaded(
        r.ok
          ? {
              key,
              board: { total: r.total, entries: r.entries, locked: r.locked },
              error: '',
            }
          : {
              key,
              board: null,
              error: 'The leaderboard is unavailable right now.',
            },
      )
    })
    return () => {
      live = false
    }
  }, [mode, variant, dateKey, key, token, refreshKey])

  // The row whose guesses are open, and on which board: one at a time, and
  // never carried over to the next board's rows.
  // The row is known by its player (`id`), so it stays theirs when the board
  // is fetched again and the rows have moved; by its place only on a board
  // from a worker that sends no ids.
  const [opened, setOpened] = useState<{ key: string; row: string }>()
  const openRow = opened?.key === key ? opened.row : ''
  const rowKey = (e: { id?: number }, i: number) =>
    typeof e.id === 'number' ? `p${e.id}` : `i${i}`
  const guessesId = useId()
  // What names the players and schools behind a row's guesses.
  const names = useMemo(
    () =>
      players && schools
        ? {
            players: new Map(players.map((p) => [p.id, p.n])),
            schools: new Map(schools.map((s) => [s.id, s.name])),
          }
        : null,
    [players, schools],
  )

  // The row whose player's stats are open, over the page: the board and day
  // it was on go with it, since its id is only good for those.
  const [stats, setStats] = useState<{
    board: BoardId
    dateKey: string
    id: number
    name: string
    today: string
  }>()

  // Rank = 1 + number of strictly better scores (ties share a rank).
  const rankOf = (score: number) =>
    1 + (board?.entries.filter((e) => e.score > score).length ?? 0)

  return (
    <section className="board">
      {onModeChange && (
        <div className="tabs" role="tablist">
          {MODES.map((m) => (
            <button
              key={m}
              role="tab"
              aria-selected={m === mode}
              className={m === mode ? 'tab on' : 'tab'}
              onClick={() => onModeChange(m, variant)}
            >
              {MODE_LABEL[m]}
            </button>
          ))}
        </div>
      )}
      {onModeChange && (
        <div className="tabs" role="tablist" aria-label="Daily">
          {(['standard', secondVariant(dateKey)] as const).map((v) => (
            <button
              key={v}
              role="tab"
              aria-selected={v === variant}
              className={v === variant ? 'tab on' : 'tab'}
              onClick={() => onModeChange(mode, v)}
            >
              {v === 'standard' ? 'Daily' : SECOND_DAILY_NAME[v]}
            </button>
          ))}
        </div>
      )}
      <h2>
        {gameLabel(mode, variant)} leaderboard{' '}
        <span className="muted">{dateKey}</span>
      </h2>
      {error && <p className="muted">{error}</p>}
      {board && board.entries.length === 0 && (
        <p className="muted">Nobody has finished today yet. Be the first.</p>
      )}
      {board && board.entries.length > 0 && (
        <>
          <ol className="board-rows">
            {board.entries.map((e, i) => {
              // What this player guessed, when the worker sent it and the
              // dataset is here to name the players and schools.
              const played = names ? readGuesses(e.guesses, e.marks) : null
              const open = !!played && rowKey(e, i) === openRow
              const you = e.you && <span className="muted"> (you)</span>
              return (
                <li key={e.id ?? i} className={e.you ? 'you' : undefined}>
                  <div className="board-row">
                    <span className="rank">{rankOf(e.score)}</span>
                    {played ? (
                      <button
                        type="button"
                        className="who who-open"
                        aria-expanded={open}
                        aria-controls={open ? guessesId : undefined}
                        title="See guesses"
                        onClick={() =>
                          setOpened(
                            open ? undefined : { key, row: rowKey(e, i) },
                          )
                        }
                      >
                        {e.name}
                        {you}
                      </button>
                    ) : (
                      <span className="who">
                        {e.name}
                        {you}
                      </span>
                    )}
                    <span className="sq">{squares(e.marks)}</span>
                    <span className="pts">{e.score}</span>
                    <span className="fire">
                      {e.streak > 1 ? `🔥${e.streak}` : ''}
                    </span>
                    {typeof e.id === 'number' ? (
                      <button
                        type="button"
                        className="quiet stats-open"
                        aria-label={`${e.name}’s stats`}
                        title="See stats"
                        onClick={() =>
                          setStats({
                            board: boardId(mode, variant),
                            dateKey,
                            id: e.id as number,
                            name: e.name,
                            // The real local day, never a practice day.
                            today: today ?? getDateKey(),
                          })
                        }
                      >
                        📊
                      </button>
                    ) : (
                      <span />
                    )}
                  </div>
                  {names && played && open && (
                    <PlayedList
                      id={guessesId}
                      names={names}
                      name={e.name}
                      marks={e.marks}
                      played={played}
                    />
                  )}
                </li>
              )
            })}
          </ol>
          <p className="muted small">
            {board.total} player{board.total === 1 ? '' : 's'} today
          </p>
          {board.locked && (
            <p className="muted small">
              Finish this daily to see what everyone guessed.
            </p>
          )}
        </>
      )}
      {stats && (
        <PlayerStats
          {...stats}
          token={token}
          players={players}
          onClose={() => setStats(undefined)}
        />
      )}
    </section>
  )
}

/**
 * Another player's day, under their row: each player they were asked, how it
 * went (its square), and the wrong guesses made and hints taken on the way,
 * in order. The worker only sends this to someone with a result on the board
 * (or once the day is over), so an honest player is never shown who is in a
 * daily still ahead of them.
 */
function PlayedList({
  id,
  names,
  name,
  marks,
  played,
}: {
  id: string
  names: { players: Map<string, string>; schools: Map<string, string> }
  name: string
  marks: string
  played: Played[]
}) {
  return (
    <ol id={id} className="board-guesses" aria-label={`${name}’s guesses`}>
      {played.map((p, i) => {
        // Their lineup is theirs (a game started before a dataset update
        // keeps its own): a player this dataset lacks still shows the guesses.
        const asked = names.players.get(p.key)
        return (
          <li key={i}>
            <span className="played-line">
              <span>{squares(marks[i])}</span>
              {asked ? (
                <span className="played-name">{asked}</span>
              ) : (
                <span className="played-name muted">
                  No longer in the dataset
                </span>
              )}
            </span>
            {p.steps.length > 0 && (
              <span className="wrong">
                {p.steps.map((s, j) =>
                  s === null ? (
                    <span key={j} className="chip hint">
                      💡 Hint taken
                    </span>
                  ) : (
                    <span key={j} className="chip">
                      ✗ {names.schools.get(s) ?? s}
                    </span>
                  ),
                )}
              </span>
            )}
          </li>
        )
      })}
    </ol>
  )
}
