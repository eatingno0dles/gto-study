import type { Card } from '../poker/cards'
import { CardBack, Cards } from '../ui/cards'
import { actionColours, fmtBb, tableState, type PreflopAction, type PreflopSolution } from './data'

// A 6-max table seen from the hero's seat: the hero sits at the bottom and the other players
// follow clockwise, in the order they act.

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
  hero,
  cards,
  chosen,
}: {
  sol: PreflopSolution
  lineKey: string
  hero: string
  cards: readonly Card[]
  /** The hero's answer, shown on the hero's seat once given. */
  chosen?: PreflopAction
}) {
  const { seats, potBb } = tableState(sol, lineKey)
  const node = sol.nodes[lineKey]
  const n = seats.length
  const heroIndex = seats.findIndex((s) => s.player === hero)
  const btnIndex = sol.players.indexOf('BTN')
  // Players still to act after the hero on this street: they have not acted yet and have not folded.
  const acted = new Set(seats.filter((s) => s.last).map((s) => s.player))

  return (
    <div className="ftable" role="img" aria-label={`Table: you are in the ${hero}, pot ${fmtBb(potBb)}`}>
      <div className="ftable-felt" />
      <div className="ftable-pot">
        <span className="muted-on-felt">Pot</span> <b>{fmtBb(potBb)}</b>
      </div>
      {seats.map((s, i) => {
        const slot = (i - heroIndex + n) % n
        const pos = SPOTS[slot]
        const isHero = i === heroIndex
        const last = isHero && chosen ? { action: chosen, node } : s.last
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
        const waiting = !s.folded && !isHero && !acted.has(s.player)
        return (
          <div key={s.player}>
            <div
              className={`fseat${isHero ? ' hero' : ''}${s.folded || (isHero && chosen?.kind === 'fold') ? ' folded' : ''}${isHero && !chosen ? ' to-act' : ''}`}
              style={{ left: `${pos[0]}%`, top: `${pos[1]}%` }}
            >
              <div className="fseat-cards">
                {isHero ? (
                  <Cards cards={cards} />
                ) : s.folded ? null : (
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
              ) : waiting ? (
                <span className="fseat-act waiting">Waiting</span>
              ) : null}
            </div>
            {bet > 0 && (
              <div className="fbet" style={{ left: `${bx}%`, top: `${by}%` }}>
                <i className="fchip" />
                <span className="num">{fmtBb(bet)}</span>
              </div>
            )}
            {i === btnIndex && (
              <div
                className="fdealer"
                style={{ left: `${dx + (slot === 0 || slot === 3 ? 9 : 0)}%`, top: `${dy + (slot === 0 || slot === 3 ? 0 : 9)}%` }}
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
