import { CardBack, Cards } from '../ui/cards'
import { fmtChips, streetActions, type PfState } from './game'

// The postflop hand on a 6-max table: the two players still in, the four who folded preflop,
// the board and pot in the middle, bets on this street as chips. Seats can be clicked to view
// that player's range.

const SEATS = ['UTG', 'HJ', 'CO', 'BTN', 'SB', 'BB']
const SPOTS: [number, number][] = [
  [50, 87],
  [10, 67],
  [10, 27],
  [50, 10],
  [90, 27],
  [90, 67],
]
const CENTRE: [number, number] = [50, 48]
const toward = ([x, y]: [number, number], t: number): [number, number] => [
  CENTRE[0] + (x - CENTRE[0]) * t,
  CENTRE[1] + (y - CENTRE[1]) * t,
]

export function PostflopTable({
  st,
  players,
  bottom,
  viewing,
  onSeat,
  shown,
}: {
  st: PfState
  /** Out-of-position and in-position player names. */
  players: [string, string]
  bottom: string
  viewing: 0 | 1 | null
  /** When set, the two players' seats can be clicked. */
  onSeat?: (p: 0 | 1) => void
  /** Face-up hole cards per player (OOP, IP); null keeps them face down. */
  shown?: [number[] | null, number[] | null]
}) {
  const n = SEATS.length
  const base = Math.max(0, SEATS.indexOf(bottom))
  const toAct = st.node.tag === 0 ? st.node.player : null
  const acts = streetActions(st)
  const lastOf = (p: 0 | 1) => [...acts].reverse().find((a) => a.player === p)
  const pot = st.pot
  const total = st.pot + st.invested[0] + st.invested[1]
  const foldedOut = acts.some((a) => a.action.kind === 'fold')

  return (
    <div className="ftable pf-table" aria-label={`Table: ${players[0]} and ${players[1]} on the ${st.street}, pot ${fmtChips(total)}`}>
      <div className="ftable-felt" />
      <div className="pf-table-centre">
        <Cards cards={st.board} />
        <div className="ftable-pot">
          <span className="muted-on-felt">Pot</span> <b>{fmtChips(total)}</b>
          {total !== pot && <span className="muted-on-felt"> · {fmtChips(pot)} before this street</span>}
        </div>
      </div>
      {SEATS.map((name, i) => {
        const slot = (i - base + n) % n
        const pos = SPOTS[slot]
        const idx = players.indexOf(name)
        const p: 0 | 1 | null = idx === 0 || idx === 1 ? idx : null
        const inHand = p !== null
        const last = p !== null ? lastOf(p) : undefined
        const folded = !inHand || last?.action.kind === 'fold'
        const colour = last && st.steps.length ? actionColour(last.action.kind) : undefined
        const bet = p !== null ? st.invested[p] : 0
        const [bx, by] = toward(pos, 0.5)
        const [dx, dy] = toward(pos, 0.7)
        const cls = `fseat${p !== null && shown?.[p] && name === bottom ? ' hero' : ''}${folded ? ' folded' : ''}${p === toAct && !foldedOut ? ' to-act' : ''}${p !== null && viewing === p ? ' viewing' : ''}`
        const body = (
          <>
            <div className="fseat-cards">
              {inHand && !folded && shown?.[p!] ? (
                <Cards cards={shown[p!]!} />
              ) : inHand && !folded ? (
                <>
                  <CardBack />
                  <CardBack />
                </>
              ) : null}
            </div>
            <div className="fseat-box">
              <b>{name}</b>
              <span className="num">{p !== null ? fmtChips(st.stacks[p]) : 'Folded'}</span>
            </div>
            {last ? (
              <span className="fseat-act" style={{ background: last.action.kind === 'fold' ? undefined : colour }}>
                {last.label}
              </span>
            ) : p !== null && p === toAct ? (
              <span className="fseat-act waiting">To act</span>
            ) : null}
          </>
        )
        return (
          <div key={name}>
            {p !== null && onSeat ? (
              <button
                type="button"
                className={`${cls} fseat-btn`}
                style={{ left: `${pos[0]}%`, top: `${pos[1]}%` }}
                onClick={() => onSeat(p)}
                aria-pressed={viewing === p}
                title={p === toAct ? `${name}'s strategy` : `View ${name}'s range here`}
              >
                {body}
              </button>
            ) : (
              <div className={cls} style={{ left: `${pos[0]}%`, top: `${pos[1]}%` }}>
                {body}
              </div>
            )}
            {bet > 0 && (
              <div className="fbet" style={{ left: `${bx}%`, top: `${by}%` }}>
                <i className="fchip" />
                <span className="num">{fmtChips(bet)}</span>
              </div>
            )}
            {name === 'BTN' && (
              <div
                className="fdealer"
                style={
                  slot === 0 || slot === 3
                    ? { left: `${pos[0] + 12.5}%`, top: `${pos[1] + (slot === 3 ? 3 : -3)}%` }
                    : { left: `${dx}%`, top: `${dy + 9}%` }
                }
                title="Dealer button"
              >
                D
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

function actionColour(kind: string): string | undefined {
  if (kind === 'check' || kind === 'call') return 'var(--act-call)'
  if (kind === 'bet' || kind === 'raise') return 'var(--act-raise)'
  if (kind === 'allin') return 'var(--act-allin)'
  return undefined
}
