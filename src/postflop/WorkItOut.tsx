import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { decodeEquity } from '../poker/pushfold'
import { loadSolution, type PreflopSolution } from '../preflop/data'
import { StrategyGrid } from '../preflop/StrategyGrid'
import { GRADE_INFO } from '../preflop/trainer'
import { Stat } from '../ui/controls'
import { Panel } from '../ui/lesson'
import { comboEquitiesAsync } from './comboEquityClient'
import { hasEv, loadFlopEv, loadTurnEv } from './ev'
import { CHIPS_PER_BB, type PfDecision, type PfFile } from './format'
import { actionLabel, advance, fmtChips, initialState, lineTokens, pfColours, type PfState } from './game'
import { loadFlop, loadIndex, type PfFlopRecord, type PfIndex } from './load'
import { PostflopTable } from './PostflopTable'
import { decodeRiverTree, handRiverInputs, riverSettings } from './river'
import { cachedRiver, cancelPrefetches, describeRiverError, prefetchHandRivers, solveRiver, warmSolver } from './riverClient'
import { HAND_TYPES, HAND_TYPE_LABEL, type HandType } from './summary'
import { dealHands, deckDeal, handOutcome, readHand, shuffledDeck, weightedIndex, type RiverSolve } from './trainer'
import { cardText, holeOf, rangesFor } from './trainerParts'
import {
  KIND_LABEL,
  KIND_NOUN,
  againstPrice,
  bbText,
  errorWords,
  evText,
  flopStart,
  gradeEstimate,
  includeMask,
  lineWords,
  newMemo,
  pct,
  preflopItems,
  reviewDecision,
  walkOn,
  type Breakdown,
  type DecisionSpot,
  type Detail,
  type EstGrade,
  type FunnelRow,
  type Item,
  type Memo,
  type Policy,
  type PreflopInput,
  type Question,
  type Review,
  type WalkHand,
  type WalkHooks,
} from './walk'
import { calibration, evLost, realizeStats, recordDecision, recordEstimate, setDetail, useWalkProgress, walkProgress } from './walkStore'

// "Work it out": a whole hand, preflop to the end, as a guided walk. You estimate the numbers
// behind each decision (their range after each action, your equity, the price, fold equity), see
// their range narrow action by action, then decide and see the solver's EV of every action, with
// your action's EV split into where it comes from. Logic in walk.ts; progress in walkStore.ts.

const PREFLOP = '6max-100bb-nl'
const START_BB = 100

interface Picked {
  spot: string
  hero: 0 | 1
  index: PfIndex
  rec: PfFlopRecord
  f: PfFile
  weights: [number[], number[]]
  sol: PreflopSolution
  /** The flop has the solver's EVs (the EV sidecar). */
  ev: boolean
}

interface Dealt extends Picked {
  h: WalkHand
  pre: PreflopInput
  include: Uint8Array
}

interface Answer {
  value: number
  grade: EstGrade
}

interface Decision {
  action: number
  review: Review
  /** Every step: the more/less answer, given before the reveal. */
  sign: number | null
  /** The action the hand went on with, when it was not the one chosen ("Play on with the call"). */
  playedOn?: number
}

type WalkResult = { st: PfState; items: Item[]; spot: DecisionSpot | null }

let eqTable: Promise<Float32Array> | null = null
/** The 169 × 169 preflop equity table (module 14's data), loaded when first needed. */
const preflopEquity = () =>
  (eqTable ??= import('../study/data/pushfold-summary.json').then((m) => decodeEquity((m.default as { equity: string }).equity)))

/** Chooses a hand's spot, seat and flop, and loads the flop with its EVs. Flops with EVs are preferred. */
async function pick(spots: string[], seats: ('oop' | 'ip')[]): Promise<Picked> {
  const keys = spots.flatMap((spot) => seats.map((s) => ({ spot, hero: (s === 'oop' ? 0 : 1) as 0 | 1 })))
  const k = keys[Math.floor(Math.random() * keys.length)]
  const index = await loadIndex(k.spot)
  const withEv = index.flops.filter(hasEv)
  const pool = withEv.length ? withEv : index.flops
  const rec = pool[Math.max(0, weightedIndex(pool.map((x) => x.share || 1), Math.random))]
  const [f, weights, sol] = await Promise.all([loadFlop(k.spot, rec.file), rangesFor(index), loadSolution(index.spot.preflop || PREFLOP)])
  let ev = hasEv(rec)
  if (ev) await loadFlopEv(k.spot, rec.flop).catch(() => (ev = false))
  return { ...k, index, rec, f, weights, sol, ev }
}

const isBlocking = (it: Item) => it.kind === 'ask' || it.kind === 'decide'
/** Index of the first item at or after `from` that waits for you (a question or a decision), or the end. */
function nextStop(list: Item[], from: number) {
  for (let i = from; i < list.length; i++) if (isBlocking(list[i])) return i
  return list.length
}

const currentPolicy = (): Policy => {
  const p = walkProgress()
  return { detail: p.detail, priceStreak: p.priceStreak, learned: new Set(p.learned) }
}

export function WorkItOut({ spots, seats, onExit }: { spots: string[]; seats: ('oop' | 'ip')[]; onExit: () => void }) {
  const progress = useWalkProgress()
  const [dealt, setDealt] = useState<Dealt | null>(null)
  const [items, setItems] = useState<Item[]>([])
  const [answers, setAnswers] = useState<Record<number, Answer>>({})
  const [decisions, setDecisions] = useState<Record<number, Decision>>({})
  const [at, setAt] = useState(0)
  const [ended, setEnded] = useState<PfState | null>(null)
  const [busy, setBusy] = useState<string | null>('Dealing…')
  const [error, setError] = useState<string | null>(null)
  const [session, setSession] = useState({ hands: 0, est: 0, close: 0, decisions: 0, lost: 0 })
  const memo = useRef<Memo>(newMemo())
  const ahead = useRef<Promise<Picked> | null>(null)
  const pending = useRef<{ key: number; p: Promise<WalkResult> } | null>(null)
  const started = useRef(false)

  const hooksFor = useCallback((d: Dealt): WalkHooks => {
    const solve: RiverSolve = async (s, card) => {
      if (Math.min(s.stacks[0], s.stacks[1]) <= 0) return { root: { tag: 3 }, info: null }
      const inp = handRiverInputs(d.f, s, d.weights, card, d.h.hands)
      const settings = riverSettings(d.index)
      if (!cachedRiver(inp, settings)) setBusy('Solving the river in your browser…')
      const r = await solveRiver(inp, settings, (pr) => setBusy(`Solving the river in your browser… ${pr.iterations} iterations`))
      return { root: decodeRiverTree(r.tree, r.hands, d.f), info: r.info }
    }
    const v = (1 - d.hero) as 0 | 1
    const hole = holeOf(d.f, d.hero, d.h.hands[d.hero])
    return {
      solve,
      onTurn: async (card) => {
        if (d.ev) await loadTurnEv(d.spot, d.rec.flop, card).catch(() => {})
      },
      equities: (board) => comboEquitiesAsync(`${d.spot}/${d.rec.flop}/${v}`, hole, board, d.f.hands[v], d.include),
    }
  }, [])

  const show = useCallback((d: Dealt, res: WalkResult, base: Item[], from: number) => {
    const list = [...base, ...res.items]
    setItems(list)
    setAt(nextStop(list, from))
    setEnded(res.spot ? null : res.st)
    // While you work on a turn decision, solve the rivers this hand can reach.
    if (res.spot && res.spot.street === 'turn') prefetchHandRivers(d.f, res.spot.st, d.weights, d.h.hands, d.hero, d.h.deal, riverSettings(d.index), 'walk')
  }, [])

  const deal = useCallback(async () => {
    setError(null)
    setBusy('Dealing…')
    cancelPrefetches('walk')
    try {
      const p = await (ahead.current ?? pick(spots, seats))
      ahead.current = null
      const hands = dealHands(p.f, p.weights, p.hero, Math.random)
      if (!hands) throw new Error('Could not deal a hand on this flop. Try again.')
      const h: WalkHand = {
        f: p.f,
        weights: p.weights,
        hero: p.hero,
        hands,
        names: [p.index.spot.oop, p.index.spot.ip],
        deal: deckDeal(shuffledDeck(p.f, hands, Math.random)),
      }
      const pre: PreflopInput = { sol: p.sol, line: p.index.spot.line, spot: p.spot, eq: await preflopEquity() }
      const d: Dealt = { ...p, h, pre, include: includeMask(h) }
      memo.current = newMemo()
      const pol = currentPolicy()
      const pf = preflopItems(h, pre, pol, memo.current)
      const res = await walkOn(h, flopStart(h), pol, memo.current, Math.random, hooksFor(d))
      pending.current = null
      setDealt(d)
      setAnswers({})
      setDecisions({})
      show(d, res, pf, 0)
      setBusy(null)
      // Load the next hand's flop and EVs while this one is played, so "Next hand" is instant.
      const next = pick(spots, seats)
      next.catch(() => {})
      ahead.current = next
    } catch (e) {
      ahead.current = null
      setBusy(null)
      setError(e instanceof Error && e.message.length > 20 ? e.message : describeRiverError(e))
    }
  }, [spots, seats, hooksFor, show])

  useEffect(() => {
    if (started.current) return
    started.current = true
    warmSolver()
    void deal()
  }, [deal])
  useEffect(() => () => cancelPrefetches('walk'), [])

  const answer = (i: number, value: number) => {
    const it = items[i]
    if (it?.kind !== 'ask' || answers[i]) return
    const grade = gradeEstimate(it.q, value)
    setAnswers((a) => ({ ...a, [i]: { value, grade } }))
    recordEstimate({ k: it.q.kind, s: it.q.street, t: it.q.answer, g: value }, grade === 'close', it.q.learnKey)
    setSession((s) => ({ ...s, est: s.est + 1, close: s.close + (grade === 'close' ? 1 : 0) }))
  }

  const next = () => setAt((x) => nextStop(items, x + 1))

  const decide = (action: number) => {
    const it = items[at]
    if (!dealt || it?.kind !== 'decide' || decisions[at]) return
    const spot = it.spot
    const review = reviewDecision(dealt.h, spot, action, walkProgress().detail)
    setDecisions((d) => ({ ...d, [at]: { action, review, sign: null } }))
    const g = review.graded
    recordDecision({ s: spot.street, l: g.evLoss ?? null, p: spot.potNow / CHIPS_PER_BB }, againstPrice(spot, action, g))
    setSession((s) => ({ ...s, decisions: s.decisions + (g.evLoss !== undefined ? 1 : 0), lost: s.lost + (g.evLoss ?? 0) }))
    // Work out the rest of the hand while you read the feedback.
    if (spot.st.node.actions[action].kind !== 'fold') {
      const p = walkOn(dealt.h, advance(dealt.f, spot.st, { action })!, currentPolicy(), memo.current, Math.random, hooksFor(dealt))
      p.catch(() => {})
      pending.current = { key: at, p }
    }
  }

  const answerSign = (value: number) => {
    const dcs = decisions[at]
    const q = dcs?.review.realize
    if (!dcs || !q || dcs.sign !== null) return
    setDecisions((d) => ({ ...d, [at]: { ...dcs, sign: value } }))
    recordEstimate({ k: 'realize', s: q.street, t: q.answer, g: value }, value === q.answer)
    setSession((s) => ({ ...s, est: s.est + 1, close: s.close + (value === q.answer ? 1 : 0) }))
  }

  const carryOn = async (override?: number) => {
    const it = items[at]
    const dcs = decisions[at]
    if (!dealt || !dcs || it?.kind !== 'decide' || busy) return
    const action = override ?? dcs.action
    const after = advance(dealt.f, it.spot.st, { action })!
    if (it.spot.st.node.actions[action].kind === 'fold') {
      setEnded(after)
      setAt(items.length)
      return
    }
    if (override !== undefined) setDecisions((d) => ({ ...d, [at]: { ...dcs, playedOn: override } }))
    setBusy('Playing on…')
    try {
      const p =
        override === undefined && pending.current?.key === at
          ? pending.current.p
          : walkOn(dealt.h, after, currentPolicy(), memo.current, Math.random, hooksFor(dealt))
      pending.current = null
      const res = await p
      show(dealt, res, items, at + 1)
      setBusy(null)
    } catch (e) {
      setBusy(null)
      setError(describeRiverError(e))
    }
  }

  const over = !!ended && at >= items.length
  const counted = useRef<PfState | null>(null)
  useEffect(() => {
    if (over && ended && counted.current !== ended) {
      counted.current = ended
      setSession((s) => ({ ...s, hands: s.hands + 1 }))
    }
  }, [over, ended])

  // Keep the step that waits for you in view.
  useEffect(() => {
    document.querySelector('.walk .step.current')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [at, decisions])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || busy || !dealt) return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON' || tag === 'A') return
      const it = items[at]
      if (it?.kind === 'decide' && !decisions[at]) {
        const k = Number(e.key)
        if (k >= 1 && k <= it.spot.st.node.actions.length) decide(k - 1)
      } else if (e.key === 'Enter' || e.key === ' ') {
        if (over) {
          e.preventDefault()
          void deal()
        } else if (it?.kind === 'ask' && answers[at]) {
          e.preventDefault()
          next()
        } else if (it?.kind === 'decide' && decisions[at] && (!decisions[at].review.realize || decisions[at].sign !== null)) {
          e.preventDefault()
          void carryOn()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  return (
    <div className="walk">
      <div className="stats">
        <Stat label="Hands" value={session.hands} />
        <Stat label="Estimates close" value={session.est ? pct(session.close / session.est) : '–'} />
        <Stat label="EV lost per decision" value={session.decisions ? bbText(session.lost / session.decisions, 2) : '–'} />
      </div>
      <div className="btn-row small" style={{ marginBottom: 12 }}>
        <span className="muted">Detail:</span>
        {(['key', 'every'] as Detail[]).map((x) => (
          <button key={x} className={`chip${progress.detail === x ? ' on' : ''}`} aria-pressed={progress.detail === x} onClick={() => setDetail(x)}>
            {x === 'key' ? 'Key steps' : 'Every step'}
          </button>
        ))}
        <span className="muted">{progress.detail === 'key' ? 'about 6–9 questions a hand' : 'every number, every action'}</span>
      </div>
      {error && (
        <Panel title="Something went wrong">
          <p className="bad" style={{ marginTop: 0 }}>
            {error}
          </p>
          <button className="btn btn-sm" onClick={() => void deal()}>
            Deal a new hand
          </button>
        </Panel>
      )}
      {dealt && (
        <HandView
          dealt={dealt}
          items={items}
          at={at}
          answers={answers}
          decisions={decisions}
          ended={over ? ended : null}
          busy={busy}
          onAnswer={answer}
          onNext={next}
          onDecide={decide}
          onSign={answerSign}
          onCarryOn={(o) => void carryOn(o)}
          onDeal={() => void deal()}
        />
      )}
      {busy && (
        <p className="muted" role="status">
          {busy}
        </p>
      )}
      <div className="btn-row">
        <button className="btn btn-ghost btn-sm" onClick={onExit}>
          ← Change drill
        </button>
      </div>
    </div>
  )
}

// ---------- The hand ----------

function HandView({
  dealt,
  items,
  at,
  answers,
  decisions,
  ended,
  busy,
  onAnswer,
  onNext,
  onDecide,
  onSign,
  onCarryOn,
  onDeal,
}: {
  dealt: Dealt
  items: Item[]
  at: number
  answers: Record<number, Answer>
  decisions: Record<number, Decision>
  ended: PfState | null
  busy: string | null
  onAnswer: (i: number, v: number) => void
  onNext: () => void
  onDecide: (a: number) => void
  onSign: (v: number) => void
  onCarryOn: (override?: number) => void
  onDeal: () => void
}) {
  const { h, index, f } = dealt
  const names = h.names
  const hero = h.hero
  const villain = (1 - hero) as 0 | 1
  const heroCards = holeOf(f, hero, h.hands[hero])
  const visible = items.slice(0, Math.min(at, items.length - 1) + 1)
  const preflopView = useMemo(() => ({ ...initialState(f), board: [] }), [f])
  let view: PfState = preflopView
  for (const it of visible) if (it.kind !== 'ask' && it.st) view = it.st
  if (ended) view = ended
  const rows = visible.flatMap((it, i) => ((it.kind === 'note' || it.kind === 'ask') && it.row && (it.kind !== 'ask' || answers[i]) ? [it.row] : []))
  const shown: [number[] | null, number[] | null] = [null, null]
  shown[hero] = heroCards
  if (ended) shown[villain] = holeOf(f, villain, h.hands[villain])
  const potNow = view.pot + view.invested[0] + view.invested[1]
  const toCall = view.invested[villain] - view.invested[hero]
  const lastDecide = items.reduce((m, it, i) => (it.kind === 'decide' ? i : m), -1)

  return (
    <Panel title={`${index.spot.label} · you are ${names[hero]}`} tag={<span className="tag">Work it out{dealt.ev ? '' : ' · no EVs on this flop'}</span>}>
      <PostflopTable st={view} players={names} bottom={names[hero]} viewing={null} shown={shown} />
      <p className="trainer-story">
        You hold <strong>{heroCards.map(cardText).join(' ')}</strong> in the {names[hero]}.{' '}
        <span className="muted">
          {view.board.length ? `Pot ${fmtChips(potNow)}${toCall > 0 ? ` · ${fmtChips(toCall)} to call` : ''}` : `Pot at the flop ${fmtChips(f.pot)}`}
        </span>
      </p>
      {!ended && <Funnel rows={rows} name={names[villain]} />}
      <ol className="steps">
        {visible.map((it, i) => {
          if (it.kind === 'street')
            return (
              <li key={i} className="step-street">
                {it.street === 'preflop' ? 'Preflop' : `${it.street[0].toUpperCase()}${it.street.slice(1)} ${it.cards.map(cardText).join(' ')}`}
              </li>
            )
          if (it.kind === 'note')
            return (
              <li key={i} className="step step-note">
                {it.text}
              </li>
            )
          if (it.kind === 'ask')
            return <AskStep key={i} q={it.q} given={answers[i]} current={i === at} onAnswer={(v) => onAnswer(i, v)} onNext={onNext} />
          return (
            <DecideStep
              key={i}
              dealt={dealt}
              spot={it.spot}
              dcs={decisions[i]}
              current={i === at}
              latest={i === lastDecide && !ended}
              busy={!!busy}
              onDecide={onDecide}
              onSign={onSign}
              onCarryOn={onCarryOn}
            />
          )
        })}
      </ol>
      {ended && <HandSummary dealt={dealt} st={ended} items={items} answers={answers} decisions={decisions} rows={rows} busy={!!busy} onDeal={onDeal} />}
    </Panel>
  )
}

// ---------- The opponent's range ----------

const TYPE_COLOUR: Record<HandType, string> = {
  strong: 'var(--act-raise)',
  top: 'var(--warn)',
  pair: 'var(--info)',
  draw: 'var(--good)',
  air: 'color-mix(in srgb, var(--muted) 55%, var(--surface-2))',
}

function TypeBar({ types }: { types: Record<HandType, number> }) {
  const tot = HAND_TYPES.reduce((s, t) => s + types[t], 0)
  return (
    <div className="type-bar" role="img" aria-label={HAND_TYPES.map((t) => `${HAND_TYPE_LABEL[t]} ${pct(tot ? types[t] / tot : 0)}`).join(', ')}>
      {HAND_TYPES.map((t) => (types[t] > 0 ? <span key={t} style={{ flexGrow: types[t], background: TYPE_COLOUR[t] }} title={`${HAND_TYPE_LABEL[t]}: ${pct(types[t] / tot)}`} /> : null))}
    </div>
  )
}

function Funnel({ rows, name }: { rows: FunnelRow[]; name: string }) {
  const [grid, setGrid] = useState(false)
  const ones = useMemo(() => Array.from({ length: 169 }, () => [1]), [])
  if (!rows.length) return null
  const last = rows[rows.length - 1]
  const anyTypes = rows.some((r) => r.types)
  return (
    <details className="funnel" open>
      <summary>
        <strong>{name}’s range so far</strong> <span className="muted small">· {Math.round(last.combos).toLocaleString('en-US')} combos (your cards and the board removed)</span>
      </summary>
      {rows.map((r, i) => (
        <div key={i} className="funnel-row">
          <div className="funnel-head">
            <span>{r.label}</span>
            <span className="num muted">
              {r.share !== undefined ? `${pct(r.share)} → ` : ''}
              {Math.round(r.combos).toLocaleString('en-US')}
            </span>
          </div>
          {r.types && <TypeBar types={r.types} />}
        </div>
      ))}
      {anyTypes && (
        <div className="type-legend small muted">
          {HAND_TYPES.map((t) => (
            <span key={t}>
              <i className="swatch" style={{ background: TYPE_COLOUR[t] }} /> {HAND_TYPE_LABEL[t]}
            </span>
          ))}
        </div>
      )}
      <button className="btn btn-ghost btn-sm" onClick={() => setGrid(!grid)} aria-expanded={grid}>
        {grid ? 'Hide the grid' : `Show ${name}’s range as a grid`}
      </button>
      {grid && (
        <div className="funnel-grid">
          <StrategyGrid strategy={ones} colours={['var(--info)']} order={[0]} reach={last.grid} rangeHeight label={`${name} range`} />
          <p className="muted small" style={{ margin: '6px 0 0' }}>
            Each cell fills by how much of that hand is still in {name}’s range.
          </p>
        </div>
      )}
    </details>
  )
}

// ---------- Questions ----------

const EST_INFO: Record<EstGrade, { label: string; tone: 'good' | 'warn' | 'bad' }> = {
  close: { label: 'Close', tone: 'good' },
  near: { label: 'In the right area', tone: 'warn' },
  off: { label: 'Off', tone: 'bad' },
}

const valueText = (q: Question, v: number) => (q.unit === '%' ? pct(v) : (q.choices?.find((c) => c.value === v)?.label ?? String(v)))

function EstimateResult({ q, given }: { q: Question; given: Answer }) {
  const info = EST_INFO[given.grade]
  const lw = lineWords(q, given.value)
  return (
    <div className={`step-result tone-${q.unit === 'choice' ? (given.grade === 'close' ? 'good' : 'bad') : info.tone}`}>
      <div>
        <strong>{q.unit === 'choice' ? (given.grade === 'close' ? 'Right' : 'Not quite') : info.label}</strong>
        <span className="muted">
          {' '}
          · {q.unit === 'choice' ? errorWords(q, given.value) : `${errorWords(q, given.value)}: you said ${valueText(q, given.value)}, the true value is ${valueText(q, q.answer)}`}
        </span>
      </div>
      {lw && <p className={`line-verdict ${lw.ok ? 'good' : 'bad'}`}>{lw.text}</p>}
      <ul>
        {q.working.filter(Boolean).map((w, j) => (
          <li key={j}>{w}</li>
        ))}
      </ul>
    </div>
  )
}

function AskStep({ q, given, current, onAnswer, onNext }: { q: Question; given?: Answer; current: boolean; onAnswer: (v: number) => void; onNext: () => void }) {
  const [text, setText] = useState('')
  const submit = () => {
    const raw = Number(text.replace('−', '-').replace('%', '').replace(',', '.').trim())
    if (!text.trim() || !Number.isFinite(raw)) return
    onAnswer(Math.max(0, Math.min(1, raw / 100)))
  }
  return (
    <li className={`step${current && !given ? ' current' : ''}`}>
      <p className="step-q">{q.text}</p>
      {given ? (
        <>
          <EstimateResult q={q} given={given} />
          {current && (
            <button className="btn btn-sm btn-primary" autoFocus onClick={onNext}>
              Next →
            </button>
          )}
        </>
      ) : q.unit === 'choice' ? (
        <div className="btn-row">
          {q.choices!.map((c) => (
            <button key={c.value} className="btn btn-sm" onClick={() => onAnswer(c.value)}>
              {c.label}
            </button>
          ))}
        </div>
      ) : (
        <form
          className="btn-row"
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <input
            className="field"
            style={{ width: 90 }}
            inputMode="decimal"
            autoFocus={current}
            value={text}
            onChange={(e) => setText(e.target.value)}
            aria-label={q.text}
          />
          <span className="muted">%</span>
          <button className="btn btn-sm btn-primary" type="submit" disabled={!text.trim()}>
            Check
          </button>
        </form>
      )}
    </li>
  )
}

// ---------- Decisions ----------

function DecideStep({
  dealt,
  spot,
  dcs,
  current,
  latest,
  busy,
  onDecide,
  onSign,
  onCarryOn,
}: {
  dealt: Dealt
  spot: DecisionSpot
  dcs?: Decision
  current: boolean
  latest: boolean
  busy: boolean
  onDecide: (a: number) => void
  onSign: (v: number) => void
  onCarryOn: (override?: number) => void
}) {
  const st = spot.st
  const node = st.node as PfDecision
  const hero = dealt.hero
  const labels = node.actions.map((a) => actionLabel(a, st, hero))
  const colours = pfColours(node.actions)
  const asking = dcs && dcs.review.realize && dcs.sign === null
  return (
    <li className={`step${current && (!dcs || asking) ? ' current' : ''}`}>
      <p className="step-q">
        Your decision on the {spot.street}
        {spot.toCall > 0 ? `: ${bbText(spot.toCall / CHIPS_PER_BB)} to call into ${bbText(spot.potNow / CHIPS_PER_BB)}` : `: pot ${bbText(spot.potNow / CHIPS_PER_BB)}`}
      </p>
      <div className="btn-row">
        {node.actions.map((_, i) => (
          <button
            key={i}
            className={`btn act-btn${dcs?.action === i ? ' chosen' : ''}`}
            style={{ borderColor: colours[i] }}
            disabled={!!dcs}
            autoFocus={current && !dcs && i === 0}
            onClick={() => onDecide(i)}
          >
            <span className="q-key">{i + 1}</span> {labels[i]}
            {dcs && !asking && <span className="num muted"> · {pct(dcs.review.graded.mix[i])}</span>}
          </button>
        ))}
      </div>
      {asking && (
        <div style={{ marginTop: 10 }}>
          <p className="step-q">{dcs.review.realize!.text}</p>
          <div className="btn-row">
            {dcs.review.realize!.choices!.map((c) => (
              <button key={c.value} className="btn btn-sm" autoFocus={c.value === 1} onClick={() => onSign(c.value)}>
                {c.label}
              </button>
            ))}
          </div>
        </div>
      )}
      {dcs && !asking && <Feedback spot={spot} labels={labels} dcs={dcs} latest={latest} busy={busy} onCarryOn={onCarryOn} />}
    </li>
  )
}

function Feedback({
  spot,
  labels,
  dcs,
  latest,
  busy,
  onCarryOn,
}: {
  spot: DecisionSpot
  labels: string[]
  dcs: Decision
  latest: boolean
  busy: boolean
  onCarryOn: (override?: number) => void
}) {
  const r = dcs.review
  const g = r.graded
  const info = GRADE_INFO[g.grade]
  const potBb = spot.potNow / CHIPS_PER_BB
  const node = spot.st.node as PfDecision
  const fold = node.actions[dcs.action].kind === 'fold'
  const order = g.evs ? g.evs.map((_, i) => i).sort((a, b) => g.evs![b] - g.evs![a]) : g.mix.map((_, i) => i).sort((a, b) => g.mix[b] - g.mix[a])
  const best = g.best ?? order[0]
  const sameAsBest = g.evLoss !== undefined && r.equal[dcs.action]
  return (
    <div className={`q-feedback ${info.tone === 'good' ? 'ok' : 'no'}`} style={{ marginTop: 12 }}>
      <div className={`q-verdict ${info.tone}`}>
        {info.label}
        <span className="muted" style={{ fontWeight: 500 }}>
          {' '}
          ·{' '}
          {g.evLoss === undefined
            ? `the solution takes this action ${pct(g.freq)} of the time with this hand (no EVs on this flop yet, so grading is by frequency)`
            : sameAsBest
              ? dcs.action === best
                ? 'the best play'
                : `as good as ${labels[best].toLowerCase()} (within 0.05bb)`
              : `gives up ${bbText(g.evLoss, 2)} (${pct(g.evLoss / potBb)} of the pot) against ${labels[best].toLowerCase()}`}
        </span>
      </div>
      {dcs.sign !== null && r.realize && (
        <p className={`line-verdict ${dcs.sign === r.realize.answer ? 'good' : 'bad'}`}>
          More or less than its equity share? {errorWords(r.realize, dcs.sign)}.
        </p>
      )}
      <div className="table-scroll" style={{ marginTop: 8 }}>
        <table className="data">
          <thead>
            <tr>
              <th>Action</th>
              {g.evs && <th>Solver’s EV</th>}
              <th>How often</th>
            </tr>
          </thead>
          <tbody>
            {order.map((i) => (
              <tr key={i} className={i === dcs.action ? 'sel' : undefined}>
                <td>
                  {labels[i]}
                  {i === dcs.action ? ' (you)' : ''}
                  {g.evs && i === best ? <span className="tag tag-good" style={{ marginLeft: 6 }}>best</span> : g.evs && r.equal[i] ? <span className="tag" style={{ marginLeft: 6 }}>same</span> : null}
                </td>
                {g.evs && <td className="num">{evText(g.evs[i])}</td>}
                <td className="num">{pct(g.mix[i])}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {g.evs && (
        <p className="muted small" style={{ margin: '6px 0 0' }}>
          EV counts the chips you win from here minus the chips you put in from here, so folding is 0. Actions within 0.05bb of the best are marked “same”: either is fine.
        </p>
      )}
      {r.mine && <Waterfall b={r.mine} title={`Where the EV of ${labels[dcs.action].toLowerCase()} comes from`} />}
      {r.best && <Waterfall b={r.best} title={`And of ${labels[r.best.action].toLowerCase()}, the best play`} />}
      {(r.mine?.sentence || r.best?.sentence) && (
        <div className="why" style={{ marginTop: 10 }}>
          <div className="why-title">Later streets</div>
          <ul>
            {r.mine?.sentence && <li>{r.best ? `${labels[dcs.action]}: ` : ''}{r.mine.sentence}</li>}
            {r.best?.sentence && <li>{labels[r.best.action]}: {r.best.sentence}</li>}
            {spot.street !== 'river' && (
              <li>
                How much of its equity a hand gets is its <a href="#/study/m12">equity realization (Module 12)</a>.
              </li>
            )}
          </ul>
        </div>
      )}
      {!g.evs && spot.street !== 'river' && (
        <p className="muted small" style={{ margin: '8px 0 0' }}>
          This flop has no EVs in the library yet, so there is no EV breakdown here; the river (solved in your browser) has one.
        </p>
      )}
      {dcs.playedOn !== undefined && <p className="muted small">You played on with {labels[dcs.playedOn].toLowerCase()} to see the rest of the hand.</p>}
      {latest && (
        <div className="btn-row" style={{ marginTop: 10 }}>
          <button className="btn btn-primary" autoFocus onClick={() => onCarryOn()} disabled={busy}>
            {fold ? 'Finish the hand' : busy ? 'Playing on…' : 'Continue the hand →'}
          </button>
          {fold && r.playOn !== null && (
            <button className="btn" onClick={() => onCarryOn(r.playOn!)} disabled={busy}>
              Play on with the call
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/** A small waterfall: each part of the EV as a bar starting where the one before ended, then the total. */
function Waterfall({ b, title }: { b: Breakdown; title: string }) {
  // Rounded so the parts shown add up exactly to the total shown.
  const shown = b.parts.map((p) => Math.round(p.value * 100) / 100)
  const total = Math.round(b.total * 100) / 100
  if (shown.length) shown[shown.length - 1] = Math.round((total - shown.slice(0, -1).reduce((s, x) => s + x, 0)) * 100) / 100
  const segs = shown.reduce<{ from: number; to: number }[]>((acc, v) => {
    const from = acc.length ? acc[acc.length - 1].to : 0
    return [...acc, { from, to: from + v }]
  }, [])
  const ends = [0, total, ...segs.flatMap((s) => [s.from, s.to])]
  const lo = Math.min(...ends)
  const hi = Math.max(...ends)
  const span = hi - lo || 1
  const x = (v: number) => ((v - lo) / span) * 100
  const bar = (from: number, to: number, cls: string) => (
    <span className="wf-track">
      <i className="wf-zero" style={{ left: `${x(0)}%` }} />
      <i className={`wf-bar ${cls}`} style={{ left: `${x(Math.min(from, to))}%`, width: `${Math.max(0.6, (Math.abs(to - from) / span) * 100)}%` }} />
    </span>
  )
  return (
    <div className="wf">
      <div className="wf-title">{title}</div>
      {b.parts.map((p, i) => (
        <div key={i} className="wf-row">
          <span className="wf-label">{p.label}</span>
          {bar(segs[i].from, segs[i].to, shown[i] >= 0 ? 'up' : 'down')}
          <span className="wf-val num">{evText(shown[i])}</span>
        </div>
      ))}
      <div className="wf-row wf-total">
        <span className="wf-label">The solver’s EV</span>
        {bar(0, total, 'total')}
        <span className="wf-val num">{evText(total)}</span>
      </div>
    </div>
  )
}

// ---------- The end of the hand ----------

function HandSummary({
  dealt,
  st,
  items,
  answers,
  decisions,
  rows,
  busy,
  onDeal,
}: {
  dealt: Dealt
  st: PfState
  items: Item[]
  answers: Record<number, Answer>
  decisions: Record<number, Decision>
  rows: FunnelRow[]
  busy: boolean
  onDeal: () => void
}) {
  const { h, f } = dealt
  const names = h.names
  const hero = h.hero
  const villain = (1 - hero) as 0 | 1
  const out = handOutcome(f, st, h.hands)
  const villainCards = holeOf(f, villain, h.hands[villain])
  const invested = START_BB - st.stacks[hero] / CHIPS_PER_BB
  const won = out.winner === hero ? out.pot : out.winner === null ? out.pot / 2 : 0
  const net = won / CHIPS_PER_BB - invested
  const V = names[villain]
  const result =
    out.kind === 'fold'
      ? out.winner === hero
        ? `${V} folds. You win the ${fmtChips(out.pot)} pot.`
        : `You fold. ${V} wins the ${fmtChips(out.pot)} pot.`
      : out.winner === null
        ? `Showdown: a split pot of ${fmtChips(out.pot)}.`
        : out.winner === hero
          ? `Showdown: your ${out.made![hero]} beats ${V}’s ${out.made![villain]}. You win ${fmtChips(out.pot)}.`
          : `Showdown: ${V}’s ${out.made![villain]} beats your ${out.made![hero]}. ${V} wins ${fmtChips(out.pot)}.`
  const est: { q: Question; a: Answer }[] = []
  items.forEach((it, i) => {
    if (it.kind === 'ask' && answers[i]) est.push({ q: it.q, a: answers[i] })
    if (it.kind === 'decide' && decisions[i]?.review.realize && decisions[i].sign !== null)
      est.push({ q: decisions[i].review.realize!, a: { value: decisions[i].sign!, grade: decisions[i].sign === decisions[i].review.realize!.answer ? 'close' : 'off' } })
  })
  const decs = items.flatMap((it, i) => (it.kind === 'decide' && decisions[i] ? [{ it, d: decisions[i] }] : []))
  const link = `#/solver?${new URLSearchParams({ pf: dealt.spot, f: dealt.rec.flop, pl: lineTokens(st).join('-') }).toString()}`
  const read = readHand(villainCards, st.board.length >= 3 ? st.board : f.flop)
  return (
    <div className={`q-feedback ${net >= 0 ? 'ok' : 'no'}`} style={{ marginTop: 14 }}>
      <div className={`q-verdict ${net > 0 ? 'good' : net < 0 ? 'bad' : ''}`}>
        {result}{' '}
        <span className="muted" style={{ fontWeight: 500 }}>
          ({net >= 0 ? '+' : '−'}
          {Math.abs(net).toFixed(1)}bb for you, counting the preflop chips)
        </span>
      </div>
      <p style={{ margin: '6px 0 10px' }}>
        {V} held <strong>{villainCards.map(cardText).join(' ')}</strong> ({read.made}). One hand does not decide whether a play was right: the range does.
      </p>
      {decs.length > 0 && (
        <div className="table-scroll">
          <table className="data">
            <thead>
              <tr>
                <th>Street</th>
                <th>You</th>
                <th>Best</th>
                <th>EV lost</th>
              </tr>
            </thead>
            <tbody>
              {decs.map(({ it, d }, i) => {
                const st2 = it.kind === 'decide' ? it.spot.st : st
                const node = st2.node as PfDecision
                const lab = (a: number) => actionLabel(node.actions[a], st2, hero)
                const g = d.review.graded
                return (
                  <tr key={i}>
                    <td>{it.street[0].toUpperCase() + it.street.slice(1)}</td>
                    <td>{lab(d.action)}</td>
                    <td>{lab(g.best ?? g.mix.indexOf(Math.max(...g.mix)))}</td>
                    <td className={`num ${GRADE_INFO[g.grade].tone === 'good' ? 'good' : GRADE_INFO[g.grade].tone === 'bad' ? 'bad' : 'warn'}`}>
                      {g.evLoss !== undefined ? bbText(g.evLoss, 2) : `${pct(g.freq)} freq.`}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {est.length > 0 && (
        <div className="table-scroll" style={{ marginTop: 10 }}>
          <table className="data">
            <thead>
              <tr>
                <th>Your estimates</th>
                <th>You</th>
                <th>True</th>
                <th>Off by</th>
              </tr>
            </thead>
            <tbody>
              {est.map(({ q, a }, i) => (
                <tr key={i}>
                  <td>
                    {KIND_LABEL[q.kind]}
                    {q.kind !== 'pfShare' && q.kind !== 'pfEquity' && q.kind !== 'beats' && <span className="muted small"> ({q.street})</span>}
                  </td>
                  <td className="num">{valueText(q, a.value)}</td>
                  <td className="num">{valueText(q, q.answer)}</td>
                  <td className={`num ${EST_INFO[a.grade].tone}`}>
                    {q.unit === '%' ? `${a.value >= q.answer ? '+' : '−'}${Math.abs(Math.round((a.value - q.answer) * 100))}` : a.grade === 'close' ? 'right' : 'wrong'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rows.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <Funnel rows={rows} name={V} />
        </div>
      )}
      <div style={{ marginTop: 10 }}>
        <Calibration />
      </div>
      <div className="btn-row" style={{ marginTop: 10 }}>
        <button className="btn btn-primary" autoFocus onClick={onDeal} disabled={busy}>
          Next hand
        </button>
        <a className="btn btn-ghost" href={link}>
          Replay in the solver
        </a>
      </div>
    </div>
  )
}

// ---------- Calibration ----------

const signed = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(Math.round(x))}`

/** How your estimates lean, per kind of question, and the EV you give up per decision: the last 20 against the ones before. */
export function Calibration() {
  const p = useWalkProgress()
  const cal = calibration(p.est)
  const loss = evLost(p.dec)
  const real = realizeStats(p.est)
  if (!cal.length && !loss.all.n)
    return <p className="muted small" style={{ margin: 0 }}>Your calibration shows here once you have made some estimates: how far off you tend to be, and in which direction, for each kind of question.</p>
  const lean = cal.filter((c) => c.all.n >= 5 && Math.abs(c.all.bias) >= 3).sort((a, b) => Math.abs(b.all.bias) - Math.abs(a.all.bias))[0]
  return (
    <div className="calib">
      <div className="why-title">Your calibration</div>
      {lean && (
        <p style={{ margin: '4px 0 8px' }}>
          You {lean.all.bias > 0 ? 'overestimate' : 'underestimate'} {KIND_NOUN[lean.kind]} by {Math.abs(Math.round(lean.all.bias))} points on average.
        </p>
      )}
      {cal.length > 0 && (
        <div className="table-scroll">
          <table className="data">
            <thead>
              <tr>
                <th>Question</th>
                <th>Lean</th>
                <th>Miss, last 20</th>
              </tr>
            </thead>
            <tbody>
              {cal.map((c) => (
                <tr key={c.kind}>
                  <td>
                    {KIND_LABEL[c.kind]} <span className="muted small">×{c.all.n}</span>
                  </td>
                  <td className="num">{Math.abs(c.all.bias) < 3 ? 'none' : `${signed(c.all.bias)} pts`}</td>
                  <td className="num">
                    {Math.round(c.recent.miss)} pts{c.earlier ? <span className="muted"> (was {Math.round(c.earlier.miss)})</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="small" style={{ margin: '8px 0 0' }}>
        {loss.all.n > 0 ? (
          <>
            EV lost per decision: <strong>{bbText(loss.recent.bb, 2)}</strong> ({(loss.recent.potShare * 100).toFixed(1)}% of the pot) over your last {loss.recent.n}
            {loss.earlier ? `, against ${bbText(loss.earlier.bb, 2)} (${(loss.earlier.potShare * 100).toFixed(1)}%) before` : ''}.
          </>
        ) : (
          'No decisions with EVs yet.'
        )}
        {real ? ` More or less than equity: ${pct(real.recent)} right lately${real.earlier !== null ? ` (${pct(real.earlier)} before)` : ''}.` : ''}
      </p>
    </div>
  )
}
