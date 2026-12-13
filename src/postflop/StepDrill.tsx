import { useCallback, useEffect, useRef, useState } from 'react'
import { GRADE_INFO } from '../preflop/trainer'
import { Stat } from '../ui/controls'
import { Panel } from '../ui/lesson'
import { CHIPS_PER_BB, handCards, handCount, type PfDecision, type PfFile } from './format'
import { actionLabel, fmtChips, pfColours, type PfState } from './game'
import { loadFlop, loadIndex, type PfIndex } from './load'
import { PostflopTable } from './PostflopTable'
import { comboIndex, decodeRiverTree, riverInputs, riverSettings } from './river'
import { describeRiverError, solveRiver } from './riverClient'
import { buildSteps, gradeStep, playToRiver, type Step, type WorkedSpot } from './steps'
import { dealHands, gradePf, weightedIndex, type PfGraded, type RiverSolve } from './trainer'
import { Story, cardText, holeOf, pct, rangesFor } from './trainerParts'

// "Work it out": a river decision taken apart into the numbers that decide it. You estimate each
// number, see the exact value and how it comes out, then make the decision with the working in
// front of you. Every number is exact on the river (see steps.ts).

interface Spot {
  f: PfFile
  index: PfIndex
  weights: [number[], number[]]
  hero: 0 | 1
  hands: [number, number]
  st: PfState & { node: PfDecision }
  work: WorkedSpot
}

type StepGrade = ReturnType<typeof gradeStep>
const STEP_INFO: Record<StepGrade, { label: string; tone: 'good' | 'warn' | 'bad' }> = {
  close: { label: 'Close', tone: 'good' },
  near: { label: 'In the right area', tone: 'warn' },
  off: { label: 'Off', tone: 'bad' },
}
const show = (s: Step, x: number) => (s.unit === '%' ? `${Math.round(x * 100)}%` : `${x < 0 ? '−' : ''}${Math.abs(x).toFixed(1)}bb`)

function solverFor(f: PfFile, index: PfIndex, weights: [number[], number[]], hands: [number, number], onProgress: (s: string) => void): RiverSolve {
  return async (s, card) => {
    if (Math.min(s.stacks[0], s.stacks[1]) <= 0) return { root: { tag: 3 }, info: null }
    onProgress('Solving the river in your browser…')
    const inp = riverInputs(f, s, weights, card)
    // Both real hands stay in the solve, even if their line was rare for their range.
    for (const p of [0, 1] as const) {
      const [a, b] = handCards(f, p, hands[p])
      const arr = p === 0 ? inp.oop : inp.ip
      arr[comboIndex(a, b)] = Math.max(arr[comboIndex(a, b)], 0.001)
    }
    const r = await solveRiver(inp, riverSettings(index), (pr) => onProgress(`Solving the river in your browser… ${pr.iterations} iterations`))
    return { root: decodeRiverTree(r.tree, r.hands, f), info: r.info }
  }
}

export function StepDrill({ spots, seats, onExit }: { spots: string[]; seats: ('oop' | 'ip')[]; onExit: () => void }) {
  const [spot, setSpot] = useState<Spot | null>(null)
  const [busy, setBusy] = useState<string | null>('Dealing…')
  const [error, setError] = useState<string | null>(null)
  const [at, setAt] = useState(0)
  const [given, setGiven] = useState<{ value: number; grade: StepGrade }[]>([])
  const [text, setText] = useState('')
  const [decision, setDecision] = useState<{ action: number; graded: PfGraded } | null>(null)
  const [session, setSession] = useState({ spots: 0, steps: 0, close: 0, decisions: 0, good: 0 })
  const started = useRef(false)

  const deal = useCallback(async () => {
    setError(null)
    setBusy('Dealing…')
    try {
      for (let tries = 0; tries < 12; tries++) {
        const keys = spots.flatMap((s) => seats.map((seat) => ({ spot: s, hero: (seat === 'oop' ? 0 : 1) as 0 | 1 })))
        const k = keys[Math.floor(Math.random() * keys.length)]
        const index = await loadIndex(k.spot)
        const rec = index.flops[weightedIndex(index.flops.map((x) => x.share), Math.random)]
        const [f, weights] = await Promise.all([loadFlop(k.spot, rec.file), rangesFor(index)])
        const hands = dealHands(f, weights, k.hero, Math.random)
        if (!hands) continue
        const st = await playToRiver(f, hands, k.hero, Math.random, solverFor(f, index, weights, hands, setBusy), { facing: true })
        if (!st) continue
        const work = buildSteps(f, st, k.hero, hands[k.hero], weights, [index.spot.oop, index.spot.ip])
        if (work.steps.length < 2) continue
        setSpot({ f, index, weights, hero: k.hero, hands, st, work })
        setAt(0)
        setGiven([])
        setText('')
        setDecision(null)
        setBusy(null)
        return
      }
      throw new Error('Could not reach a river decision. Try again, or add more spots.')
    } catch (e) {
      setBusy(null)
      setError(e instanceof Error && e.message.length > 20 ? e.message : describeRiverError(e))
    }
  }, [spots, seats])

  useEffect(() => {
    if (started.current) return
    started.current = true
    void deal()
  }, [deal])

  const submit = () => {
    if (!spot) return
    const step = spot.work.steps[at]
    const raw = Number(text.replace('−', '-').replace('%', '').replace(/bb$/i, '').trim())
    if (!text.trim() || !Number.isFinite(raw)) return
    const value = step.unit === '%' ? raw / 100 : raw
    const grade = gradeStep(step, value)
    setGiven((g) => [...g, { value, grade }])
    setSession((s) => ({ ...s, steps: s.steps + 1, close: s.close + (grade === 'close' ? 1 : 0) }))
  }

  const decide = (action: number) => {
    if (!spot || decision) return
    const graded = gradePf(spot.st.node, handCount(spot.f, spot.hero), spot.hands[spot.hero], action)
    setDecision({ action, graded })
    setSession((s) => ({
      ...s,
      spots: s.spots + 1,
      decisions: s.decisions + 1,
      good: s.good + (graded.grade === 'best' || graded.grade === 'correct' ? 1 : 0),
    }))
  }

  const stepsDone = spot ? given.length > at && at === spot.work.steps.length - 1 : false
  const deciding = spot ? at >= spot.work.steps.length : false

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || busy || !spot) return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return
      if (deciding && !decision) {
        const k = Number(e.key)
        if (k >= 1 && k <= spot.st.node.actions.length) decide(k - 1)
      } else if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault()
        if (decision) void deal()
        else if (given.length > at) setAt(at + 1)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  return (
    <>
      <div className="stats">
        <Stat label="Spots" value={session.spots} />
        <Stat label="Estimates close" value={session.steps ? pct(session.close / session.steps) : '–'} />
        <Stat label="Decisions best or correct" value={session.decisions ? pct(session.good / session.decisions) : '–'} />
      </div>
      {error && (
        <Panel title="Something went wrong">
          <p className="bad" style={{ marginTop: 0 }}>
            {error}
          </p>
          <button className="btn btn-sm" onClick={() => void deal()}>
            Deal a new spot
          </button>
        </Panel>
      )}
      {busy && (
        <p className="muted" role="status">
          {busy}
        </p>
      )}
      {spot && !busy && (
        <SpotView
          spot={spot}
          at={at}
          given={given}
          text={text}
          onText={setText}
          onSubmit={submit}
          onNextStep={() => {
            setAt(at + 1)
            setText('')
          }}
          stepsDone={stepsDone}
          decision={decision}
          onDecide={decide}
          onNext={() => void deal()}
        />
      )}
      <div className="btn-row">
        <button className="btn btn-ghost btn-sm" onClick={onExit}>
          ← Change drill
        </button>
      </div>
    </>
  )
}

function SpotView({
  spot,
  at,
  given,
  text,
  onText,
  onSubmit,
  onNextStep,
  stepsDone,
  decision,
  onDecide,
  onNext,
}: {
  spot: Spot
  at: number
  given: { value: number; grade: StepGrade }[]
  text: string
  onText: (t: string) => void
  onSubmit: () => void
  onNextStep: () => void
  stepsDone: boolean
  decision: { action: number; graded: PfGraded } | null
  onDecide: (a: number) => void
  onNext: () => void
}) {
  const { f, index, hero, hands, st, work } = spot
  const players: [string, string] = [index.spot.oop, index.spot.ip]
  const villain = (1 - hero) as 0 | 1
  const heroCards = holeOf(f, hero, hands[hero])
  const node = st.node
  const n = handCount(f, hero)
  const h = hands[hero]
  const potNow = st.pot + st.invested[0] + st.invested[1]
  const toCall = st.invested[villain] - st.invested[hero]
  const labels = node.actions.map((a) => actionLabel(a, st, hero))
  const colours = pfColours(node.actions)
  const shown: [number[] | null, number[] | null] = [null, null]
  shown[hero] = heroCards
  if (decision) shown[villain] = holeOf(f, villain, hands[villain])
  const deciding = at >= work.steps.length

  return (
    <Panel title={`${index.spot.label} · you are ${players[hero]}`} tag={<span className="tag">Work it out · river</span>}>
      <PostflopTable st={st} players={players} bottom={players[hero]} viewing={null} shown={shown} />
      <Story st={st} players={players} hero={hero} heroCards={heroCards}>
        <span className="muted">
          Pot {fmtChips(potNow)}
          {toCall > 0 ? ` · ${fmtChips(toCall)} to call` : ''}
        </span>
      </Story>

      <ol className="steps">
        {work.steps.map((s, i) =>
          i > at ? null : (
            <li key={i} className={`step${i === at && !given[i] ? ' current' : ''}`}>
              <p className="step-q">{s.question}</p>
              {given[i] ? (
                <div className={`step-result tone-${STEP_INFO[given[i].grade].tone}`}>
                  <div>
                    <strong>{STEP_INFO[given[i].grade].label}</strong>
                    <span className="muted">
                      {' '}
                      · you said {show(s, given[i].value)}, exact {show(s, s.answer)}
                    </span>
                  </div>
                  <ul>
                    {s.working.map((w, j) => (
                      <li key={j}>{w}</li>
                    ))}
                  </ul>
                  {i === at && (
                    <button className="btn btn-sm btn-primary" autoFocus onClick={onNextStep}>
                      {stepsDone ? 'Make your decision →' : 'Next step →'}
                    </button>
                  )}
                </div>
              ) : (
                <form
                  className="btn-row"
                  onSubmit={(e) => {
                    e.preventDefault()
                    onSubmit()
                  }}
                >
                  <input
                    className="field"
                    style={{ width: 110 }}
                    inputMode="decimal"
                    autoFocus
                    value={text}
                    onChange={(e) => onText(e.target.value)}
                    aria-label={s.question}
                  />
                  <span className="muted">{s.unit === '%' ? '%' : 'bb'}</span>
                  <button className="btn btn-sm btn-primary" type="submit" disabled={!text.trim()}>
                    Check
                  </button>
                </form>
              )}
            </li>
          ),
        )}
      </ol>

      {deciding && (
        <>
          <p className="step-q" style={{ marginTop: 14 }}>
            Your decision, with the working in front of you:
          </p>
          <div className="btn-row" style={{ justifyContent: 'center' }}>
            {node.actions.map((_, i) => (
              <button
                key={i}
                className={`btn act-btn${decision?.action === i ? ' chosen' : ''}`}
                style={{ borderColor: colours[i] }}
                disabled={!!decision}
                onClick={() => onDecide(i)}
              >
                <span className="q-key">{i + 1}</span> {labels[i]}
                {decision && <span className="num muted"> · {pct(decision.graded.mix[i])}</span>}
              </button>
            ))}
          </div>
        </>
      )}

      {decision && <DecisionFeedback spot={spot} labels={labels} decision={decision} n={n} h={h} onNext={onNext} />}
    </Panel>
  )
}

function DecisionFeedback({
  spot,
  labels,
  decision,
  n,
  h,
  onNext,
}: {
  spot: Spot
  labels: string[]
  decision: { action: number; graded: PfGraded }
  n: number
  h: number
  onNext: () => void
}) {
  const { st, work, index, hero, f, hands } = spot
  const node = st.node
  const g = decision.graded
  const info = GRADE_INFO[g.grade]
  const evs = node.actions.map((_, i) => node.actionEv![i * n + h] / CHIPS_PER_BB)
  const order = evs.map((_, i) => i).sort((a, b) => evs[b] - evs[a])
  const best = order[0]
  const close = order.length > 1 && evs[order[0]] - evs[order[1]] < 0.1
  const villain = (1 - hero) as 0 | 1
  const vCards = holeOf(f, villain, hands[villain])
  const mine = work.steps.find((s) => s.kind === 'evCall' || s.kind === 'evBet')
  const mineAction = work.facing ? node.actions.findIndex((a) => a.kind === 'call') : work.betAction
  const players = [index.spot.oop, index.spot.ip]
  return (
    <div className={`q-feedback ${info.tone === 'good' ? 'ok' : 'no'}`} style={{ marginTop: 14 }}>
      <div className={`q-verdict ${info.tone}`}>
        {info.label}
        <span className="muted" style={{ fontWeight: 500 }}>
          {' '}
          · the solution takes this action {pct(g.freq)} of the time with this hand
        </span>
      </div>
      <div className="table-scroll" style={{ marginTop: 8 }}>
        <table className="data">
          <thead>
            <tr>
              <th>Action</th>
              <th>Solver’s EV</th>
              <th>How often</th>
            </tr>
          </thead>
          <tbody>
            {order.map((i) => (
              <tr key={i} className={i === decision.action ? 'sel' : undefined}>
                <td>
                  {labels[i]}
                  {i === decision.action ? ' (you)' : ''}
                </td>
                <td className="num">{`${evs[i] < 0 ? '−' : '+'}${Math.abs(evs[i]).toFixed(2)}bb`}</td>
                <td className="num">{pct(g.mix[i])}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="why" style={{ marginTop: 10 }}>
        <div className="why-title">Why</div>
        <ul>
          <li>
            {labels[best]} earns the most: {evs[best] >= 0 ? '+' : '−'}
            {Math.abs(evs[best]).toFixed(2)}bb
            {decision.action !== best ? `, ${(evs[best] - evs[decision.action]).toFixed(2)}bb more than ${labels[decision.action].toLowerCase()}` : ''}. EVs count
            the chips you win from here minus the chips you put in from here, so folding is 0.
          </li>
          {close && (
            <li>
              The top two options are within 0.1bb of each other. When actions are worth the same, the solution can mix them, and either
              is fine.
            </li>
          )}
          {mine && mineAction !== undefined && mineAction >= 0 && (
            <li>
              Your working put {labels[mineAction].toLowerCase()} at {show(mine, mine.answer)}; the solver says {evs[mineAction] >= 0 ? '+' : '−'}
              {Math.abs(evs[mineAction]).toFixed(2)}bb.{' '}
              {Math.abs(mine.answer - evs[mineAction]) < 0.15
                ? 'The same: on the river the arithmetic is the whole story.'
                : 'The solver’s number is higher because it also plays well against raises.'}
            </li>
          )}
          <li>
            {players[villain]} held <strong>{vCards.map(cardText).join(' ')}</strong>. One hand does
            not decide whether a play was right: the range does.
          </li>
        </ul>
      </div>
      <div className="btn-row" style={{ marginTop: 10 }}>
        <button className="btn btn-primary" autoFocus onClick={onNext}>
          Next spot
        </button>
      </div>
    </div>
  )
}
