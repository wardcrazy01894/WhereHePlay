import { useEffect, useRef, useState } from 'react'
import type { BoardId, Player } from '../types'
import { fetchPlayer } from '../lib/api'
import { type PlayerStats as Numbers, serverStats } from '../lib/stats'
import { StatsBody } from './Stats'

interface Props {
  /** The leaderboard row that was opened: its board, its day, its id. */
  board: BoardId
  dateKey: string
  id: number
  /** The name on that row, for the title while the stats load. */
  name: string
  /** The viewer's real local day: it ends the 30-day strips. */
  today: string
  /** The viewer's token: their own row opens even outside the board's top. */
  token?: string
  /** The dataset, for the splits; without it they are left out. */
  players?: Player[] | null
  onClose: () => void
}

/**
 * Another player's stats, over the leaderboard: what the stats page shows
 * the player themselves, counted from the results the worker keeps of them
 * (`/player`, `serverStats`) — every device they played on, as far back as
 * results are kept. Nothing here names an answer of a day still in play:
 * the splits leave the last two days' players out.
 */
export function PlayerStats({
  board,
  dateKey,
  id,
  name,
  today,
  token,
  players = null,
  onClose,
}: Props) {
  const [loaded, setLoaded] = useState<{ stats: Numbers | null }>()
  useEffect(() => {
    let live = true
    fetchPlayer(board, dateKey, id, token).then((r) => {
      if (live)
        setLoaded({
          stats: r.ok ? serverStats(r.streaks, r.scores, today, players) : null,
        })
    })
    return () => {
      live = false
    }
  }, [board, dateKey, id, today, token, players])

  // Focus goes into the dialog — the box itself, at its top, not the Close
  // button a long way down it — so Escape closes it and a screen reader
  // starts reading here. On closing it goes back to where it was: the row's
  // 📊, so a keyboard user keeps their place on a long board.
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const before = document.activeElement
    box.current?.focus()
    return () => {
      if (before instanceof HTMLElement) before.focus()
    }
  }, [])

  const title = `${name}’s stats`
  return (
    <div
      className="dialog-backdrop"
      onClick={onClose}
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
    >
      <div
        ref={box}
        tabIndex={-1}
        className="dialog player-stats"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <h2>{title}</h2>
        <p className="muted small">
          Counted from the dailies on the leaderboards, on every device they
          played on.
        </p>
        {!loaded && <p className="muted">Loading…</p>}
        {loaded && !loaded.stats && (
          <p className="muted">These stats are unavailable right now.</p>
        )}
        {loaded?.stats && <StatsBody stats={loaded.stats} />}
        <button type="button" className="quiet close" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  )
}
