import type { Card } from '../poker/cards'
import { CardBack, Cards } from '../ui/cards'
import { actionColours, fmtBb, tableState, type PreflopAction, type PreflopSolution } from './data'

// A 6-max table seen from one seat: that player sits at the bottom and the others follow
// clockwise, in the order they act. Used by the trainer (your seat, your cards) and by the
// solver browser (any seat, clickable to view that player's range).

/** Seat centres in percent of the table box, clockwise from the bottom. */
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

const short = (a: PreflopAction, toCall: number) =>
  a.kind === 'fold' ? 'Fold' : a.kind === 'call' ? (toCall > 0 ? 'Call' : 'Check') : a.kind === 'allin' ? 'All-in' : `Raise ${fmtBb(a.toBb ?? 0)}`

export function PreflopTable({
  sol,
  lineKey,
  bottom,
  cards,
  chosen,
  onSeat,
  viewing,
}: {
  sol: PreflopSolution
  lineKey: string
  /** The player drawn at the bottom of the table. */
  bottom: string
  /** The bottom player's cards; face-down cards are shown when omitted. */
  cards?: readonly Card[]
  /** The bottom player's answer, shown on their seat once given (trainer). */
  chosen?: PreflopAction
  /** Makes the seats of players still in the hand clickable. */
  onSeat?: (player: string) => void
  /** The seat currently selected for viewing. */
  viewing?: string
}) {
  const { seats, potBb } = tableState(sol, lineKey)
  const node = sol.nodes[lineKey] as PreflopSolution['nodes'][string] | undefined
  const n = seats.length
  const heroIndex = Math.max(0, seats.findIndex((s) => s.player === bottom))
  const btnIndex = sol.players.indexOf('BTN')
  const toAct = node && !chosen ? node.actor : undefined
  // Players who have not acted yet and have not folded are waiting for their turn.
  const acted = new Set(seats.filter((s) => s.last).map((s) => s.player))

  return (
    <div className="ftable" aria-label={`Table seen from the ${bottom}, pot ${fmtBb(potBb)}${toAct ? `, ${toAct} to act` : ''}`}>
      <div className="ftable-felt" />
      <div className="ftable-pot">
        <span className="muted-on-felt">Pot</span> <b>{fmtBb(potBb)}</b>
      </div>
      {seats.map((s, i) => {
        const slot = (i - heroIndex + n) % n
        const pos = SPOTS[slot]
        const isHero = i === heroIndex
        const last = isHero && chosen && node ? { action: chosen, node } : s.last
        const colour = last ? actionColours(last.node)[last.node.actions.findIndex((a) => a.id === last.action.id)] : undefined
        let bet = s.investedBb - sol.anteBb
        // Once the hero answers, their chips move to match the chosen action.
        if (isHero && chosen && chosen.kind !== 'fold') {
          const top = Math.max(...seats.map((x) => x.investedBb - sol.anteBb))
          const all = s.investedBb + s.stackBb - sol.anteBb
          bet = chosen.kind === 'call' ? top : chosen.kind === 'allin' ? all : (chosen.toBb ?? top)
        }
        const [bx, by] = toward(pos, 0.52)
        const [dx, dy] = toward(pos, 0.7)
        const folded = s.folded || (isHero && chosen?.kind === 'fold')
        const waiting = !folded && s.player !== toAct && !acted.has(s.player)
        const cls = `fseat${isHero && cards ? ' hero' : ''}${folded ? ' folded' : ''}${s.player === toAct ? ' to-act' : ''}${viewing === s.player ? ' viewing' : ''}`
        const body = (
          <>
            <div className="fseat-cards">
              {isHero && cards ? (
                <Cards cards={cards} />
              ) : folded ? null : (
                <>
                  <CardBack />
                  <CardBack />
                </>
              )}
            </div>
            <div className="fseat-box">
              <b>{s.player}</b>
              <span className="num">{fmtBb(s.stackBb)}</span>
            </div>
            {last ? (
              <span className="fseat-act" style={{ background: last.action.kind === 'fold' ? undefined : colour }}>
                {short(last.action, last.node.toCallBb)}
              </span>
            ) : s.player === toAct ? (
              <span className="fseat-act waiting">To act</span>
            ) : waiting ? (
              <span className="fseat-act waiting">Waiting</span>
            ) : null}
          </>
        )
        return (
          <div key={s.player}>
            {onSeat && !folded ? (
              <button
                type="button"
                className={`${cls} fseat-btn`}
                style={{ left: `${pos[0]}%`, top: `${pos[1]}%` }}
                onClick={() => onSeat(s.player)}
                aria-pressed={viewing === s.player}
                title={s.player === toAct ? `${s.player}'s strategy` : `View ${s.player}'s range here`}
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
                <span className="num">{fmtBb(bet)}</span>
              </div>
            )}
            {i === btnIndex && (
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
