import { moduleStatus, useProgress } from '../lib/progress'
import { useReview } from '../lib/reviewStore'
import { Link } from '../lib/router'
import { MODULES, READY_IDS } from '../study/curriculum'

export function Home() {
  const progress = useProgress()
  const ready = MODULES.filter((m) => m.Lesson)
  const passed = ready.filter((m) => ['passed', 'mastered'].includes(moduleStatus(progress, READY_IDS, m.id)))
  const next = ready.find((m) => moduleStatus(progress, READY_IDS, m.id) === 'open') ?? ready[0]
  const started = passed.length > 0
  const review = useReview()

  return (
    <div className="page">
      <div className="hero">
        <h1>Learn game-theory poker from the ground up</h1>
        <p>
          A study course, a practice trainer and a solver for No-Limit Hold’em. Everything runs in your browser and your
          progress stays on this device.
        </p>
        <div className="btn-row" style={{ marginTop: 16 }}>
          <Link to={`/study/${next.id}`} className="btn btn-primary">
            {started ? `Continue: Module ${next.number}` : 'Start with Module 0'}
          </Link>
          {review.topics.length > 0 && (
            <Link to="/study/review" className="btn">
              {review.due ? `Review · ${review.due} due` : 'Review'}
            </Link>
          )}
          <Link to="/study" className="btn">
            See the whole course
          </Link>
        </div>
        {started && (
          <p className="small" style={{ marginTop: 14 }}>
            {passed.length} of {ready.length} available modules passed.
          </p>
        )}
      </div>

      <div className="cards-3">
        <Link to="/study" className="panel pillar">
          <span className="tag tag-good">Available</span>
          <h3>Study</h3>
          <p>
            Fifteen modules, from the rules and pot odds through solved preflop ranges, flop, turn and river play, to
            exploiting real opponents and tournament ICM. Each ends with a quiz that unlocks the next.
          </p>
        </Link>
        <Link to="/practice" className="panel pillar">
          <span className="tag tag-good">Available</span>
          <h3>Practice</h3>
          <p>
            Trainers that deal you hands in real solved spots, preflop and postflop. “Work it out” takes a hand one number
            at a time (their range, your equity, the price, the EV) so you see why each decision is right.
          </p>
        </Link>
        <Link to="/solver" className="panel pillar">
          <span className="tag tag-good">Available</span>
          <h3>Solver</h3>
          <p>
            Click through solved 6-max 100bb preflop ranges and pre-solved flops and turns, with rivers solved live in
            your browser. Or build your own spot with your own ranges, board and bet sizes.
          </p>
        </Link>
      </div>
    </div>
  )
}
