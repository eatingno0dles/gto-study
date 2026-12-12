import { PreflopBrowser } from '../preflop/PreflopBrowser'
import { PostflopBrowser } from '../postflop/PostflopBrowser'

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

      <h2 style={{ margin: '32px 0 6px' }}>Postflop</h2>
      <p className="muted" style={{ maxWidth: 720, marginTop: 0 }}>
        Solved flops for the nine most common heads-up pots (five single-raised, four 3-bet), with the ranges taken from the preflop solution above. Click through the flop
        and turn from the library; rivers are solved live in your browser. Colours: <span style={{ color: 'var(--act-raise)' }}>red bets and raises</span> (darker for bigger),{' '}
        <span style={{ color: 'var(--act-call)' }}>green checks and calls</span>,{' '}
        <span style={{ color: 'var(--act-fold)' }}>blue folds</span>.
      </p>
      <PostflopBrowser />
    </div>
  )
}
