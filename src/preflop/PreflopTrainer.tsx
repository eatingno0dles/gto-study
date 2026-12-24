import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PreflopSetup } from '../practice/setup'
import { pick } from '../poker/cards'
import { HAND_CLASSES, classCombos } from '../poker/range'
import { NextBar, Stat } from '../ui/controls'
import { Panel } from '../ui/lesson'
import {
  actionColours,
  actionLabel,
  actionVerb,
  fmtBb,
  rangeAt,
  stepsOf,
  type PreflopSolution,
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
} from './trainer'
import { drillSpots, loadRecords, saveRecords, usePreflopSolution, type Records } from './drill'

const RECENT = 20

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

/** Loading, or why the solution cannot be used; null once it is ready. */
export function SolutionStatus({ state }: { state: ReturnType<typeof usePreflopSolution> }) {
  if (!state) return <p className="muted">Loading…</p>
  if (state.error === 'not-generated')
    return (
      <Panel title="Waiting for solved ranges" tag={<span className="tag tag-warn">In progress</span>}>
        <p style={{ margin: 0 }}>
          The preflop trainer drills you on solved ranges, which are being generated now. It opens here as soon as the file is
          published.
        </p>
      </Panel>
    )
  if (state.error)
    return (
      <Panel title="This solution could not be loaded">
        <p className="bad" style={{ margin: 0 }}>
          {state.error}
        </p>
      </Panel>
    )
  return null
}

/** The running preflop drill (the Practice hub shows its settings). */
export function PreflopDrill({ setup }: { setup: PreflopSetup }) {
  const state = usePreflopSolution(setup.solution)
  if (!state?.data) return <SolutionStatus state={state} />
  return <Trainer key={setup.solution} sol={state.data} setup={setup} />
}

function Trainer({ sol, setup }: { sol: PreflopSolution; setup: PreflopSetup }) {
  const allSpots = useMemo(() => listSpots(sol), [sol])
  const spots = useMemo(() => drillSpots(allSpots, setup), [allSpots, setup])
  const skipObvious = setup.skipObvious
  const [records, setRecords] = useState<Records>(loadRecords)
  const [q, setQ] = useState<Question | null>(null)
  const [answer, setAnswer] = useState<Answer | null>(null)
  const [queue, setQueue] = useState<{ q: Question; due: number }[]>([])
  const [count, setCount] = useState(0)
  const [session, setSession] = useState({ n: 0, good: 0, misses: 0, evLoss: 0, evN: 0 })

  const [empty, setEmpty] = useState(false)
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
      setEmpty(true)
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
    setEmpty(true)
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

  // The first hand is dealt as soon as the drill opens.
  const dealt = useRef(false)
  useEffect(() => {
    if (dealt.current) return
    dealt.current = true
    next()
  }, [next])

  if (!q)
    return empty ? (
      <Panel title="No hands to deal">
        <p style={{ margin: 0 }}>No spot in this solution matches these settings. Change the drill and pick more spots or positions.</p>
      </Panel>
    ) : (
      <p className="muted">Dealing…</p>
    )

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

        {answer ? (
          <NextBar>
            <button className="btn btn-primary" autoFocus onClick={next}>
              Next hand
            </button>
            <a className="btn btn-ghost" href={`#/solver?${new URLSearchParams({ s: sol.id, l: q.spot.key }).toString()}`}>
              Open in solver
            </a>
          </NextBar>
        ) : (
          <div className="btn-row act-bar">
            {node.actions.map((a, i) => (
              <button key={a.id} className="btn act-btn" style={{ borderColor: colours[i] }} onClick={() => answerWith(i)}>
                <span className="q-key">{i + 1}</span> {actionLabel(a, node)}
              </button>
            ))}
          </div>
        )}

        {answer && <Feedback sol={sol} q={q} answer={answer} />}
      </Panel>
    </>
  )
}

function Feedback({ sol, q, answer }: { sol: PreflopSolution; q: Question; answer: Answer }) {
  const node = sol.nodes[q.spot.key]
  const g = answer.graded
  const info = GRADE_INFO[g.grade]
  const colours = actionColours(node)
  const row = node.strategy[q.hand]
  const reach = rangeAt(sol, q.spot.key, node.actor)
  const order = node.actions.map((_, i) => i).reverse()
  const bestIdx = row.indexOf(Math.max(...row))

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
        You chose <strong>{actionLabel(node.actions[answer.action], node).toLowerCase()}</strong>. With {HAND_CLASSES[q.hand].name} here the solution plays{' '}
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
