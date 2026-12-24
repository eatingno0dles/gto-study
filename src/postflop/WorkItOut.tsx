import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { decodeEquity } from '../poker/pushfold'
import { HAND_CLASSES } from '../poker/range'
import { loadSolution, type PreflopSolution } from '../preflop/data'
import { StrategyGrid } from '../preflop/StrategyGrid'
import { GRADE_INFO } from '../preflop/trainer'
import { Cards } from '../ui/cards'
import { Panel } from '../ui/lesson'
import { comboEquitiesAsync } from './comboEquityClient'
import { hasEv, loadFlopEv, loadTurnEv } from './ev'
import { logDecision } from './decisionLog'
import { CHIPS_PER_BB, handCards, type PfDecision, type PfFile } from './format'
import { actionLabel, advance, fmtChips, initialState, lineTokens, pfColours, type PfState } from './game'
import { loadFlop, loadIndex, type PfFlopRecord, type PfIndex } from './load'
import { PostflopTable } from './PostflopTable'
import { PaintCompare, Painter, TypeBar, TypeLegend, type Brush } from './RangePainter'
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
  beliefTrail,
  beliefView,
  debriefVerdict,
  decisionChain,
  errorWords,
  evText,
  flopStart,
  gradeEstimate,
  includeMask,
  lineWords,
  newMemo,
  paintAccuracy,
  paintMisses,
  paintValue,
  pct,
  postflopSegs,
  preflopActs,
  preflopItems,
  reviewDecision,
  strengthOrder,
  walkOn,
  type BeliefTrail,
  type Breakdown,
  type ChainStep,
  type ClassView,
  type DecisionChain,
  type DecisionSpot,
  type EstGrade,
  type FunnelRow,
  type Item,
  type Memo,
  type Policy,
  type PreflopInput,
  type QKind,
  type Question,
  type Review,
  type WStreet,
  type WalkHand,
  type WalkHooks,
} from './walk'
import {
  calibration,
  evLost,
  realizeStats,
  recordDecision,
  recordEstimate,
  setDetail,
  setFeedback,
  setRangeInput,
  useWalkProgress,
  walkProgress,
  type FeedbackMode,
} from './walkStore'

// "Work it out": a whole hand, preflop to the end, as a guided walk on one screen. The table and
// the line of play stay at the top; one card below holds the current step (a range question, or a
// decision's worksheet: the price, your equity, fold equity, then the action); beside it, the
// opponent's range (which becomes the painter when a range question asks you to mark hands) and a
// ledger of your numbers so far. Feedback comes after each step, or only at the end of the hand,
// when your picture of their range carries forward and a debrief shows where a mistake started.
// Logic in walk.ts; progress in walkStore.ts.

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
  /** Settings for this hand (changes apply from the next hand). */
  feedback: FeedbackMode
  paint: boolean
  /** When the hand was dealt: the decision log's hand key. */
  key: number
}

interface Answer {
  value: number
  grade: EstGrade
  /** A painted answer: the marks per hand class (0, ½, 1). */
  marks?: number[]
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
type AskItem = Extract<Item, { kind: 'ask' }>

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
/** The decision a worksheet row belongs to: the first decision at or after `i`. */
function decideAfter(list: Item[], i: number) {
  for (let k = i; k < list.length; k++) if (list[k].kind === 'decide') return k
  return -1
}
/** The worksheet rows (questions and worked lines) of the decision at `k`. */
function sheetOf(list: Item[], k: number): number[] {
  const out: number[] = []
  for (let j = k - 1; j >= 0; j--) {
    const it = list[j]
    if ((it.kind === 'ask' || it.kind === 'note') && it.sheet) out.unshift(j)
    else break
  }
  return out
}

const currentPolicy = (paint: boolean): Policy => {
  const p = walkProgress()
  return { detail: p.detail, priceStreak: p.priceStreak, learned: new Set(p.learned), paint }
}

const streetName = (s: WStreet) => s[0].toUpperCase() + s.slice(1)
const fmtN = (x: number) => Math.round(x).toLocaleString('en-US')
const zeros = () => new Array(169).fill(0)

export function WorkItOut({ spots, seats, onExit }: { spots: string[]; seats: ('oop' | 'ip')[]; onExit?: () => void }) {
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
  const [peek, setPeek] = useState<number | null>(null)
  const [draft, setDraft] = useState<{ at: number; marks: number[] }>({ at: -1, marks: zeros() })
  const [brush, setBrush] = useState<Brush>(1)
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
      const settings = walkProgress()
      const d: Dealt = { ...p, h, pre, include: includeMask(h), feedback: settings.feedback, paint: settings.rangeInput === 'paint', key: Date.now() }
      memo.current = newMemo()
      const pol = currentPolicy(d.paint)
      const pf = preflopItems(h, pre, pol, memo.current)
      const res = await walkOn(h, flopStart(h), pol, memo.current, Math.random, hooksFor(d))
      pending.current = null
      setDealt(d)
      setAnswers({})
      setDecisions({})
      setPeek(null)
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

  // End-of-hand feedback: the opponent's range as you have painted it, before each item.
  const marksBy = useMemo(() => {
    const out: Record<number, number[]> = {}
    for (const [k, a] of Object.entries(answers)) if (a.marks) out[Number(k)] = a.marks
    return out
  }, [answers])
  const trail = useMemo(() => (dealt && dealt.feedback === 'end' ? beliefTrail(dealt.h, items, marksBy) : null), [dealt, items, marksBy])
  /** The range a painting at item i starts from: the true one, or (end-of-hand feedback) the one you have. */
  const baseView = useCallback(
    (i: number): ClassView | null => {
      const it = items[i]
      if (!dealt || it?.kind !== 'ask' || !it.q.range) return null
      return trail && trail.before[i] ? beliefView(dealt.h, trail.before[i]) : it.q.range.view
    },
    [dealt, items, trail],
  )

  const answer = (i: number, value: number, marks?: number[]) => {
    const it = items[i]
    if (it?.kind !== 'ask' || answers[i]) return
    const grade = gradeEstimate(it.q, value)
    setAnswers((a) => ({ ...a, [i]: { value, grade, marks } }))
    recordEstimate({ k: it.q.kind, s: it.q.street, t: it.q.answer, g: value }, grade === 'close', it.q.learnKey)
    setSession((s) => ({ ...s, est: s.est + 1, close: s.close + (grade === 'close' ? 1 : 0) }))
    // Worksheet rows go straight on to the next row (the result shows in the row).
    if (it.sheet) setAt(nextStop(items, i + 1))
  }

  const marksNow = draft.at === at ? draft.marks : zeros()
  const submitPaint = () => {
    const it = items[at]
    const view = baseView(at)
    if (it?.kind !== 'ask' || !it.q.range || !view || answers[at]) return
    if (!marksNow.some((m, c) => m > 0 && view.combos[c] > 1e-6)) return
    answer(at, paintValue(it.q.range, marksNow, view), marksNow.slice())
  }

  const next = () => setAt((x) => nextStop(items, x + 1))

  const playOn = async (idx: number, action: number, override: boolean) => {
    const it = items[idx]
    if (!dealt || it?.kind !== 'decide') return
    const after = advance(dealt.f, it.spot.st, { action })!
    if (it.spot.st.node.actions[action].kind === 'fold') {
      setEnded(after)
      setAt(items.length)
      return
    }
    if (override) setDecisions((d) => ({ ...d, [idx]: { ...d[idx], playedOn: action } }))
    setBusy('Playing on…')
    try {
      const p = !override && pending.current?.key === idx ? pending.current.p : walkOn(dealt.h, after, currentPolicy(dealt.paint), memo.current, Math.random, hooksFor(dealt))
      pending.current = null
      const res = await p
      show(dealt, res, items, idx + 1)
      setBusy(null)
    } catch (e) {
      setBusy(null)
      setError(describeRiverError(e))
    }
  }

  const decide = (action: number) => {
    const it = items[at]
    if (!dealt || it?.kind !== 'decide' || decisions[at] || busy) return
    const spot = it.spot
    const end = dealt.feedback === 'end'
    // At the end of the hand there is no "more or less than equity" question (it would give the answer away).
    const review = reviewDecision(dealt.h, spot, action, end ? 'key' : walkProgress().detail)
    setDecisions((d) => ({ ...d, [at]: { action, review, sign: null } }))
    const g = review.graded
    recordDecision({ s: spot.street, l: g.evLoss ?? null, p: spot.potNow / CHIPS_PER_BB }, againstPrice(spot, action, g))
    logDecision('walk', { spot: dealt.spot, st: spot.st, hero: dealt.hero, heroCards: handCards(dealt.f, dealt.hero, dealt.h.hands[dealt.hero]), action, graded: g, hand: dealt.key })
    setSession((s) => ({ ...s, decisions: s.decisions + (g.evLoss !== undefined ? 1 : 0), lost: s.lost + (g.evLoss ?? 0) }))
    if (end) {
      // Locked in: the hand moves on with no feedback.
      void playOn(at, action, false)
      return
    }
    // Work out the rest of the hand while you read the feedback.
    if (spot.st.node.actions[action].kind !== 'fold') {
      const p = walkOn(dealt.h, advance(dealt.f, spot.st, { action })!, currentPolicy(dealt.paint), memo.current, Math.random, hooksFor(dealt))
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

  const carryOn = (override?: number) => {
    const dcs = decisions[at]
    if (!dcs || busy) return
    void playOn(at, override ?? dcs.action, override !== undefined)
  }

  const over = !!ended && at >= items.length
  const counted = useRef<PfState | null>(null)
  useEffect(() => {
    if (over && ended && counted.current !== ended) {
      counted.current = ended
      setSession((s) => ({ ...s, hands: s.hands + 1 }))
    }
  }, [over, ended])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || busy || !dealt) return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON' || tag === 'A') return
      if (peek !== null) {
        if (e.key === 'Escape' || e.key === 'Enter') {
          e.preventDefault()
          setPeek(null)
        }
        return
      }
      const it = items[at]
      if (it?.kind === 'decide' && !decisions[at]) {
        const k = Number(e.key)
        if (k >= 1 && k <= it.spot.st.node.actions.length) decide(k - 1)
      } else if (e.key === 'Enter' || e.key === ' ') {
        if (over) {
          e.preventDefault()
          void deal()
        } else if (it?.kind === 'ask' && answers[at] && !it.sheet) {
          e.preventDefault()
          next()
        } else if (it?.kind === 'ask' && !answers[at] && dealt.paint && it.q.range && e.key === 'Enter') {
          e.preventDefault()
          submitPaint()
        } else if (it?.kind === 'decide' && decisions[at] && dealt.feedback === 'step' && (!decisions[at].review.realize || decisions[at].sign !== null)) {
          e.preventDefault()
          carryOn()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const settingsText = `${progress.detail === 'key' ? 'Key steps' : 'Every step'} · ${progress.rangeInput === 'paint' ? 'paint ranges' : 'type percentages'} · feedback ${progress.feedback === 'step' ? 'after each step' : 'at the end'}`
  const later = dealt && (dealt.feedback !== progress.feedback || dealt.paint !== (progress.rangeInput === 'paint'))

  return (
    <div className="walk">
      <div className="walk-head">
        <p className="walk-stats small">
          <span>
            Hands <b className="num">{session.hands}</b>
          </span>
          <span>
            Estimates close <b className="num">{session.est ? pct(session.close / session.est) : '–'}</b>
          </span>
          <span>
            EV lost per decision <b className="num">{session.decisions ? bbText(session.lost / session.decisions, 2) : '–'}</b>
          </span>
        </p>
        <details className="walk-settings">
          <summary className="small">
            Settings: <span className="muted">{settingsText}</span>
          </summary>
          <div className="walk-settings-body">
            <SettingRow
              label="Detail"
              items={[
                ['key', 'Key steps'],
                ['every', 'Every step'],
              ]}
              on={progress.detail}
              onPick={(v) => setDetail(v as 'key' | 'every')}
            />
            <SettingRow
              label="Range questions"
              items={[
                ['paint', 'Paint the range'],
                ['type', 'Type a percentage'],
              ]}
              on={progress.rangeInput}
              onPick={(v) => setRangeInput(v as 'paint' | 'type')}
            />
            <SettingRow
              label="Feedback"
              items={[
                ['step', 'After each step'],
                ['end', 'At the end of the hand'],
              ]}
              on={progress.feedback}
              onPick={(v) => setFeedback(v as FeedbackMode)}
            />
            <p className="muted small" style={{ margin: 0 }}>
              Detail applies from the next question; range questions and feedback from the next hand{later ? ' (this hand keeps the old ones)' : ''}.
            </p>
          </div>
        </details>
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
          ctx={{
            dealt,
            items,
            at,
            answers,
            decisions,
            ended: over ? ended : null,
            hide: dealt.feedback === 'end' && !over,
            busy,
            trail,
            baseView,
            marksNow,
            brush,
            peek,
            onMarks: (m) => setDraft({ at, marks: m }),
            onBrush: setBrush,
            onSubmitPaint: submitPaint,
            onAnswer: answer,
            onNext: next,
            onDecide: decide,
            onSign: answerSign,
            onCarryOn: carryOn,
            onDeal: () => void deal(),
            onPeek: setPeek,
          }}
        />
      )}
      {busy && !dealt && (
        <p className="muted" role="status">
          {busy}
        </p>
      )}
      {onExit && (
        <div className="btn-row" style={{ marginTop: 14 }}>
          <button className="btn btn-ghost btn-sm" onClick={onExit}>
            ← Change drill
          </button>
        </div>
      )}
    </div>
  )
}

function SettingRow({ label, items, on, onPick }: { label: string; items: [string, string][]; on: string; onPick: (v: string) => void }) {
  return (
    <div className="btn-row small">
      <span className="muted">{label}:</span>
      {items.map(([id, text]) => (
        <button key={id} className={`chip${on === id ? ' on' : ''}`} aria-pressed={on === id} onClick={() => onPick(id)}>
          {text}
        </button>
      ))}
    </div>
  )
}

// ---------- The hand: one stable screen ----------

interface Ctx {
  dealt: Dealt
  items: Item[]
  at: number
  answers: Record<number, Answer>
  decisions: Record<number, Decision>
  /** The final state once the hand is over. */
  ended: PfState | null
  /** End-of-hand feedback while the hand is on: no true value is shown anywhere. */
  hide: boolean
  busy: string | null
  trail: BeliefTrail | null
  baseView: (i: number) => ClassView | null
  marksNow: number[]
  brush: Brush
  peek: number | null
  onMarks: (m: number[]) => void
  onBrush: (b: Brush) => void
  onSubmitPaint: () => void
  onAnswer: (i: number, v: number, marks?: number[]) => void
  onNext: () => void
  onDecide: (a: number) => void
  onSign: (v: number) => void
  onCarryOn: (override?: number) => void
  onDeal: () => void
  onPeek: (i: number | null) => void
}

const painted = (ctx: Ctx, it: Item): boolean => it.kind === 'ask' && !!it.q.range && ctx.dealt.paint

function HandView({ ctx }: { ctx: Ctx }) {
  const { dealt, items, at, answers, ended } = ctx
  const { h, index, f } = dealt
  const names = h.names
  const hero = h.hero
  const villain = (1 - hero) as 0 | 1
  const heroCards = holeOf(f, hero, h.hands[hero])
  const last = ended ? items.length - 1 : Math.min(at, items.length - 1)
  const visible = items.slice(0, last + 1)
  const preflopView = useMemo(() => ({ ...initialState(f), board: [] }), [f])
  let view: PfState = preflopView
  let pfUpto = -1
  for (const it of visible) {
    if (it.kind !== 'street' && it.kind !== 'decide' && it.pfStep !== undefined) pfUpto = Math.max(pfUpto, it.pfStep)
    if (it.st) view = it.st
    if (it.kind === 'decide') view = it.spot.st
  }
  if (ended) {
    view = ended
    pfUpto = 99
  }
  const shown: [number[] | null, number[] | null] = [null, null]
  shown[hero] = heroCards
  if (ended) shown[villain] = holeOf(f, villain, h.hands[villain])
  const potNow = view.pot + view.invested[0] + view.invested[1]
  const toCall = view.invested[villain] - view.invested[hero]
  const pfActs = useMemo(() => preflopActs(h, dealt.pre, pfUpto), [h, dealt.pre, pfUpto])
  const segs = view.board.length ? postflopSegs(h, view) : []

  // The range panel: the painter while a painted range question waits; the comparison after one (step feedback).
  const cur = items[at]
  const painting = !ended && ctx.peek === null && !!cur && painted(ctx, cur) && !answers[at]
  const [openRange, setOpenRange] = useState(false)
  const [openLedger, setOpenLedger] = useState(false)
  const rangeOpen = openRange || painting || compareRow(ctx) >= 0

  return (
    <div className="ws">
      <div className="ws-title">
        <h3>
          {index.spot.label} · you are {names[hero]}
        </h3>
        <span className="tag">
          Work it out{dealt.ev ? '' : ' · no EVs on this flop'}
          {dealt.feedback === 'end' ? ' · feedback at the end' : ''}
        </span>
      </div>
      <div className="ws-bar" aria-label="The hand">
        <span className="ws-bar-board">{view.board.length ? <Cards cards={view.board} size="sm" /> : <span className="muted small">Preflop</span>}</span>
        <span className="ws-bar-you">
          <span className="muted small">You</span> <Cards cards={heroCards} size="sm" />
        </span>
        <span className="ws-bar-pot small">
          {view.board.length ? (
            <>
              Pot <b className="num">{fmtChips(potNow)}</b>
              {toCall > 0 && (
                <>
                  {' '}
                  · <b className="num">{fmtChips(toCall)}</b> to call
                </>
              )}
            </>
          ) : (
            <>
              Pot at the flop <b className="num">{fmtChips(f.pot)}</b>
            </>
          )}
        </span>
      </div>
      <div className="ws-table">
        <PostflopTable st={view} players={names} bottom={names[hero]} viewing={null} shown={shown} />
        <p className="ws-line small">
          <span>
            <b>Preflop</b> {pfActs.join(' · ') || '…'}
          </span>
          {segs.map((s, i) => (
            <span key={i}>
              {' — '}
              <b>
                {streetName(s.street)} {s.cards.map(cardText).join('')}
              </b>
              {s.acts.length ? `: ${s.acts.join(' · ')}` : ''}
            </span>
          ))}
        </p>
      </div>
      <div className="ws-step">
        <StepArea ctx={ctx} />
      </div>
      <aside className="ws-side">
        <section className={`ws-sec${rangeOpen ? '' : ' closed'}`}>
          <button type="button" className="ws-sec-head" aria-expanded={rangeOpen} onClick={() => setOpenRange(!rangeOpen)}>
            <span>{painting ? `Mark ${names[villain]}’s hands` : ctx.trail ? `${names[villain]}’s range, as you have it` : `${names[villain]}’s range`}</span>
            <span className="ws-sec-caret" aria-hidden>
              ▾
            </span>
          </button>
          <div className="ws-body">
            <RangeSide ctx={ctx} />
          </div>
        </section>
        <section className={`ws-sec${openLedger ? '' : ' closed'}`}>
          <button type="button" className="ws-sec-head" aria-expanded={openLedger} onClick={() => setOpenLedger(!openLedger)}>
            <span>Your numbers</span>
            <span className="ws-sec-caret" aria-hidden>
              ▾
            </span>
          </button>
          <div className="ws-body">
            <Ledger ctx={ctx} />
          </div>
        </section>
      </aside>
    </div>
  )
}

// ---------- The opponent's range ----------

function RangeSide({ ctx }: { ctx: Ctx }) {
  const { dealt, items, at, answers, ended, trail } = ctx
  const V = dealt.h.names[1 - dealt.h.hero]
  const cur = items[at]
  const [truthAtEnd, setTruthAtEnd] = useState(false)
  if (!ended && ctx.peek === null && cur?.kind === 'ask' && painted(ctx, cur)) {
    const view = ctx.baseView(at)!
    const a = answers[at]
    if (!a)
      return (
        <Painter
          key={at}
          r={cur.q.range!}
          view={view}
          marks={ctx.marksNow}
          onMarks={ctx.onMarks}
          brush={ctx.brush}
          onBrush={ctx.onBrush}
          order={cur.q.street === 'preflop' ? strengthOrder(dealt.pre.eq) : null}
          submitLabel={ctx.hide ? 'Lock it in' : 'Check'}
          onSubmit={ctx.onSubmitPaint}
        />
      )
  }
  // After a painting with feedback per step: the comparison, while that step (or its worksheet) is current.
  {
    const k = compareRow(ctx)
    const it = items[k]
    if (k >= 0 && it?.kind === 'ask' && answers[k]?.marks) {
      return (
        <div>
          <p className="small" style={{ margin: '0 0 6px' }}>
            Your painting against the solver: <b>{it.q.range!.invert ? 'hands that continue' : `hands that ${it.q.range!.target}`}</b>.
          </p>
          <PaintCompare view={ctx.baseView(k)!} marks={answers[k].marks!} truth={it.q.range!.truth} label="Your painting against the solver" />
        </div>
      )
    }
  }
  const last = ended ? items.length - 1 : at
  const visibleRow = (i: number) => i <= last && (items[i].kind !== 'ask' || !!answers[i])
  const trueRows = items.flatMap((it, i) => ((it.kind === 'note' || it.kind === 'ask') && it.row && visibleRow(i) ? [it.row] : []))
  if (trail && !(ended && truthAtEnd)) {
    const rows = trail.rows.filter((r) => visibleRow(r.index))
    return (
      <>
        {ended && <TruthToggle truth={truthAtEnd} onPick={setTruthAtEnd} />}
        <RangeView rows={rows} name={V} note="As you have painted it: the hands you excluded stay out, and actions you were not asked about follow the solution." />
      </>
    )
  }
  return (
    <>
      {ended && trail && <TruthToggle truth={truthAtEnd} onPick={setTruthAtEnd} />}
      <RangeView rows={trueRows} name={V} />
    </>
  )
}

/** The painting whose comparison the range panel shows (feedback after each step), or −1. */
function compareRow(ctx: Ctx): number {
  const { items, at, answers, ended } = ctx
  const cur = items[at]
  if (ended || ctx.hide || ctx.peek !== null || !cur) return -1
  if (cur.kind === 'ask' && answers[at]?.marks) return at
  if (cur.kind === 'decide' || (cur.kind === 'ask' && cur.sheet)) return lastPaintedRow(ctx)
  return -1
}

function lastPaintedRow(ctx: Ctx): number {
  const k = ctx.items[ctx.at]?.kind === 'decide' ? ctx.at : decideAfter(ctx.items, ctx.at)
  if (k < 0) return -1
  const rows = sheetOf(ctx.items, k).filter((j) => ctx.answers[j]?.marks)
  return rows.length ? rows[rows.length - 1] : -1
}

function TruthToggle({ truth, onPick }: { truth: boolean; onPick: (t: boolean) => void }) {
  return (
    <div className="btn-row small" style={{ marginBottom: 8 }}>
      <button className={`chip${!truth ? ' on' : ''}`} aria-pressed={!truth} onClick={() => onPick(false)}>
        As you had it
      </button>
      <button className={`chip${truth ? ' on' : ''}`} aria-pressed={truth} onClick={() => onPick(true)}>
        The true range
      </button>
    </div>
  )
}

const ONES = Array.from({ length: 169 }, () => [1])

function RangeView({ rows, name, note }: { rows: FunnelRow[]; name: string; note?: string }) {
  const [pick, setPick] = useState<{ n: number; i: number } | null>(null)
  if (!rows.length) return <p className="muted small">Their range shows here.</p>
  const idx = pick && pick.n === rows.length ? pick.i : rows.length - 1
  const r = rows[idx]
  const go = (i: number) => setPick({ n: rows.length, i: Math.max(0, Math.min(rows.length - 1, i)) })
  return (
    <div className="rv">
      <div className="rv-head">
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => go(idx - 1)} disabled={idx <= 0} aria-label="Earlier">
          ‹
        </button>
        <div className="rv-label">
          <span>{r.label}</span>
          <span className="num muted small">
            {r.share !== undefined ? `${pct(r.share)} → ` : ''}
            {fmtN(r.combos)} combos · {idx + 1}/{rows.length}
          </span>
        </div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => go(idx + 1)} disabled={idx >= rows.length - 1} aria-label="Later">
          ›
        </button>
      </div>
      <StrategyGrid strategy={ONES} colours={['var(--info)']} order={[0]} reach={r.grid} rangeHeight label={`${name} range: ${r.label}`} />
      {r.types && (
        <>
          <TypeBar types={r.types} />
          <TypeLegend />
        </>
      )}
      <p className="muted small" style={{ margin: '4px 0 0' }}>
        {note ?? `Each cell fills by how much of that hand is still in ${name}’s range (your cards and the board removed).`}
      </p>
    </div>
  )
}

// ---------- Your numbers ----------

const LEDGER_LABEL: Record<QKind, string> = {
  pfShare: 'Their preflop range',
  pfEquity: 'Preflop equity',
  share: 'Their range',
  bucket: 'What their range holds',
  equity: 'Your equity',
  beats: 'Share that beats you',
  price: 'The price',
  foldEq: 'Fold equity',
  realize: 'More or less than equity',
}
const MARK: Record<EstGrade, { sym: string; tone: string; word: string }> = {
  close: { sym: '✓', tone: 'good', word: 'close' },
  near: { sym: '≈', tone: 'warn', word: 'in the right area' },
  off: { sym: '✗', tone: 'bad', word: 'off' },
}

function askLabel(it: AskItem, V: string): string {
  if ((it.q.kind === 'share' || it.q.kind === 'pfShare') && it.row) return `${V}: ${it.row.label.replace(/ on the \w+$/, '').toLowerCase()}`
  return LEDGER_LABEL[it.q.kind]
}

function Ledger({ ctx }: { ctx: Ctx }) {
  const { dealt, items, at, answers, decisions, ended, hide } = ctx
  const V = dealt.h.names[1 - dealt.h.hero]
  const box = useRef<HTMLDivElement>(null)
  const last = ended ? items.length - 1 : Math.min(at, items.length - 1)
  const lines: ReactNode[] = items.slice(0, last + 1).flatMap((it, i): ReactNode[] => {
    if (it.kind === 'street') {
      return [
        <li key={i} className="lg-street">
          {it.street === 'preflop' ? 'Preflop' : `${streetName(it.street)} ${it.cards.map(cardText).join('')}`}
        </li>,
      ]
    } else if (it.kind === 'note') {
      const text = hide ? (it.plain ?? it.text) : it.text
      const value = it.sheet && !(hide && it.sheet.secret) ? pct(it.sheet.value) : null
      return [
        <li key={i}>
          <button type="button" className={`lg-line note${ctx.peek === i ? ' on' : ''}`} onClick={() => ctx.onPeek(i)} title={text}>
            <span className="lg-label">{it.sheet ? `${LEDGER_LABEL[it.sheet.kind]} (worked)` : text}</span>
            {value && <span className="lg-val num">{value}</span>}
          </button>
        </li>,
      ]
    } else if (it.kind === 'ask') {
      const a = answers[i]
      if (!a) return []
      const m = MARK[a.grade]
      const valueOf = (x: number) => (it.q.unit === '%' ? pct(x) : (it.q.choices?.find((c) => c.value === x)?.label ?? String(x)))
      return [
        <li key={i}>
          <button type="button" className={`lg-line${ctx.peek === i ? ' on' : ''}`} onClick={() => ctx.onPeek(i)}>
            <span className="lg-label">{askLabel(it, V)}</span>
            <span className="lg-val num">{valueOf(a.value)}</span>
            {hide ? (
              <span className="lg-true muted">locked</span>
            ) : (
              <span className={`lg-true num ${m.tone}`} aria-label={`true ${valueOf(it.q.answer)}, ${m.word}`}>
                {valueOf(it.q.answer)} {m.sym}
              </span>
            )}
          </button>
        </li>,
      ]
    } else {
      const d = decisions[i]
      if (!d) return []
      const node = it.spot.st.node as PfDecision
      const lab = (a: number) => actionLabel(node.actions[a], it.spot.st, dealt.hero)
      const g = d.review.graded
      const best = g.best ?? g.mix.indexOf(Math.max(...g.mix))
      const tone = GRADE_INFO[g.grade].tone
      const ok = d.sign !== null && d.review.realize ? d.sign === d.review.realize.answer : null
      return [
        <li key={i}>
          <button type="button" className={`lg-line decision${ctx.peek === i ? ' on' : ''}`} onClick={() => ctx.onPeek(i)}>
            <span className="lg-label">You: {lab(d.action)}</span>
            {hide ? (
              <span className="lg-true muted">locked</span>
            ) : (
              <span className={`lg-true num ${tone}`}>
                {g.evLoss !== undefined ? (g.evLoss < 0.005 ? `best ✓` : `best ${lab(best).toLowerCase()} · −${g.evLoss.toFixed(2)}bb`) : `${pct(g.freq)} freq.`}
              </span>
            )}
          </button>
        </li>,
        ...(ok === null
          ? []
          : [
              <li key={`${i}r`}>
                <button type="button" className="lg-line" onClick={() => ctx.onPeek(i)}>
                  <span className="lg-label">More or less than equity</span>
                  <span className={`lg-true ${ok ? 'good' : 'bad'}`}>{ok ? 'right ✓' : 'wrong ✗'}</span>
                </button>
              </li>,
            ]),
      ]
    }
  })
  const n = lines.length
  useEffect(() => {
    const el = box.current
    if (el) el.scrollTop = el.scrollHeight
  }, [n])
  return (
    <div className="ledger" ref={box}>
      <ol>{lines}</ol>
      {hide && <p className="muted small" style={{ margin: '6px 0 0' }}>The true numbers show when the hand is over.</p>}
    </div>
  )
}

// ---------- The current step ----------

function StepArea({ ctx }: { ctx: Ctx }) {
  const { items, at, ended, peek } = ctx
  const ref = useRef<HTMLDivElement>(null)
  // Keep the step that waits for you in view (on a phone it can be below the table).
  const over = !!ended
  useEffect(() => {
    // At the end of the hand, from the top of the debrief or summary.
    ref.current?.scrollIntoView({ block: over ? 'start' : 'nearest' })
  }, [at, peek, over])
  if (peek !== null) return <div ref={ref}><PeekCard ctx={ctx} i={peek} /></div>
  if (ended) {
    return (
      <div ref={ref} className="ws-card">
        {ctx.trail && <Debrief ctx={ctx} />}
        <HandSummary ctx={ctx} st={ended} />
      </div>
    )
  }
  const it = items[at]
  if (!it) return <div ref={ref} className="ws-card muted">{ctx.busy ?? 'Playing on…'}</div>
  if (it.kind === 'decide' || (it.kind === 'ask' && it.sheet)) {
    const k = it.kind === 'decide' ? at : decideAfter(items, at)
    return (
      <div ref={ref}>
        <Worksheet ctx={ctx} k={k} live />
      </div>
    )
  }
  if (it.kind === 'ask') return <div ref={ref}><AskCard ctx={ctx} i={at} /></div>
  return <div ref={ref} className="ws-card muted">{ctx.busy ?? '…'}</div>
}

/** What happened since your last step (opponent actions told rather than asked, new cards). */
function Recent({ ctx, i }: { ctx: Ctx; i: number }) {
  const { items, hide } = ctx
  const out: string[] = []
  for (let j = i - 1; j >= 0; j--) {
    const it = items[j]
    if (isBlocking(it)) break
    if (it.kind === 'street') {
      if (it.street !== 'preflop') out.unshift(`${streetName(it.street)}: ${it.cards.map(cardText).join(' ')}.`)
    }
    else if (it.kind === 'note' && !it.sheet) out.unshift(hide ? (it.plain ?? it.text) : it.text)
  }
  if (!out.length) return null
  return (
    <ul className="ws-recent small">
      {out.slice(-4).map((t, k) => (
        <li key={k}>{t}</li>
      ))}
    </ul>
  )
}

function PctForm({ label, onValue, autoFocus = true }: { label: string; onValue: (v: number) => void; autoFocus?: boolean }) {
  const [text, setText] = useState('')
  const submit = () => {
    const raw = Number(text.replace('−', '-').replace('%', '').replace(',', '.').trim())
    if (!text.trim() || !Number.isFinite(raw)) return
    onValue(Math.max(0, Math.min(1, raw / 100)))
  }
  return (
    <form
      className="btn-row pct-form"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <input className="field" style={{ width: 90 }} inputMode="decimal" autoFocus={autoFocus} value={text} onChange={(e) => setText(e.target.value)} aria-label={label} />
      <span className="muted">%</span>
      <button className="btn btn-sm btn-primary" type="submit" disabled={!text.trim()}>
        Check
      </button>
    </form>
  )
}

const valueText = (q: Question, v: number) => (q.unit === '%' ? pct(v) : (q.choices?.find((c) => c.value === v)?.label ?? String(v)))

function AskCard({ ctx, i }: { ctx: Ctx; i: number }) {
  const it = ctx.items[i] as AskItem
  const q = it.q
  const a = ctx.answers[i]
  const paint = painted(ctx, it)
  return (
    <div className="ws-card current">
      <Recent ctx={ctx} i={i} />
      <div className="ws-card-head">
        <span className="tag">{streetName(q.street)}</span> <span className="muted small">{KIND_LABEL[q.kind]}</span>
      </div>
      <p className="step-q">{paint ? q.range!.prompt : q.text}</p>
      {!a ? (
        paint ? (
          <p className="muted small paint-hint">
            Mark them on the grid under “Mark {ctx.dealt.h.names[1 - ctx.dealt.h.hero]}’s hands”: All, Some (counts half) or None, by clicking or dragging. Only hands still in their range can be
            marked.
          </p>
        ) : q.unit === 'choice' ? (
          <div className="btn-row">
            {q.choices!.map((c) => (
              <button key={c.value} className="btn btn-sm" onClick={() => ctx.onAnswer(i, c.value)}>
                {c.label}
              </button>
            ))}
          </div>
        ) : (
          <PctForm key={i} label={q.text} onValue={(v) => ctx.onAnswer(i, v)} />
        )
      ) : (
        <>
          <AnswerResult ctx={ctx} i={i} />
          <button className="btn btn-sm btn-primary" autoFocus onClick={ctx.onNext} style={{ marginTop: 10 }}>
            Next →
          </button>
        </>
      )}
    </div>
  )
}

/** The result of an answered question: "Locked in" while the truth is hidden, else the graded result. */
function AnswerResult({ ctx, i, full }: { ctx: Ctx; i: number; full?: boolean }) {
  const it = ctx.items[i] as AskItem
  const a = ctx.answers[i]
  if (ctx.hide) return <LockedIn text={it.q.range && a.marks ? lockedPaint(it.q, a) : valueText(it.q, a.value)} />
  if (a.marks && it.q.range) return <PaintResult ctx={ctx} i={i} full={full} />
  return <EstimateResult q={it.q} given={a} />
}

const lockedPaint = (q: Question, a: Answer) => (q.range!.invert ? `${pct(1 - a.value)} continue, so they fold ${pct(a.value)}` : `${pct(a.value)} of their range`)

function LockedIn({ text }: { text: string }) {
  return (
    <p className="locked">
      Locked in: <b>{text}</b>
    </p>
  )
}

const EST_INFO: Record<EstGrade, { label: string; tone: 'good' | 'warn' | 'bad' }> = {
  close: { label: 'Close', tone: 'good' },
  near: { label: 'In the right area', tone: 'warn' },
  off: { label: 'Off', tone: 'bad' },
}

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

const names = (cs: number[], total: number) => `${cs.map((c) => HAND_CLASSES[c].name).join(', ')}${total > cs.length ? ` and ${total - cs.length} more (see the grid)` : ''}`

/** A painting graded: your share against the solver's, the accuracy hand by hand, too wide and missed. */
function PaintResult({ ctx, i, full }: { ctx: Ctx; i: number; full?: boolean }) {
  const it = ctx.items[i] as AskItem
  const q = it.q
  const r = q.range!
  const a = ctx.answers[i]
  const view = ctx.baseView(i)!
  const info = EST_INFO[a.grade]
  const acc = paintAccuracy(view, a.marks!, r.truth)
  const miss = paintMisses(view, a.marks!, r.truth)
  const lw = lineWords(q, a.value)
  const target = r.invert ? 'continue' : r.target
  return (
    <div className={`step-result tone-${info.tone}`}>
      <div>
        <strong>{info.label}</strong>
        <span className="muted">
          {' '}
          ·{' '}
          {r.invert
            ? `you marked ${pct(1 - a.value)} as continuing, so they fold ${pct(a.value)}; in truth they fold ${pct(q.answer)}`
            : `you marked ${pct(a.value)} of their range; the solver’s share is ${pct(q.answer)}`}
          {` (${errorWords(q, a.value).toLowerCase()})`}
        </span>
      </div>
      <p style={{ margin: '6px 0 0' }}>
        Hand by hand: <b>{pct(acc)}</b> accurate <span className="muted small">(1 − the combo-weighted gap between your marks and the solver’s share for each hand)</span>
      </p>
      {miss.tooWide.length > 0 && (
        <p className="paint-list">
          <i className="swatch ring-wide" /> <b>Too wide</b> <span className="muted">(you marked them; they {target} with them 25% of the time or less):</span> {names(miss.tooWide, miss.tooWideCount)}
        </p>
      )}
      {miss.missed.length > 0 && (
        <p className="paint-list">
          <i className="swatch ring-missed" /> <b>Missed</b> <span className="muted">(you left them out; they {target} with them 75% of the time or more):</span> {names(miss.missed, miss.missedCount)}
        </p>
      )}
      {!miss.tooWide.length && !miss.missed.length && <p className="paint-list muted">No hand marked against a clear “no”, and none left out against a clear “yes”.</p>}
      {lw && <p className={`line-verdict ${lw.ok ? 'good' : 'bad'}`}>{lw.text}</p>}
      <ul>
        {q.working.filter(Boolean).map((w, j) => (
          <li key={j}>{w}</li>
        ))}
      </ul>
      {full && <PaintCompare view={view} marks={a.marks!} truth={r.truth} label="Your painting against the solver" />}
      {full && ctx.trail && it.row && <BeliefVsTrue ctx={ctx} i={i} />}
    </div>
  )
}

/** End-of-hand feedback: their range after the action as you had it, against the true one. */
function BeliefVsTrue({ ctx, i }: { ctx: Ctx; i: number }) {
  const it = ctx.items[i] as AskItem
  const mine = ctx.trail!.rows.find((r) => r.index === i)
  if (!mine || !it.row) return null
  return (
    <div className="bvt">
      <div className="why-title" style={{ marginTop: 10 }}>
        Their range after this action
      </div>
      <div className="bvt-grids">
        <div>
          <div className="small">
            As you had it · <span className="num">{fmtN(mine.combos)}</span> combos
          </div>
          <StrategyGrid strategy={ONES} colours={['var(--info)']} order={[0]} reach={mine.grid} rangeHeight label="Their range as you had it" />
          {mine.types && <TypeBar types={mine.types} />}
        </div>
        <div>
          <div className="small">
            True · <span className="num">{fmtN(it.row.combos)}</span> combos
          </div>
          <StrategyGrid strategy={ONES} colours={['var(--info)']} order={[0]} reach={it.row.grid} rangeHeight label="Their true range" />
          {it.row.types && <TypeBar types={it.row.types} />}
        </div>
      </div>
    </div>
  )
}

// ---------- Decisions: one worksheet ----------

function Worksheet({ ctx, k, live }: { ctx: Ctx; k: number; live: boolean }) {
  const { dealt, items, at, busy } = ctx
  const it = items[k] as Extract<Item, { kind: 'decide' }>
  const spot = it.spot
  const st = spot.st
  const node = st.node as PfDecision
  const labels = node.actions.map((a) => actionLabel(a, st, dealt.hero))
  const colours = pfColours(node.actions)
  const rows = sheetOf(items, k)
  const dcs = ctx.decisions[k]
  const rowsDone = !live || at === k
  const asking = dcs && dcs.review.realize && dcs.sign === null
  const showTruth = !ctx.hide
  return (
    <div className={`ws-card worksheet${live ? ' current' : ''}`}>
      {live && <Recent ctx={ctx} i={rows[0] ?? k} />}
      <div className="ws-card-head">
        <span className="tag">{streetName(spot.street)}</span>{' '}
        <strong>
          Your decision
          {spot.toCall > 0 ? `: ${bbText(spot.toCall / CHIPS_PER_BB)} to call into ${bbText(spot.potNow / CHIPS_PER_BB)}` : `: pot ${bbText(spot.potNow / CHIPS_PER_BB)}`}
        </strong>
      </div>
      <div className="ws-rows">
        {rows.map((j) => (
          <SheetRow key={j} ctx={ctx} i={j} live={live} />
        ))}
      </div>
      <div className="btn-row ws-actions">
        {node.actions.map((_, i) => (
          <button
            key={i}
            className={`btn act-btn${dcs?.action === i ? ' chosen' : ''}`}
            style={{ borderColor: colours[i] }}
            disabled={!live || !rowsDone || !!dcs || !!busy}
            autoFocus={live && rowsDone && !dcs && i === 0}
            onClick={() => ctx.onDecide(i)}
          >
            <span className="q-key">{i + 1}</span> {labels[i]}
            {dcs && !asking && showTruth && <span className="num muted"> · {pct(dcs.review.graded.mix[i])}</span>}
          </button>
        ))}
      </div>
      {live && !rowsDone && <p className="muted small" style={{ margin: '6px 0 0' }}>Work out the rows above first; then choose.</p>}
      {dcs && ctx.hide && <LockedIn text={`${labels[dcs.action].toLowerCase()}${busy ? ' (playing on…)' : ''}`} />}
      {live && asking && (
        <div style={{ marginTop: 10 }}>
          <p className="step-q">{dcs.review.realize!.text}</p>
          <div className="btn-row">
            {dcs.review.realize!.choices!.map((c) => (
              <button key={c.value} className="btn btn-sm" autoFocus={c.value === 1} onClick={() => ctx.onSign(c.value)}>
                {c.label}
              </button>
            ))}
          </div>
        </div>
      )}
      {dcs && !asking && showTruth && <Feedback spot={spot} labels={labels} dcs={dcs} live={live} busy={!!busy} onCarryOn={ctx.onCarryOn} />}
    </div>
  )
}

function SheetRow({ ctx, i, live }: { ctx: Ctx; i: number; live: boolean }) {
  const it = ctx.items[i]
  if (it.kind === 'note') {
    const s = it.sheet!
    const secret = s.secret && ctx.hide
    return (
      <div className="ws-row done worked">
        <div className="ws-row-head">
          <span className="ws-row-label">{KIND_LABEL[s.kind]}</span>
          <span className="ws-row-val num">{secret ? '' : pct(s.value)}</span>
        </div>
        <p className="ws-row-q muted small">{secret ? (it.plain ?? '') : it.text}</p>
      </div>
    )
  }
  if (it.kind !== 'ask') return null
  const q = it.q
  const a = ctx.answers[i]
  const current = live && i === ctx.at && !a
  const paint = painted(ctx, it)
  const m = a ? MARK[a.grade] : null
  return (
    <div className={`ws-row${current ? ' current' : ''}${a ? ' done' : ''}`}>
      <div className="ws-row-head">
        <span className="ws-row-label">{KIND_LABEL[q.kind]}</span>
        {a && (
          <span className="ws-row-val num">
            {paint && q.range!.invert ? `they fold ${pct(a.value)}` : pct(a.value)}
            {!ctx.hide && (
              <span className={`ws-row-true ${m!.tone}`}>
                {' '}
                · true {pct(q.answer)} {m!.sym}
              </span>
            )}
          </span>
        )}
      </div>
      <p className="ws-row-q small">{paint ? q.range!.prompt : q.text}</p>
      {current ? (
        paint ? (
          <p className="muted small paint-hint">Mark the hands that continue on the grid under “Mark {ctx.dealt.h.names[1 - ctx.dealt.h.hero]}’s hands”; fold equity is the rest.</p>
        ) : (
          <PctForm key={i} label={q.text} onValue={(v) => ctx.onAnswer(i, v)} />
        )
      ) : a ? (
        ctx.hide ? (
          <LockedIn text={paint && a.marks ? lockedPaint(q, a) : pct(a.value)} />
        ) : (
          <details className="ws-why">
            <summary className="small">Why</summary>
            <AnswerResult ctx={ctx} i={i} />
          </details>
        )
      ) : (
        <p className="muted small" style={{ margin: 0 }}>
          After the row above.
        </p>
      )}
    </div>
  )
}

function Feedback({
  spot,
  labels,
  dcs,
  live,
  busy,
  onCarryOn,
}: {
  spot: DecisionSpot
  labels: string[]
  dcs: Decision
  live: boolean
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
      {live && (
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

// ---------- A past step, opened from the ledger ----------

function PeekCard({ ctx, i }: { ctx: Ctx; i: number }) {
  const it = ctx.items[i]
  const back = (
    <button className="btn btn-sm" autoFocus onClick={() => ctx.onPeek(null)}>
      ← Back to the hand
    </button>
  )
  let body: ReactNode = null
  if (it.kind === 'decide') {
    body = <Worksheet ctx={ctx} k={i} live={false} />
  } else if (it.kind === 'ask') {
    const a = ctx.answers[i]
    body = (
      <div className="ws-card">
        <div className="ws-card-head">
          <span className="tag">{streetName(it.q.street)}</span> <span className="muted small">{KIND_LABEL[it.q.kind]}</span>
        </div>
        <p className="step-q">{painted(ctx, it) ? it.q.range!.prompt : it.q.text}</p>
        {a ? <AnswerResult ctx={ctx} i={i} full /> : <p className="muted">Not answered yet.</p>}
      </div>
    )
  } else if (it.kind === 'note') {
    body = (
      <div className="ws-card">
        <div className="ws-card-head">
          <span className="tag">{streetName(it.street)}</span>
        </div>
        <p style={{ margin: 0 }}>{ctx.hide ? (it.plain ?? it.text) : it.text}</p>
      </div>
    )
  }
  return (
    <div className="peek">
      <div className="btn-row peek-bar">
        {back}
        <span className="muted small">A past step{ctx.ended ? '' : '; the hand waits where you left it'}.</span>
      </div>
      {body}
    </div>
  )
}

// ---------- The end of the hand ----------

function typeMixText(t: Record<HandType, number>): string {
  const tot = HAND_TYPES.reduce((s, k) => s + t[k], 0)
  if (tot <= 0) return '–'
  return HAND_TYPES.filter((k) => t[k] / tot >= 0.05)
    .map((k) => `${HAND_TYPE_LABEL[k].toLowerCase()} ${pct(t[k] / tot)}`)
    .join(', ')
}

const signedPts = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(Math.round(x * 100))} pts`

/** End-of-hand feedback: per decision, where the numbers came from; one sentence naming the first number that was off. */
function Debrief({ ctx }: { ctx: Ctx }) {
  const { dealt, items, answers, decisions, trail } = ctx
  const V = dealt.h.names[1 - dealt.h.hero]
  const steps: ChainStep[] = []
  const chains: DecisionChain[] = []
  items.forEach((it, i) => {
    if (it.kind === 'ask' && answers[i]) steps.push({ index: i, street: it.q.street, kind: it.q.kind, given: answers[i].value, truth: it.q.answer, grade: answers[i].grade })
    if (it.kind === 'decide' && decisions[i]) {
      const b = trail!.before[i]
      if (!b || b.kind !== 'post') return
      const sheet = sheetOf(items, i).flatMap((j) => {
        const x = items[j]
        return x.kind === 'ask' ? [{ q: x.q, given: answers[j]?.value ?? null }] : []
      })
      chains.push(decisionChain(dealt.h, i, it.spot, b.w, sheet, decisions[i].action, decisions[i].review.graded))
    }
  })
  const verdict = debriefVerdict(steps, chains)
  return (
    <div className="debrief">
      <div className="why-title">Where it went</div>
      <p className="debrief-verdict">{verdict}</p>
      {trail!.phantom >= 0.5 && (
        <p className="muted small">
          Your preflop picture gave {V} about {fmtN(trail!.phantom)} combos they never hold in this spot (they are outside the solved range); they were left out from the flop on.
        </p>
      )}
      {trail!.emptied.length > 0 && (
        <p className="warn small">
          {trail!.emptied.length === 1 ? 'One of your paintings' : `${trail!.emptied.length} of your paintings`} would have left {V} with no hands at all, so the range before it was kept.
        </p>
      )}
      {chains.map((c) => (
        <ChainCard key={c.index} c={c} V={V} onOpen={() => ctx.onPeek(c.index)} />
      ))}
      <p className="muted small">Open any line under “Your numbers” for the full feedback of that step.</p>
    </div>
  )
}

function ChainCard({ c, V, onOpen }: { c: DecisionChain; V: string; onOpen: () => void }) {
  const e = c.equity
  const eqName = e.kind === 'beats' ? 'Share that beats you' : 'Your equity'
  const loss = c.action.evLoss
  return (
    <div className="chain">
      <div className="chain-head">
        <strong>{streetName(c.street)} decision</strong>
        <button className="btn btn-ghost btn-sm" onClick={onOpen}>
          Open
        </button>
      </div>
      <div className="table-scroll">
        <table className="data chain-table">
          <thead>
            <tr>
              <th />
              <th>You said</th>
              <th>Your range</th>
              <th>True</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>{V}’s range</td>
              <td className="muted">–</td>
              <td className="num">{fmtN(c.range.believed)} combos</td>
              <td className="num">
                {fmtN(c.range.truth)} combos <span className="muted">· {pct(c.range.overlap)} overlap</span>
              </td>
            </tr>
            <tr>
              <td>{eqName}</td>
              <td className="num">{e.given !== null ? pct(e.given) : <span className="muted">–</span>}</td>
              <td className="num">{pct(e.believed)}</td>
              <td className="num">{pct(e.truth)}</td>
            </tr>
            {c.price && (
              <tr>
                <td>The price</td>
                <td className="num">{c.price.given !== null ? pct(c.price.given) : <span className="muted">–</span>}</td>
                <td className="muted">–</td>
                <td className="num">{pct(c.price.truth)}</td>
              </tr>
            )}
            {c.foldEq && (
              <tr>
                <td>Fold equity</td>
                <td className="num">{c.foldEq.given !== null ? pct(c.foldEq.given) : <span className="muted">–</span>}</td>
                <td className="muted">–</td>
                <td className="num">{pct(c.foldEq.truth)}</td>
              </tr>
            )}
            <tr>
              <td>Action</td>
              <td>{c.action.yours}</td>
              <td className="muted">–</td>
              <td className={loss === null ? '' : loss >= 0.1 ? 'bad' : loss >= 0.005 ? 'warn' : 'good'}>
                {c.action.best ?? '–'}
                {loss !== null ? (loss < 0.005 ? ' (yours is as good)' : ` (you gave up ${bbText(loss, 2)})`) : ''}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p className="small" style={{ margin: '6px 0 0' }}>
        {e.kind === 'beats' ? 'Share that beats you' : 'Equity'}: {signedPts(e.believed - e.truth)} from your picture of the range
        {e.given !== null ? `, ${signedPts(e.given - e.believed)} from the estimate itself` : ' (not asked here)'}.
      </p>
      <div className="chain-types small">
        <div>
          <span className="muted">Your range:</span> {typeMixText(c.range.believedTypes)}
          <TypeBar types={c.range.believedTypes} />
        </div>
        <div>
          <span className="muted">True:</span> {typeMixText(c.range.trueTypes)}
          <TypeBar types={c.range.trueTypes} />
        </div>
      </div>
    </div>
  )
}

function HandSummary({ ctx, st }: { ctx: Ctx; st: PfState }) {
  const { dealt, items, answers, decisions, busy, onDeal } = ctx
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
    <div className={`q-feedback hand-summary ${net >= 0 ? 'ok' : 'no'}`} style={{ marginTop: ctx.trail ? 14 : 0 }}>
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
      <div className="btn-row" style={{ marginBottom: 10 }}>
        <button className="btn btn-primary" autoFocus onClick={onDeal} disabled={!!busy}>
          Next hand
        </button>
        <a className="btn btn-ghost" href={link}>
          Replay in the solver
        </a>
      </div>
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
      <div style={{ marginTop: 10 }}>
        <Calibration />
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
