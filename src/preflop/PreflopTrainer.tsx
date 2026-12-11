import { useCallback, useEffect, useMemo, useState } from 'react'
import { pick } from '../poker/cards'
import { HAND_CLASSES, classCombos } from '../poker/range'
import { Segmented, Stat } from '../ui/controls'
import { Panel } from '../ui/lesson'
import {
  SOLUTIONS,
  actionColours,
  actionLabel,
  actionVerb,
  fmtBb,
  loadSolution,
  rangeAt,
  stepsOf,
  type PreflopSolution,
  type SpotType,
} from './data'
import { explain } from './explain'
import { PreflopTable } from './PreflopTable'
import { StrategyGrid } from './StrategyGrid'
import {
  EV_BANDS,
  GRADE_INFO,
  SPOT_LABEL,
  dealHand,
  describeSpot,
  gradeAnswer,
  isMiss,
  listSpots,
  pickSpot,
  type Graded,
  type Spot,
  type SpotRecord,
} from './trainer'

// ---------- Saved results (this browser only) ----------

const KEY = 'gto-study/preflop-trainer/v1'
type Records = Record<string, Record<string, SpotRecord>>

function loadRecords(): Records {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Records
  } catch {
    return {}
  }
}
function saveRecords(r: Records) {
  try {
    localStorage.setItem(KEY, JSON.stringify(r))
  } catch {
    // Unavailable storage: results last for this visit only.
  }
}

const RECENT = 20
const TYPES: SpotType[] = ['open', 'vsOpen', 'vs3bet', 'vs4bet']

interface Question {
  spot: Spot
  hand: number
  cards: [number, number]
  /** Set when this question is a re-ask of an earlier miss. */
  review?: boolean
}

interface Answer {
  action: number
  graded: Graded
}

export function PreflopTrainer() {
  const [solutionId, setSolutionId] = useState(SOLUTIONS[0].id)
  const [state, setState] = useState<{ id: string; data?: PreflopSolution; error?: string } | null>(null)

  useEffect(() => {
    let live = true
    loadSolution(solutionId).then(
      (data) => live && setState({ id: solutionId, data }),
      (e: Error) => live && setState({ id: solutionId, error: e.message }),
    )
    return () => {
      live = false
    }
  }, [solutionId])

  return (
    <div className="stack" style={{ gap: 14 }}>
      <Segmented
        label="Solution"
        value={solutionId}
        onChange={setSolutionId}
        options={SOLUTIONS.map((s) => ({ value: s.id, label: s.label }))}
      />
      {!state || state.id !== solutionId ? (
        <p className="muted">Loading…</p>
      ) : state.error === 'not-generated' ? (
        <Panel title="Waiting for solved ranges" tag={<span className="tag tag-warn">In progress</span>}>
          <p style={{ margin: 0 }}>
            The preflop trainer drills you on solved ranges, which are being generated now. It opens here as soon as the
            file is published.
          </p>
        </Panel>
      ) : state.error ? (
        <Panel title="This solution could not be loaded">
          <p className="bad" style={{ margin: 0 }}>
            {state.error}
          </p>
        </Panel>
      ) : (
        <Trainer key={solutionId} sol={state.data!} />
      )}
    </div>
  )
}

function Trainer({ sol }: { sol: PreflopSolution }) {
  const allSpots = useMemo(() => listSpots(sol), [sol])
  const [types, setTypes] = useState<SpotType[]>(['open', 'vsOpen'])
  const [heroes, setHeroes] = useState<string[]>([])
  const [skipObvious, setSkipObvious] = useState(true)
  const [records, setRecords] = useState<Records>(loadRecords)
  const [q, setQ] = useState<Question | null>(null)
  const [answer, setAnswer] = useState<Answer | null>(null)
  const [queue, setQueue] = useState<{ q: Question; due: number }[]>([])
  const [count, setCount] = useState(0)
  const [session, setSession] = useState({ n: 0, good: 0, misses: 0, evLoss: 0, evN: 0 })

  const spots = allSpots.filter((s) => types.includes(s.type) && (heroes.length === 0 || heroes.includes(s.hero)))
  const solRecords = useMemo(() => records[sol.id] ?? {}, [records, sol.id])

  const next = useCallback(() => {
    setAnswer(null)
    const n = count + 1
    setCount(n)
    // A missed hand comes back a few questions later.
    const due = queue.find((x) => x.due <= n)
    if (due) {
      setQueue(queue.filter((x) => x !== due))
      setQ({ ...due.q, review: true })
      return
    }
    if (!spots.length) {
      setQ(null)
      return
    }
    for (let tries = 0; tries < 20; tries++) {
      const spot = pickSpot(spots, solRecords, Math.random)
      const hand = dealHand(sol, spot.key, Math.random, skipObvious)
      if (hand === null) continue
      const combos = classCombos(HAND_CLASSES[hand])
      setQ({ spot, hand, cards: pick(combos) })
      return
    }
    setQ(null)
  }, [count, queue, spots, solRecords, sol, skipObvious])

  const answerWith = useCallback(
    (action: number) => {
      if (!q || answer) return
      const node = sol.nodes[q.spot.key]
      const graded = gradeAnswer(node, q.hand, action)
      setAnswer({ action, graded })
      const miss = isMiss(graded.grade)
      if (miss && !q.review) setQueue((x) => [...x, { q, due: count + 3 + Math.floor(Math.random() * 4) }])
      setSession((s) => ({
        n: s.n + 1,
        good: s.good + (graded.grade === 'best' || graded.grade === 'correct' ? 1 : 0),
        misses: s.misses + (miss ? 1 : 0),
        evLoss: s.evLoss + (graded.evLoss ?? 0),
        evN: s.evN + (graded.evLoss !== undefined ? 1 : 0),
      }))
      const prev = solRecords[q.spot.key]?.recent ?? []
      const nextRecords: Records = {
        ...records,
        [sol.id]: { ...solRecords, [q.spot.key]: { recent: [miss ? 0 : 1, ...prev].slice(0, RECENT) } },
      }
      setRecords(nextRecords)
      saveRecords(nextRecords)
    },
    [q, answer, sol, count, records, solRecords],
  )

  // Keyboard: number keys answer, Space or Enter moves on.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return
      if (!q) return
      if (!answer) {
        const n = Number(e.key)
        const node = sol.nodes[q.spot.key]
        if (n >= 1 && n <= node.actions.length) answerWith(n - 1)
      } else if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault()
        next()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [q, answer, sol, answerWith, next])

  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v])
  const heroOptions = [...new Set(allSpots.filter((s) => types.includes(s.type)).map((s) => s.hero))]

  if (!q) {
    return (
      <>
        <Panel title="Set up a drill">
          <div className="stack">
            <div>
              <div className="muted small" style={{ marginBottom: 4 }}>
                Spots
              </div>
              <div className="btn-row">
                {TYPES.map((t) => (
                  <button
                    key={t}
                    className={`chip${types.includes(t) ? ' on' : ''}`}
                    aria-pressed={types.includes(t)}
                    onClick={() => setTypes(toggle(types, t))}
                  >
                    {SPOT_LABEL[t]}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <div className="muted small" style={{ marginBottom: 4 }}>
                Your position (none selected = all)
              </div>
              <div className="btn-row">
                {heroOptions.map((p) => (
                  <button
                    key={p}
                    className={`chip${heroes.includes(p) ? ' on' : ''}`}
                    aria-pressed={heroes.includes(p)}
                    onClick={() => setHeroes(toggle(heroes, p))}
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>
            <label className="btn-row small" style={{ cursor: 'pointer' }}>
              <input type="checkbox" checked={skipObvious} onChange={(e) => setSkipObvious(e.target.checked)} />
              <span>Skip obvious folds (hands that fold and are surrounded by folds on the grid)</span>
            </label>
            <div className="btn-row">
              <button className="btn btn-primary" disabled={!spots.length} onClick={next}>
                Start · {spots.length} spot{spots.length === 1 ? '' : 's'}
              </button>
              <span className="muted small">Keys: 1–4 to answer, Space for the next hand.</span>
            </div>
          </div>
        </Panel>
        <SpotTable sol={sol} spots={allSpots} records={solRecords} />
      </>
    )
  }

  const node = sol.nodes[q.spot.key]
  const steps = stepsOf(sol, q.spot.key)
  const action = steps.filter((st) => st.action.kind !== 'fold')
  const colours = actionColours(node)

  return (
    <>
      <div className="stats">
        <Stat label="Hands" value={session.n} />
        <Stat label="Best or correct" value={session.n ? `${Math.round((session.good / session.n) * 100)}%` : '–'} />
        <Stat label="Misses" value={session.misses} tone={session.misses ? 'bad' : undefined} />
        {session.evN > 0 && <Stat label="EV lost per hand" value={`${(session.evLoss / session.evN).toFixed(3)}bb`} />}
      </div>

      <Panel
        title={describeSpot(q.spot)}
        tag={<span className={`tag${q.review ? ' tag-warn' : ''}`}>{q.review ? 'Review of a miss' : SPOT_LABEL[q.spot.type]}</span>}
      >
        <PreflopTable
          sol={sol}
          lineKey={q.spot.key}
          bottom={q.spot.hero}
          cards={q.cards}
          chosen={answer ? node.actions[answer.action] : undefined}
        />
        <p className="trainer-story">
          <span>
            You hold <strong>{HAND_CLASSES[q.hand].name}</strong> in the {q.spot.hero}.{' '}
          </span>
          {action.length === 0
            ? 'Everyone before you has folded.'
            : action.map((st, i) => (
                <span key={i}>
                  {i > 0 ? ', ' : ''}
                  {st.node.actor} {actionVerb(st.action, st.node)}
                </span>
              ))}
          {action.length > 0 ? '. ' : ''}
          <span className="muted">
            Pot {fmtBb(node.potBb)}
            {node.toCallBb > 0 ? ` · ${fmtBb(node.toCallBb)} to call` : ''}
          </span>
        </p>

        <div className="btn-row" style={{ marginTop: 14 }}>
          {node.actions.map((a, i) => {
            const chosen = answer?.action === i
            const freq = node.strategy[q.hand][i]
            return (
              <button
                key={a.id}
                className={`btn act-btn${chosen ? ' chosen' : ''}`}
                style={{ borderColor: colours[i] }}
                disabled={!!answer}
                onClick={() => answerWith(i)}
              >
                <span className="q-key">{i + 1}</span> {actionLabel(a, node)}
                {answer && <span className="num muted"> · {Math.round(freq * 100)}%</span>}
              </button>
            )
          })}
        </div>

        {answer && <Feedback sol={sol} q={q} answer={answer} onNext={next} />}
      </Panel>

      <div className="btn-row">
        <button className="btn btn-ghost btn-sm" onClick={() => setQ(null)}>
          ← Change drill
        </button>
      </div>
    </>
  )
}

function Feedback({ sol, q, answer, onNext }: { sol: PreflopSolution; q: Question; answer: Answer; onNext: () => void }) {
  const node = sol.nodes[q.spot.key]
  const g = answer.graded
  const info = GRADE_INFO[g.grade]
  const colours = actionColours(node)
  const row = node.strategy[q.hand]
  const reach = rangeAt(sol, q.spot.key, node.actor)
  const order = node.actions.map((_, i) => i).reverse()
  const bestIdx = row.indexOf(Math.max(...row))
  const solverLink = `#/solver?${new URLSearchParams({ s: sol.id, l: q.spot.key }).toString()}`

  return (
    <div className={`q-feedback ${info.tone === 'good' ? 'ok' : 'no'}`} style={{ marginTop: 14 }}>
      <div className={`q-verdict ${info.tone}`}>
        {info.label}
        <span className="muted" style={{ fontWeight: 500 }}>
          {' '}
          · the solution takes this action {Math.round(g.freq * 100)}% of the time
          {g.evLoss !== undefined ? ` · EV lost ${g.evLoss.toFixed(3)}bb` : ''}
        </span>
      </div>
      <p style={{ margin: '6px 0 10px' }}>
        With {HAND_CLASSES[q.hand].name} here the solution plays{' '}
        {node.actions
          .map((a, i) => ({ a, f: row[i] }))
          .filter((x) => x.f > 0.005)
          .map((x) => `${actionLabel(x.a, node).toLowerCase()} ${Math.round(x.f * 100)}%`)
          .join(', ')}
        .{' '}
        {g.grade !== 'best' && row[bestIdx] > 0.5 ? `Its main play is ${actionLabel(node.actions[bestIdx], node).toLowerCase()}.` : ''}
      </p>
      <Why sol={sol} q={q} chosen={answer.action} />
      <div className="grid-2" style={{ alignItems: 'start', marginTop: 12 }}>
        <StrategyGrid
          strategy={node.strategy}
          colours={colours}
          order={order}
          reach={reach}
          rangeHeight
          selected={q.hand}
          label={`${node.actor} strategy`}
        />
        <div className="stack small">
          <p className="muted" style={{ margin: 0 }}>
            {g.basis === 'ev'
              ? `Graded by EV lost against the best action: up to ${EV_BANDS.correct}bb is correct, up to ${EV_BANDS.inaccuracy}bb an inaccuracy, up to ${EV_BANDS.mistake}bb a mistake, more is a blunder.`
              : 'This solution has no per-action EVs, so answers are graded by how often the solution takes the action: its most frequent action is best, 20% or more is correct, 3% or more an inaccuracy, less is wrong.'}
          </p>
          {isMiss(g.grade) && !q.review && <p style={{ margin: 0 }}>This hand will come back in a few questions.</p>}
          <div className="btn-row">
            <button className="btn btn-primary" autoFocus onClick={onNext}>
              Next hand
            </button>
            <a className="btn btn-ghost" href={solverLink}>
              Open in solver
            </a>
          </div>
        </div>
      </div>
    </div>
  )
}

function Why({ sol, q, chosen }: { sol: PreflopSolution; q: Question; chosen: number }) {
  const e = useMemo(() => explain(sol, q.spot.key, q.hand, q.cards), [sol, q])
  const node = sol.nodes[q.spot.key]
  const colours = actionColours(node)
  const hasEv = e.actions.some((a) => a.ev !== undefined)
  return (
    <div className="why">
      <div className="why-title">Why</div>
      <ul>
        {e.points.map((p, i) => (
          <li key={i}>{p}</li>
        ))}
      </ul>
      <div className="table-scroll">
        <table className="data why-table">
          <thead>
            <tr>
              <th>Action</th>
              <th>Solution plays it</th>
              {hasEv && <th>EV vs folding</th>}
              <th>Everyone folds</th>
            </tr>
          </thead>
          <tbody>
            {e.actions.map((a) => (
              <tr key={a.index} className={a.index === chosen ? 'hl' : undefined}>
                <td>
                  <span className="swatch" style={{ background: colours[a.index] }} /> {a.label}
                  {a.index === chosen ? ' (your answer)' : ''}
                </td>
                <td>{Math.round(a.freq * 100)}%</td>
                {hasEv && <td className={a.index === e.bestIndex ? 'good' : undefined}>{a.ev === undefined ? '–' : `${a.ev >= 0 ? '+' : '−'}${Math.abs(a.ev).toFixed(2)}bb`}</td>}
                <td>{a.allFold === undefined ? '–' : `${Math.round(a.allFold * 100)}%`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {e.neighbours.length > 0 && (
        <p className="small muted" style={{ margin: '8px 0 0' }}>
          Nearby hands: {e.neighbours.map((n) => `${n.hand} ${n.text}`).join(' · ')}
        </p>
      )}
    </div>
  )
}

function SpotTable({ sol, spots, records }: { sol: PreflopSolution; spots: Spot[]; records: Record<string, SpotRecord> }) {
  const rows = spots
    .map((s) => ({ s, r: records[s.key] }))
    .filter((x) => x.r && x.r.recent.length > 0)
    .map((x) => ({ ...x, acc: x.r!.recent.filter((v) => v === 1).length / x.r!.recent.length }))
    .sort((a, b) => a.acc - b.acc)
  if (!rows.length) return null
  return (
    <Panel title="Your spots, weakest first" tag={<span className="tag">Last {RECENT} answers per spot</span>}>
      <div className="table-scroll">
        <table className="data">
          <thead>
            <tr>
              <th>Spot</th>
              <th>Answers</th>
              <th>Without a miss</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 12).map(({ s, r, acc }) => (
              <tr key={s.key}>
                <td>{describeSpot(s)}</td>
                <td>{r!.recent.length}</td>
                <td className={acc < 0.7 ? 'bad' : acc < 0.9 ? 'warn' : 'good'}>{Math.round(acc * 100)}%</td>
                <td>
                  <a href={`#/solver?${new URLSearchParams({ s: sol.id, l: s.key }).toString()}`}>Study</a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small" style={{ marginBottom: 0 }}>
        Spots with more misses come up more often in drills.
      </p>
    </Panel>
  )
}
