import { Link } from '../lib/router'
import { PreflopTrainer } from '../preflop/PreflopTrainer'
import { Panel } from '../ui/lesson'

export function Practice() {
  return (
    <div className="page">
      <h1>Practice</h1>
      <p className="muted" style={{ maxWidth: 720 }}>
        You are dealt a hand in a real spot and choose an action. Every answer is checked against the solved strategy,
        hands you miss come back a few questions later, and spots you miss more often come up more.
      </p>

      <h2 style={{ margin: '22px 0 12px' }}>Preflop trainer</h2>
      <PreflopTrainer />

      <div className="grid-2" style={{ marginTop: 24 }}>
        <Panel title="Postflop trainer" tag={<span className="tag tag-warn">Planned</span>}>
          <ul style={{ marginTop: 0, marginBottom: 0 }}>
            <li>Single decisions, one street, or a full hand from the flop to the river.</li>
            <li>Grading by EV lost, with a short reason for each answer.</li>
            <li>Fresh boards for each review, so you learn the pattern rather than the answer.</li>
          </ul>
        </Panel>
        <Panel title="Practice in the course">
          <p style={{ marginTop: 0 }}>
            Every study module has unlimited practice questions, playable toy games and a ten-question quiz.
          </p>
          <Link to="/study" className="btn">
            Go to the course
          </Link>
        </Panel>
      </div>
    </div>
  )
}
