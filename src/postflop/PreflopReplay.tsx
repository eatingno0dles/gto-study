import { useEffect, useMemo, useRef, useState } from 'react'
import { lineSteps, stepsOf, type PreflopSolution } from '../preflop/data'
import { PreflopTable } from '../preflop/PreflopTable'
import { preflopLineActs } from './preflopLine'
import { cardText } from './trainerParts'

// The preflop action of a postflop spot, played out on the table one seat at a time before the
// flop is shown: the blinds, each fold, the raise and the call, in the order they happen.

/** Milliseconds: before the first action, after a fold, after any other action, and on the finished line. */
const START = 600
const AFTER_FOLD = 450
const AFTER_ACT = 1100
const HOLD = 1200

export function PreflopReplay({
  sol,
  line,
  bottom,
  cards,
  onDone,
}: {
  sol: PreflopSolution
  /** The spot's preflop line, e.g. "F/F/F/R2.5/F/C". */
  line: string
  /** Your seat, drawn at the bottom. */
  bottom: string
  cards: number[]
  /** Called when the line has played out (or the replay is skipped). */
  onDone: () => void
}) {
  const steps = useMemo(() => stepsOf(sol, line), [sol, line])
  /** How many actions have been shown. */
  const [n, setN] = useState(0)
  const done = useRef(onDone)
  useEffect(() => {
    done.current = onDone
  }, [onDone])

  useEffect(() => {
    const finished = n >= steps.length
    const wait = finished ? HOLD : n === 0 ? START : steps[n - 1].action.kind === 'fold' ? AFTER_FOLD : AFTER_ACT
    const t = setTimeout(() => (finished ? done.current() : setN(n + 1)), wait)
    return () => clearTimeout(t)
  }, [n, steps])

  const acts = preflopLineActs(sol, line, bottom, n - 1)
  const finished = n >= steps.length
  return (
    <>
      <PreflopTable sol={sol} lineKey={lineSteps(line).slice(0, n).join('/')} bottom={bottom} cards={cards} />
      <p className="trainer-story replay-story" role="status">
        You hold <strong>{cards.map(cardText).join(' ')}</strong> in the {bottom}. Preflop: {acts.length ? acts.join(', ') : 'the blinds are in'}
        {finished ? '.' : '…'}
      </p>
      <div className="act-wait">
        <button className="btn btn-ghost btn-sm" onClick={onDone}>
          Skip to the flop
        </button>
      </div>
    </>
  )
}
