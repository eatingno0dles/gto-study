import { moduleStatus, useProgress } from '../lib/progress'
import { Link } from '../lib/router'
import { MODULES, READY_IDS } from '../study/curriculum'

export function Home() {
  const progress = useProgress()
  const ready = MODULES.filter((m) => m.Lesson)
  const passed = ready.filter((m) => ['passed', 'mastered'].includes(moduleStatus(progress, READY_IDS, m.id)))
  const next = ready.find((m) => moduleStatus(progress, READY_IDS, m.id) === 'open') ?? ready[0]
  const started = passed.length > 0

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
            Eight modules are ready: seven foundations (rules, pot odds, ranges, what GTO means, toy games, defence
            frequencies and equity realization) and preflop strategy taught from solved ranges. Each ends with a quiz
            that unlocks the next.
          </p>
        </Link>
        <Link to="/practice" className="panel pillar">
          <span className="tag tag-good">Preflop ready</span>
          <h3>Practice</h3>
          <p>
            A preflop trainer that deals you hands in real spots, grades each answer by the EV it loses against the
            solved strategy and brings back the hands you miss. Postflop drills come next.
          </p>
        </Link>
        <Link to="/solver" className="panel pillar">
          <span className="tag tag-good">Preflop ready</span>
          <h3>Solver</h3>
          <p>
            Click through solved 6-max 100bb preflop ranges, with and without rake, on a strategy grid with the EV of
            every action for every hand. Postflop spots and live turn and river solving come next.
          </p>
        </Link>
      </div>
    </div>
  )
}
