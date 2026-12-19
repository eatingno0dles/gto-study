import { moduleStatus, useProgress, type ModuleStatus } from '../lib/progress'
import { Link } from '../lib/router'
import { MODULES, READY_IDS } from '../study/curriculum'
import { ReviewBanner } from './Review'
import { TRACKS, type StudyModule, type Track } from '../study/types'

const STATUS_TAG: Record<ModuleStatus, { text: string; cls: string }> = {
  locked: { text: 'Locked', cls: 'tag' },
  open: { text: 'Ready', cls: 'tag tag-accent' },
  passed: { text: 'Passed', cls: 'tag tag-accent' },
  mastered: { text: 'Mastered', cls: 'tag tag-good' },
}

export function StudyIndex() {
  const progress = useProgress()
  return (
    <div className="page page-narrow">
      <h1>Study</h1>
      <p className="muted">
        Fifteen modules in three tracks. Each module ends with a ten-question quiz: pass it to unlock the next, and pass
        it again on another day to mark it mastered.
      </p>
      <ReviewBanner />
      {(Object.keys(TRACKS) as Track[]).map((t) => (
        <section className="track" key={t}>
          <div className="track-head">
            <h2>
              Track {t} · {TRACKS[t].name}
            </h2>
          </div>
          <p className="muted small" style={{ marginTop: -6 }}>
            {TRACKS[t].blurb}
          </p>
          <div className="module-list">
            {MODULES.filter((m) => m.track === t).map((m) => (
              <ModuleRow key={m.id} module={m} status={m.Lesson ? moduleStatus(progress, READY_IDS, m.id) : null} />
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}

function ModuleRow({ module: m, status }: { module: StudyModule; status: ModuleStatus | null }) {
  const body = (
    <>
      <div className="module-num">{m.number}</div>
      <div>
        <div className="module-title">{m.title}</div>
        <div className="module-sub">
          {m.summary} <span className="faint">· about {m.minutes} min</span>
        </div>
      </div>
      {status ? (
        <span className={STATUS_TAG[status].cls}>{STATUS_TAG[status].text}</span>
      ) : (
        <span className="tag">Not written yet</span>
      )}
    </>
  )
  if (!status) return <div className="module-row planned">{body}</div>
  if (status === 'locked') {
    return (
      <div className="module-row locked" title="Pass the previous module's quiz to unlock this one">
        {body}
      </div>
    )
  }
  return (
    <Link to={`/study/${m.id}`} className={`module-row ${status}`}>
      {body}
    </Link>
  )
}
