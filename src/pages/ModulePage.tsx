import { moduleStatus, useProgress } from '../lib/progress'
import { Link } from '../lib/router'
import { MODULES, READY_IDS, moduleById } from '../study/curriculum'
import { TRACKS } from '../study/types'

export function ModulePage({ id }: { id: string }) {
  const progress = useProgress()
  const m = moduleById(id)

  if (!m || !m.Lesson) {
    return (
      <div className="page page-narrow">
        <h1>{m ? m.title : 'Module not found'}</h1>
        <p className="muted">{m ? 'This module has not been written yet.' : 'There is no module at this address.'}</p>
        <Link to="/study">Back to the course</Link>
      </div>
    )
  }

  const status = moduleStatus(progress, READY_IDS, m.id)
  const index = MODULES.indexOf(m)
  const prev = MODULES[index - 1]
  const next = MODULES[index + 1]

  if (status === 'locked') {
    return (
      <div className="page page-narrow">
        <div className="crumbs">
          <Link to="/study">Study</Link> / Module {m.number}
        </div>
        <h1>{m.title}</h1>
        <p className="muted">
          This module unlocks when you pass the quiz at the end of Module {prev.number}, “{prev.title}”.
        </p>
        <div className="btn-row">
          <Link to={`/study/${prev.id}`} className="btn btn-primary">
            Go to Module {prev.number}
          </Link>
          <Link to="/settings" className="btn">
            Unlock everything in Settings
          </Link>
        </div>
      </div>
    )
  }

  const Lesson = m.Lesson
  const nextOpen = next?.Lesson && moduleStatus(progress, READY_IDS, next.id) !== 'locked'
  return (
    <div className="page page-narrow">
      <div className="crumbs">
        <Link to="/study">Study</Link> / Track {m.track} · {TRACKS[m.track].name}
      </div>
      <div className="lesson-head">
        <h1>
          <span className="muted">{m.number}.</span> {m.title}
        </h1>
        <p>{m.summary}</p>
      </div>
      {/* Remount per module so widget state never leaks between lessons. */}
      <Lesson key={m.id} />
      <div className="lesson-nav">
        {prev ? (
          <Link to={`/study/${prev.id}`} className="btn btn-ghost">
            ← {prev.title}
          </Link>
        ) : (
          <span />
        )}
        {next?.Lesson ? (
          nextOpen ? (
            <Link to={`/study/${next.id}`} className="btn btn-primary">
              Next: {next.title} →
            </Link>
          ) : (
            <span className="muted small" style={{ alignSelf: 'center' }}>
              Pass the quiz above to unlock “{next.title}”
            </span>
          )
        ) : (
          <Link to="/study" className="btn">
            Back to the course
          </Link>
        )}
      </div>
    </div>
  )
}
