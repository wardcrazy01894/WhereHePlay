import { useEffect, useState } from 'react'
import type { BoardId, Mode, Player, Variant } from '../types'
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
  /** The dataset, for the splits of a player's stats (a row's 📊). */
  players?: Player[] | null
  /** The viewer's real local day, for a player's stats (default: now's). */
  today?: string
}

/** The day's board for a mode: rank, name, squares, score, streak — and a
 *  button that opens that player's stats. */
export function Leaderboard({
  mode,
  variant = 'standard',
  dateKey,
  token,
  refreshKey,
  onModeChange,
  players,
  today,
}: Props) {
  const [board, setBoard] = useState<Board | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let live = true
    fetchBoard(boardId(mode, variant), dateKey, token).then((r) => {
      if (!live) return
      if (r.ok) {
        setBoard({ total: r.total, entries: r.entries })
        setError('')
      } else {
        setBoard(null)
        setError('The leaderboard is unavailable right now.')
      }
    })
    return () => {
      live = false
    }
  }, [mode, variant, dateKey, token, refreshKey])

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
            {board.entries.map((e, i) => (
              <li key={e.id ?? i} className={e.you ? 'you' : undefined}>
                <span className="rank">{rankOf(e.score)}</span>
                <span className="who">
                  {e.name}
                  {e.you && <span className="muted"> (you)</span>}
                </span>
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
              </li>
            ))}
          </ol>
          <p className="muted small">
            {board.total} player{board.total === 1 ? '' : 's'} today
          </p>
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
