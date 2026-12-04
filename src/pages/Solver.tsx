import { PreflopBrowser } from '../preflop/PreflopBrowser'
import { Panel } from '../ui/lesson'

export function Solver() {
  return (
    <div className="page">
      <h1>Solver</h1>
      <p className="muted" style={{ maxWidth: 720 }}>
        Browse solved preflop strategy for 6-max cash games. Pick a spot, or click through the action one decision at a
        time. Colours: <span style={{ color: 'var(--act-raise)' }}>red raises</span> (darker for bigger),{' '}
        <span style={{ color: 'var(--act-call)' }}>green calls</span>,{' '}
        <span style={{ color: 'var(--act-fold)' }}>blue folds</span>.
      </p>

      <PreflopBrowser />

      <div style={{ marginTop: 24 }}>
        <Panel title="Postflop" tag={<span className="tag tag-warn">Planned</span>}>
          <ul style={{ marginTop: 0, marginBottom: 0 }}>
            <li>
              A library of solved flops for the most common pots, measured at 4–10 minutes per flop on free build
              machines with one bet size on the turn and river.
            </li>
            <li>Rivers re-solved in your browser when you reach them: tests put that at under a tenth of a second.</li>
            <li>Every solution will show its ranges, bet sizes, stack depth and accuracy.</li>
          </ul>
        </Panel>
      </div>
    </div>
  )
}
