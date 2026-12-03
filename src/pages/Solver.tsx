import { Panel } from '../ui/lesson'

export function Solver() {
  return (
    <div className="page page-narrow">
      <h1>Solver</h1>
      <p className="muted">
        The solver is not built yet. The engine is being tested on this project’s hardware first, so that the design is
        based on measured solve times and memory use.
      </p>

      <Panel title="What it will do" tag={<span className="tag tag-warn">Planned</span>}>
        <ul style={{ marginTop: 0 }}>
          <li>
            <strong>Library browser:</strong> click through the preflop action, pick a board, and see each player’s
            strategy on the 13×13 grid with EV and equity for every hand.
          </li>
          <li>
            <strong>Flop reports:</strong> how a strategy changes across board textures, with a link from any board
            into a drill.
          </li>
          <li>
            <strong>Live solving in the browser:</strong> turn and river spots with your own ranges and bet sizes, and
            small flop trees on desktop.
          </li>
          <li>
            <strong>Stated assumptions:</strong> every solution shows its ranges, bet sizes, stack depth and accuracy.
          </li>
        </ul>
      </Panel>

      <Panel title="How it is being built">
        <ul style={{ marginTop: 0, marginBottom: 0 }}>
          <li>Postflop spots are solved offline with an open-source engine and stored as compact files.</li>
          <li>Rivers are re-solved in your browser when you reach them, which keeps the library small.</li>
          <li>Preflop ranges are generated for this site, because no open set of solved ranges may be redistributed.</li>
          <li>The game covered first is 6-max cash at 100 big blinds, heads-up after the flop.</li>
        </ul>
      </Panel>
    </div>
  )
}
