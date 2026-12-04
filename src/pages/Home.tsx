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
            Seven foundation modules are ready: rules, pot odds, ranges, what GTO means, toy games you can play, defence
            frequencies and equity realization. Each ends with a quiz that unlocks the next.
          </p>
        </Link>
        <Link to="/practice" className="panel pillar">
          <span className="tag tag-warn">In progress</span>
          <h3>Practice</h3>
          <p>
            A preflop trainer that deals you hands in real spots, grades each answer against the solved strategy and
            brings back the hands you miss. It opens when the solved ranges are published. Postflop drills come next.
          </p>
        </Link>
        <Link to="/solver" className="panel pillar">
          <span className="tag tag-warn">In progress</span>
          <h3>Solver</h3>
          <p>
            Click through solved 6-max preflop ranges on a strategy grid, hand by hand. The ranges are being generated
            now; postflop spots and live turn and river solving come after.
          </p>
        </Link>
      </div>
    </div>
  )
}
