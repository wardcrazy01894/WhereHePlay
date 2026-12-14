import { useEffect, useMemo, useState } from 'react'
import type { BoardId, Player } from '../types'
import { MODE_LABEL } from '../types'
import { apiEnabled, fetchHistory } from '../lib/api'
import { squares } from '../lib/share'
import {
  type BoardStats,
  type GameStats,
  type PlayerStats,
  type Split,
  MARKS,
  MARK_LABEL,
  MAX_DAY_POINTS,
  STRIP_DAYS,
  buildStats,
  dayLabel,
} from '../lib/stats'
import { allDailies, loadStats } from '../lib/storage'

interface Props {
  /** The dataset: who each question was, for the splits. */
  players: Player[]
  /** The player's real local day (never a `?date=` practice day). */
  today: string
  /** The account signed in, if any: its days and unowned ones are counted. */
  username?: string
  /** The device's API token: its player's results on every device are added. */
  token?: string
}

const num = (n: number) => n.toLocaleString('en-US')
const fire = (n: number) => (n > 0 ? `🔥 ${n}` : '–')

/** A game has a card once anything is known about it. */
const known = (g: GameStats) =>
  g.played > 0 || g.others.length > 0 || g.bestStreak > 0

/** The last 30 days as bars: taller is a better day, a dash is a day off.
 *  Hovering (or tapping) a day shows its date and score. */
function Strip({ stats }: { stats: BoardStats }) {
  const played = stats.strip.filter((d) => d.points !== null)
  const best = Math.max(0, ...played.map((d) => d.points ?? 0))
  return (
    <div
      className="stat-strip"
      role="img"
      aria-label={`Last ${STRIP_DAYS} days: played ${played.length}${
        played.length ? `, best ${best}` : ''
      }`}
    >
      {stats.strip.map((d) => (
        // A column the full height of the strip, so a short bar is as easy
        // to point at as a tall one; `data-tip` is what hovering it shows.
        <i
          key={d.dateKey}
          data-day={d.dateKey}
          data-tip={`${dayLabel(d.dateKey)} · ${
            d.points === null ? 'not played' : `${d.points} pts`
          }`}
          className={d.points === null ? 'gap' : undefined}
        >
          <b
            style={
              d.points === null
                ? undefined
                : // A day scored 0 still shows as a (short) bar, unlike a day off.
                  {
                    height: `${Math.max(12, (d.points / MAX_DAY_POINTS) * 100)}%`,
                  }
            }
          />
        </i>
      ))}
    </div>
  )
}

/** A daily's charts: how its questions were answered, and its last 30 days.
 *  `own`: the viewer's own stats, not another player's. */
function Charts({ stats, own }: { stats: BoardStats; own: boolean }) {
  const answered = MARKS.reduce((sum, m) => sum + stats.marks[m], 0)
  const id = `stat-marks-${stats.board}`
  return (
    <>
      <h4 id={id}>How {own ? 'you' : 'they'} answered</h4>
      <ul className="stat-marks" aria-labelledby={id}>
        {MARKS.map((m) => (
          <li key={m}>
            <span className="sq">{squares(m)}</span>
            <span className="what">{MARK_LABEL[m]}</span>
            <span className="bar" aria-hidden="true">
              <i
                style={{
                  width: `${answered ? (stats.marks[m] / answered) * 100 : 0}%`,
                }}
              />
            </span>
            <span className="n">{num(stats.marks[m])}</span>
          </li>
        ))}
      </ul>
      <h4>Last {STRIP_DAYS} days</h4>
      <Strip stats={stats} />
    </>
  )
}

/**
 * A game's other dailies, a row each. A row opens that daily's charts right
 * under it — the ones the game's own daily has above — and closes them again.
 */
function Others({
  name,
  others,
  own,
}: {
  name: string
  others: BoardStats[]
  own: boolean
}) {
  const [open, setOpen] = useState<ReadonlySet<BoardId>>(new Set())
  const toggle = (board: BoardId) =>
    setOpen((was) => {
      const next = new Set(was)
      if (!next.delete(board)) next.add(board)
      return next
    })
  return (
    <table className="stat-table stat-others">
      <caption>Other {name} dailies</caption>
      <thead>
        <tr>
          <th scope="col">Daily</th>
          <th scope="col">Played</th>
          <th scope="col">Average</th>
          <th scope="col">Best</th>
          <th scope="col">Streak</th>
        </tr>
      </thead>
      {others.map((o) => {
        const isOpen = open.has(o.board)
        const detail = `stat-detail-${o.board}`
        return (
          <tbody key={o.board} className={isOpen ? 'open' : undefined}>
            {/* The whole row takes the click; the button is its keyboard
                handle, and its click arrives here too. */}
            <tr className="stat-row" onClick={() => toggle(o.board)}>
              <th scope="row">
                <button
                  type="button"
                  className="stat-toggle"
                  aria-expanded={isOpen}
                  aria-controls={isOpen ? detail : undefined}
                >
                  {o.label}
                </button>
              </th>
              <td>{num(o.played)}</td>
              <td>{num(o.average)}</td>
              <td>{num(o.best)}</td>
              <td>{fire(o.streak)}</td>
            </tr>
            {isOpen && (
              <tr className="stat-detail" id={detail}>
                <td colSpan={5}>
                  <Charts stats={o} own={own} />
                  <dl className="stat-tiles">
                    <div>
                      <dt>Best streak</dt>
                      <dd>{num(o.bestStreak)}</dd>
                    </div>
                    <div>
                      <dt>Perfect games</dt>
                      <dd>{num(o.perfect)}</dd>
                    </div>
                  </dl>
                </td>
              </tr>
            )}
          </tbody>
        )
      })}
    </table>
  )
}

function GameCard({ game, own }: { game: GameStats; own: boolean }) {
  const name = MODE_LABEL[game.mode]
  return (
    <section className={`stat-card mode-${game.mode}`}>
      <h3>{name}</h3>
      {game.played === 0 && (
        <p className="muted small">
          No {name} daily finished{own ? ' here' : ''} yet.
        </p>
      )}
      {(game.played > 0 || game.bestStreak > 0) && (
        <dl className="stat-tiles">
          {game.played > 0 && (
            <>
              <div>
                <dt>Days played</dt>
                <dd>{num(game.played)}</dd>
              </div>
              <div>
                <dt>Average</dt>
                <dd>{num(game.average)}</dd>
              </div>
              <div>
                <dt>Best</dt>
                <dd>{num(game.best)}</dd>
              </div>
            </>
          )}
          <div>
            <dt>Streak</dt>
            <dd>{fire(game.streak)}</dd>
          </div>
          <div>
            <dt>Best streak</dt>
            <dd>{num(game.bestStreak)}</dd>
          </div>
        </dl>
      )}
      {game.played > 0 && <Charts stats={game} own={own} />}
      {game.others.length > 0 && (
        <Others name={name} others={game.others} own={own} />
      )}
    </section>
  )
}

/**
 * One split: a row a group, with the average points a player of that group
 * was worth (out of 100, also drawn as a bar), how many hints it took to name
 * the ones who were named, the share named at all and how many there were.
 */
function SplitTable({ caption, rows }: { caption: string; rows: Split[] }) {
  return (
    <table className="stat-table stat-split">
      <caption>{caption}</caption>
      <thead>
        <tr>
          <th scope="col">Group</th>
          <th scope="col" aria-hidden="true" />
          <th scope="col">Avg pts</th>
          <th scope="col">Avg hints</th>
          <th scope="col">Named</th>
          <th scope="col">Players</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key}>
            <th scope="row">{r.label}</th>
            <td className="bar" aria-hidden="true">
              <span>
                <i style={{ width: `${r.average}%` }} />
              </span>
            </td>
            <td className="avg">{r.players ? num(r.average) : '–'}</td>
            <td>{r.named ? (r.hints / r.named).toFixed(1) : '–'}</td>
            <td>
              {r.players ? `${Math.round((r.named / r.players) * 100)}%` : '–'}
            </td>
            <td>{num(r.players)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** How the questions went by who the player was. */
function Splits({ stats, own }: { stats: PlayerStats; own: boolean }) {
  const { splits } = stats
  if (splits.players === 0) return null
  return (
    <section className="stat-card">
      <h3>Who {own ? 'you' : 'they'} know</h3>
      <p className="muted small">
        Over {num(splits.players)} players
        {own ? '' : ' (the last two days’ are left out)'}. Avg pts is points a
        player, out of 100: the fewer hints, the more points. Avg hints is how
        many it took to name the ones {own ? 'you' : 'they'} got: 0 is on the
        photo alone, 3 is multiple choice.
      </p>
      <SplitTable
        caption="Power conferences vs everyone else"
        rows={splits.power}
      />
      <p className="muted small stat-note">
        Power conferences: the SEC, Big Ten, Big 12 and ACC, plus the Pac-12,
        the Big East and Notre Dame. By his final college season.
      </p>
      <SplitTable caption="NFL vs NBA" rows={splits.leagues} />
      <SplitTable caption="By era (final college season)" rows={splits.eras} />
      <details className="stat-more">
        <summary>By conference</summary>
        <SplitTable caption="Every conference seen" rows={splits.conferences} />
      </details>
    </section>
  )
}

/** The latest dailies, one by one: the day, the game, the squares, the score. */
function Recent({ stats }: { stats: PlayerStats }) {
  if (stats.recent.length === 0) return null
  return (
    <section className="stat-card">
      <h3 id="stat-recent">Recent games</h3>
      <ol className="stat-recent" aria-labelledby="stat-recent">
        {stats.recent.map((g) => (
          <li key={`${g.board}:${g.dateKey}`}>
            <span className="muted">{dayLabel(g.dateKey)}</span>
            <span className="what">{g.label}</span>
            <span className="sq">{squares(g.marks)}</span>
            <span className="pts">{g.points}</span>
          </li>
        ))}
      </ol>
    </section>
  )
}

/**
 * The numbers themselves, scores first: all games, a card per game known,
 * then who they know and the recent games. `own` is the viewer's own stats
 * (the page below); without it they are another player's (PlayerStats.tsx),
 * and the wording says "they".
 */
export function StatsBody({
  stats,
  own = false,
}: {
  stats: PlayerStats
  own?: boolean
}) {
  const cards = stats.games.filter(known)
  const unplayed = stats.games.filter((g) => !known(g))
  const { summary } = stats
  if (cards.length === 0)
    return (
      <p className="muted">
        {own
          ? 'Nothing here yet. Finish a daily and it shows up here.'
          : 'Nothing on record yet.'}
      </p>
    )
  return (
    <>
      <section className="stat-card all">
        <h3>All games</h3>
        <dl className="stat-tiles">
          <div>
            <dt>Days played</dt>
            <dd>{num(summary.days)}</dd>
          </div>
          <div>
            <dt>Dailies finished</dt>
            <dd>{num(summary.dailies)}</dd>
          </div>
          <div>
            <dt>Total points</dt>
            <dd>{num(summary.totalPoints)}</dd>
          </div>
          <div>
            <dt>Perfect games</dt>
            <dd>{num(summary.perfect)}</dd>
          </div>
        </dl>
      </section>
      {cards.map((g) => (
        <GameCard key={g.mode} game={g} own={own} />
      ))}
      <Splits stats={stats} own={own} />
      <Recent stats={stats} />
      {unplayed.length > 0 && (
        <p className="muted small">
          Not played yet: {unplayed.map((g) => MODE_LABEL[g.mode]).join(', ')}.
        </p>
      )}
    </>
  )
}

/**
 * The player's own scores and streaks, per game (src/lib/stats.ts): the
 * dailies saved on this device, shown at once, then joined by the player's
 * results from every device once the worker answers (`/history`) — the days
 * a leaderboard row's 📊 counts, plus any finished here that never reached
 * the worker. Without the API, or when it cannot be
 * reached, the device's days alone.
 */
export function Stats({ players, today, username, token }: Props) {
  // Read once, on opening: nothing is played while this screen is up.
  const [saves] = useState(() =>
    // Signed in: a day that belongs to another account on this device is
    // not this player's. Signed out there is no telling, so all count.
    allDailies().filter((g) => !username || !g.owner || g.owner === username),
  )
  const online = apiEnabled && !!token
  const [remote, setRemote] = useState<{ rows: unknown; ok: boolean }>()
  useEffect(() => {
    if (!online) return
    let live = true
    fetchHistory(token).then((r) => {
      if (live) setRemote({ rows: r.ok ? r.scores : [], ok: r.ok })
    })
    return () => {
      live = false
    }
  }, [online, token])
  const stats = useMemo(
    () => buildStats(saves, loadStats, today, players, remote?.rows ?? []),
    [saves, today, players, remote],
  )
  return (
    <section className="stats">
      <h2>Your stats</h2>
      <p className="muted small" role={online ? 'status' : undefined}>
        {remote?.ok
          ? 'Counted from your leaderboard results on every device, plus any daily finished only on this one.'
          : remote
            ? 'Couldn’t reach the leaderboard: these are the dailies finished on this device only.'
            : online
              ? 'Loading your results from every device…'
              : 'Counted from the dailies finished on this device: history is per device; streaks follow your account.'}{' '}
        Signed in, another account’s days are left out.
      </p>
      <StatsBody stats={stats} own />
    </section>
  )
}
