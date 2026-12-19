import { useState } from 'react'
import { recordReview, useReview } from '../lib/reviewStore'
import { Link } from '../lib/router'
import { QuestionCard } from '../quiz/QuestionCard'
import type { Question } from '../quiz/types'
import { INTERVALS, daysBetween, dueAt, pickSession, upcoming, whenText, type ReviewStore, type Topic } from '../study/review'
import { topicById, type TopicInfo } from '../study/topics'
import { Panel } from '../ui/lesson'

/** Questions in one review session. */
const SESSION_SIZE = 10

interface Item {
  topic: TopicInfo
  question: Question
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export function Review() {
  const { topics, store, now, due } = useReview()
  const [items, setItems] = useState<Item[] | null>(null)
  const [results, setResults] = useState<boolean[]>([])
  const [shown, setShown] = useState(0)
  const [done, setDone] = useState(false)
  const [run, setRun] = useState(0)

  const start = () => {
    const picked = pickSession(topics, store, Date.now(), SESSION_SIZE)
    setItems(
      picked.map((t) => {
        const topic = topicById(t.id)!
        return { topic, question: topic.generator(Math.random) }
      }),
    )
    setResults([])
    setShown(0)
    setDone(false)
    setRun((n) => n + 1)
    window.scrollTo({ top: 0 })
  }

  const head = (
    <>
      <div className="crumbs">
        <Link to="/study">Study</Link> / Review
      </div>
      <h1>Review</h1>
    </>
  )

  if (!topics.length) {
    return (
      <div className="page page-narrow">
        {head}
        <p className="muted">
          Review mixes questions from the modules you have passed. Pass the quiz at the end of a module and its questions
          start coming back here the next day.
        </p>
        <Link to="/study" className="btn btn-primary">
          Go to the course
        </Link>
      </div>
    )
  }

  if (items && done) {
    const score = results.filter(Boolean).length
    const missed = [...new Map(items.filter((_, i) => !results[i]).map((it) => [it.topic.id, it.topic])).values()]
    return (
      <div className="page page-narrow">
        {head}
        <Panel title="Session done" tag={<span className="tag">{plural(items.length, 'question')}</span>}>
          <div className="q-progress">
            {results.map((r, i) => (
              <span key={i} className={r ? 'ok' : 'no'} />
            ))}
          </div>
          <h3 className={score === items.length ? 'good' : score >= items.length * 0.7 ? '' : 'bad'} style={{ marginTop: 0 }}>
            {score} / {items.length} right
          </h3>
          {missed.length ? (
            <>
              <p style={{ marginBottom: 6 }}>Missed, so these come back tomorrow:</p>
              <ul className="review-missed">
                {missed.map((t) => (
                  <li key={t.id}>
                    {t.label} <span className="muted small">·</span>{' '}
                    <Link to={`/study/${t.module.id}`} className="small">
                      Module {t.module.number}: {t.module.title}
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p>Nothing missed. Each of these skills now waits longer before it comes back.</p>
          )}
          <div className="btn-row" style={{ marginTop: 12 }}>
            <button className="btn btn-primary" onClick={start}>
              Another session
            </button>
            <Link to="/study" className="btn">
              Back to the course
            </Link>
          </div>
        </Panel>
        <Schedule topics={topics} store={store} now={now} />
      </div>
    )
  }

  if (items) {
    const item = items[shown]
    const answered = results.length > shown
    const last = shown === items.length - 1
    return (
      <div className="page page-narrow">
        {head}
        <Panel title="Review" tag={<span className="tag">Question {shown + 1} of {items.length}</span>}>
          <div className="q-progress">
            {items.map((_, i) => (
              <span key={i} className={i < results.length ? (results[i] ? 'ok' : 'no') : i === shown ? 'now' : ''} />
            ))}
          </div>
          <QuestionCard
            key={`${run}-${shown}`}
            question={item.question}
            onResult={(ok) => {
              recordReview(item.topic.id, ok)
              setResults((r) => [...r, ok])
            }}
          />
          {answered && (
            <div className="btn-row" style={{ marginTop: 12, justifyContent: 'space-between' }}>
              <span className="small muted">
                {item.topic.label} · from{' '}
                <Link to={`/study/${item.topic.module.id}`}>
                  Module {item.topic.module.number}: {item.topic.module.title}
                </Link>
              </span>
              <button className="btn btn-primary" autoFocus onClick={() => (last ? setDone(true) : setShown(shown + 1))}>
                {last ? 'See the summary' : 'Next question'}
              </button>
            </div>
          )}
        </Panel>
      </div>
    )
  }

  const modules = new Set(topics.map((t) => t.moduleId)).size
  return (
    <div className="page page-narrow">
      {head}
      <p className="muted">
        Short sessions of questions mixed from every module you have passed. A skill you get right comes back after a longer
        gap each time ({INTERVALS.slice(0, -1).join(', ')}, then every {INTERVALS[INTERVALS.length - 1]} days); one you miss
        comes back tomorrow. Spacing reviews out and mixing topics feels harder than re-reading, and that is why it sticks.
      </p>
      <Panel title="Today" tag={<span className={due ? 'tag tag-accent' : 'tag'}>{due ? `${due} due` : 'Nothing due'}</span>}>
        <p style={{ marginTop: 0 }}>
          {due
            ? `${plural(due, 'skill')} ${due === 1 ? 'is' : 'are'} due for review, from ${plural(modules, 'passed module')}. A session asks ${SESSION_SIZE} questions: what is due first, then the skills you have seen least recently.`
            : `Nothing is due today. You can still review: a session takes the ${SESSION_SIZE} skills you have seen least recently.`}
        </p>
        <button className="btn btn-primary" onClick={start}>
          Start a review · {SESSION_SIZE} questions
        </button>
      </Panel>
      <Schedule topics={topics} store={store} now={now} />
    </div>
  )
}

/** What falls due when, and every skill's place in the schedule. */
function Schedule({ topics, store, now }: { topics: Topic[]; store: ReviewStore; now: number }) {
  const days = upcoming(topics, store, now)
  const rows = topics
    .map((t) => ({ t, info: topicById(t.id)!, s: store.topics[t.id], at: dueAt(t, store.topics[t.id]) }))
    .sort((a, b) => a.at - b.at || a.info.module.number - b.info.module.number)
  return (
    <Panel title="Coming up" tag={<span className="tag">{plural(topics.length, 'skill')}</span>}>
      <ul className="review-days">
        {days.map((d) => (
          <li key={d.days}>
            <strong>{d.days === 0 ? 'Due now' : whenText(d.days).replace(/^./, (c) => c.toUpperCase())}</strong>
            <span className="muted"> · {plural(d.count, 'skill')}</span>
          </li>
        ))}
      </ul>
      <details className="small" style={{ marginTop: 10 }}>
        <summary>Every skill</summary>
        <div className="table-scroll">
          <table className="data">
            <thead>
              <tr>
                <th>Skill</th>
                <th>Module</th>
                <th>Next</th>
                <th>Right</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ t, info, s, at }) => (
                <tr key={t.id}>
                  <td>{info.label}</td>
                  <td>{info.module.number}</td>
                  <td>{at <= now ? 'now' : whenText(daysBetween(now, at))}</td>
                  <td>{s ? `${s.right} / ${s.seen}` : '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </Panel>
  )
}

/** The review entry point on the Study index: what is due, and a way in. Hidden until a module is passed. */
export function ReviewBanner() {
  const { topics, store, now, due } = useReview()
  if (!topics.length) return null
  const next = upcoming(topics, store, now).find((d) => d.days > 0)
  return (
    <div className="callout callout-key review-banner">
      <div>
        <div className="callout-title">Review</div>
        <p>
          {due
            ? `${plural(due, 'skill')} due for review from the modules you have passed.`
            : `Nothing due for review today${next ? `; ${plural(next.count, 'skill')} ${next.count === 1 ? 'comes' : 'come'} back ${whenText(next.days)}` : ''}.`}
        </p>
      </div>
      <Link to="/study/review" className={`btn btn-sm${due ? ' btn-primary' : ''}`}>
        {due ? 'Review now' : 'Review anyway'}
      </Link>
    </div>
  )
}

