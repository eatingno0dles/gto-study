import { Link } from '../lib/router'
import { Panel } from '../ui/lesson'

export function Practice() {
  return (
    <div className="page page-narrow">
      <h1>Practice</h1>
      <p className="muted">
        The trainer is not built yet. It depends on a library of solved spots, which is the next piece of work after
        the foundation course.
      </p>

      <Panel title="What it will do" tag={<span className="tag tag-warn">Planned</span>}>
        <ul style={{ marginTop: 0 }}>
          <li>
            <strong>Three drill sizes:</strong> a single decision, one street, or a full hand from the flop to the
            river.
          </li>
          <li>
            <strong>Grading by EV lost,</strong> with a visible tolerance, so two actions that earn the same are both
            marked correct.
          </li>
          <li>
            <strong>A reason with every answer:</strong> which range has the advantage, where the threshold hand sits,
            and a link back to the lesson.
          </li>
          <li>
            <strong>Spaced review:</strong> spots you miss come back sooner, always with a fresh board and hand so you
            learn the pattern, not the answer.
          </li>
          <li>
            <strong>A weakness dashboard:</strong> EV lost per 100 decisions, broken down by street, position and pot
            type.
          </li>
        </ul>
      </Panel>

      <Panel title="What you can practise today">
        <p style={{ marginTop: 0 }}>
          Every study module has unlimited practice questions with fresh numbers, three playable games (rock-paper-scissors,
          the clairvoyance game and the AKQ game) and a ten-question quiz.
        </p>
        <Link to="/study" className="btn btn-primary">
          Go to the course
        </Link>
      </Panel>
    </div>
  )
}
