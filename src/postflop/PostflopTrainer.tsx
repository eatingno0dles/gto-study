import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { StrategyGrid } from '../preflop/StrategyGrid'
import { GRADE_INFO, isMiss, spotWeight, type SpotRecord } from '../preflop/trainer'
import { Stat } from '../ui/controls'
import { Panel } from '../ui/lesson'
import { CHIPS_PER_BB, handCards, handCount, type PfDecision, type PfFile } from './format'
import { actionLabel, advance, classOf, fmtChips, gridView, initialState, lineTokens, pfColours, pfOrder, type PfState } from './game'
import { hasEv, loadFlopEv, loadTurnEv } from './ev'
import { MORE_SPOTS, PF_SPOTS, describeLoadError, liveSpots, loadFlop, loadIndex, type PfFlopRecord, type PfIndex } from './load'
import { PostflopTable } from './PostflopTable'
import { Calibration, WorkItOut } from './WorkItOut'
import { setDetail, setFeedback, setRangeInput, useWalkProgress, type FeedbackMode, type RangeInput } from './walkStore'
import { Story, cardText, holeOf, pct, rangesFor } from './trainerParts'
import { decodeRiverTree, handRiverInputs, riverSettings } from './river'
import { cachedRiver, cancelPrefetches, describeRiverError, prefetchHandRivers, solveRiver, warmSolver } from './riverClient'
import {
  dealHands,
  deckDeal,
  explainPf,
  gradePf,
  handOutcome,
  playToHero,
  type RiverSolve,
  playToDecision,
  questionState,
  readHand,
  shuffledDeck,
  weightedIndex,
  type CardDeal,
  type PfGraded,
  type PfQuestion,
  type TrainStreet,
} from './trainer'

// The postflop trainer: a hand dealt from both ranges, played out with the solved strategies up
// to one of your flop or turn decisions. Graded by how often the solution takes your action with
// your exact hand.

type Seat = 'oop' | 'ip'
interface Setup {
  mode: 'single' | 'full' | 'steps'
  spots: string[]
  seats: Seat[]
  streets: TrainStreet[]
  skipPure: boolean
}
interface Prepared {
  q: PfQuestion
  f: PfFile
  index: PfIndex
  weights: [number[], number[]]
  st: PfState & { node: PfDecision }
}
type Records = Record<string, SpotRecord>

const KEY = 'gto-study/postflop-trainer/v1'
const RECENT = 20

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
    // Private mode or full storage: results just are not kept.
  }
}

const recordKey = (spot: string, hero: 0 | 1, street: string) => `${spot}|${hero}|${street}`

/**
 * Puts the solver's EVs on the flop decisions (and, on the turn, that card's decisions) when the
 * library has them for this flop, so answers are graded by EV lost. Optional: without them (or if
 * they fail to load) grading falls back to the solution's frequencies.
 */
async function withEvs(spot: string, rec: PfFlopRecord | undefined, st: PfState): Promise<void> {
  if (!rec || !hasEv(rec)) return
  await loadFlopEv(spot, rec.flop).catch(() => {})
  if (st.board.length >= 4) await loadTurnEv(spot, rec.flop, st.board[3]).catch(() => {})
}
async function prepare(q: PfQuestion): Promise<Prepared> {
  const index = await loadIndex(q.spot)
  const rec = index.flops.find((x) => x.flop === q.flop)
  if (!rec) throw new Error('missing')
  const [f, weights] = await Promise.all([loadFlop(q.spot, rec.file), rangesFor(index)])
  const st = questionState(f, q)
  if (!st) throw new Error('This hand no longer fits the solved tree.')
  await withEvs(q.spot, rec, st)
  return { q, f, index, weights, st }
}

/** Draws a new question: spots you miss more come up more, flops by how often they occur. */
async function makeQuestion(setup: Setup, records: Records): Promise<Prepared> {
  const keys = setup.spots.flatMap((spot) =>
    setup.seats.flatMap((s) => setup.streets.map((street) => ({ spot, hero: (s === 'oop' ? 0 : 1) as 0 | 1, street }))),
  )
  for (let tries = 0; tries < 8; tries++) {
    const k = keys[weightedIndex(keys.map((x) => spotWeight(records[recordKey(x.spot, x.hero, x.street)])), Math.random)]
    const index = await loadIndex(k.spot)
    const rec = index.flops[weightedIndex(index.flops.map((x) => x.share), Math.random)]
    const [f, weights] = await Promise.all([loadFlop(k.spot, rec.file), rangesFor(index)])
    for (let i = 0; i < 12; i++) {
      const r = playToDecision(f, weights, k.hero, k.street, Math.random, { keepPure: setup.skipPure ? 0.25 : 1 })
      if (!r) continue
      const q: PfQuestion = { spot: k.spot, flop: rec.flop, line: r.line, hero: k.hero, hands: r.hands }
      const st = questionState(f, q)
      if (st) {
        await withEvs(k.spot, rec, st)
        return { q, f, index, weights, st }
      }
    }
  }
  throw new Error('Could not deal a hand for this drill. Try adding more spots or streets.')
}

export function PostflopTrainer() {
  const [setup, setSetup] = useState<Setup>({ mode: 'single', spots: [PF_SPOTS[0].id], seats: ['oop', 'ip'], streets: ['flop'], skipPure: true })
  const [records, setRecords] = useState<Records>(loadRecords)
  const [more, setMore] = useState<typeof MORE_SPOTS>([])
  useEffect(() => {
    let on = true
    void liveSpots().then((m) => on && setMore(m))
    return () => {
      on = false
    }
  }, [])
  const [cur, setCur] = useState<Prepared | null>(null)
  const [started, setStarted] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [answer, setAnswer] = useState<{ action: number; graded: PfGraded } | null>(null)
  const [queue, setQueue] = useState<{ q: PfQuestion; due: number }[]>([])
  const [count, setCount] = useState(0)
  const [session, setSession] = useState({ n: 0, good: 0, misses: 0 })
  const ahead = useRef<Promise<Prepared> | null>(null)

  const next = useCallback(async () => {
    setError(null)
    setLoading(true)
    const n = count + 1
    setCount(n)
    try {
      const due = queue.find((x) => x.due <= n)
      let p: Prepared
      if (due) {
        setQueue(queue.filter((x) => x !== due))
        p = await prepare({ ...due.q, review: true })
      } else {
        p = await (ahead.current ?? makeQuestion(setup, records))
      }
      ahead.current = null
      // The old hand and its feedback stay up until the new one is ready.
      setAnswer(null)
      setCur(p)
      // Deal the next hand in the background while this one is answered.
      const pre = makeQuestion(setup, records)
      pre.catch(() => {})
      ahead.current = pre
    } catch (e) {
      ahead.current = null
      setError(e instanceof Error && e.message.length > 20 ? e.message : describeLoadError(e))
    } finally {
      setLoading(false)
    }
  }, [count, queue, setup, records])

  const answerWith = useCallback(
    (action: number) => {
      if (!cur || answer || loading) return
      const { q, f, st } = cur
      const graded = gradePf(st.node, handCount(f, q.hero), q.hands[q.hero], action, st.pot + st.invested[0] + st.invested[1])
      setAnswer({ action, graded })
      const miss = isMiss(graded.grade)
      if (miss && !q.review) setQueue((x) => [...x, { q, due: count + 3 + Math.floor(Math.random() * 4) }])
      setSession((s) => ({
        n: s.n + 1,
        good: s.good + (graded.grade === 'best' || graded.grade === 'correct' ? 1 : 0),
        misses: s.misses + (miss ? 1 : 0),
      }))
      const key = recordKey(q.spot, q.hero, st.street)
      const nextRecords = { ...records, [key]: { recent: [miss ? 0 : 1, ...(records[key]?.recent ?? [])].slice(0, RECENT) } }
      setRecords(nextRecords)
      saveRecords(nextRecords)
    },
    [cur, answer, loading, count, records],
  )

  useEffect(() => {
    if (!started) return
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || !cur) return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return
      if (loading) return
      if (!answer) {
        const k = Number(e.key)
        if (k >= 1 && k <= cur.st.node.actions.length) answerWith(k - 1)
      } else if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault()
        void next()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [started, cur, answer, loading, answerWith, next])

  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v])
  const ready = setup.spots.length > 0 && setup.seats.length > 0 && (setup.mode !== 'single' || setup.streets.length > 0)

  if (!started) {
    return (
      <Panel title="Set up a postflop drill">
        <div className="stack">
          <ChipRow
            label="Mode"
            items={[
              ['single', 'Single decisions'],
              ['full', 'Play full hands'],
              ['steps', 'Work it out'],
            ]}
            on={[setup.mode]}
            onToggle={(v) => setSetup({ ...setup, mode: v as Setup['mode'] })}
          />
          <ChipRow label="Spots" items={PF_SPOTS.map((s) => [s.id, s.label])} on={setup.spots} onToggle={(v) => setSetup({ ...setup, spots: toggle(setup.spots, v) })} />
          {more.length > 0 && (
            <details open={more.some((s) => setup.spots.includes(s.id))}>
              <summary className="muted small" style={{ cursor: 'pointer' }}>
                More spots ({more.length}): other 3-bet pots, 4-bet pots and small-blind calls
              </summary>
              <div style={{ display: 'grid', gap: 8, marginTop: 8 }}>
                {[...new Set(more.map((s) => s.group))].map((g) => (
                  <ChipRow
                    key={g}
                    label={g}
                    items={more.filter((s) => s.group === g).map((s) => [s.id, s.label])}
                    on={setup.spots}
                    onToggle={(v) => setSetup({ ...setup, spots: toggle(setup.spots, v) })}
                  />
                ))}
              </div>
            </details>
          )}
          <ChipRow
            label="Your seat"
            items={[
              ['oop', 'Out of position'],
              ['ip', 'In position'],
            ]}
            on={setup.seats}
            onToggle={(v) => setSetup({ ...setup, seats: toggle(setup.seats, v as Seat) })}
          />
{setup.mode === 'single' && (
            <>
          <ChipRow
            label="Street"
            items={[
              ['flop', 'Flop'],
              ['turn', 'Turn'],
            ]}
            on={setup.streets}
            onToggle={(v) => setSetup({ ...setup, streets: toggle(setup.streets, v as TrainStreet) })}
          />
          <label className="btn-row small" style={{ cursor: 'pointer' }}>
            <input type="checkbox" checked={setup.skipPure} onChange={(e) => setSetup({ ...setup, skipPure: e.target.checked })} />
            <span>Skip most automatic decisions (hands the solution plays one way 97%+ of the time)</span>
          </label>
            </>
          )}
          {setup.mode === 'steps' && <WalkSetup />}
          <div className="btn-row">
            <button
              className="btn btn-primary"
              disabled={!ready}
              onClick={() => {
                ahead.current = null
                setStarted(true)
                if (setup.mode === 'single') void next()
              }}
            >
              Start
            </button>
            <span className="muted small">Keys: 1–5 to answer, Space for the next hand.</span>
          </div>
          <p className="muted small" style={{ margin: 0 }}>
            {setup.mode === 'single'
              ? 'Both players are dealt a real hand from their preflop ranges, and the hand is played out with the solved strategies until it is your turn on the chosen street.'
              : setup.mode === 'full'
                ? 'Both players are dealt a real hand. You make every decision for your seat; your opponent plays the solved strategy for its exact cards, and the hand runs from the flop to a fold or a showdown. Rivers are solved in your browser when they come.'
                : 'A whole hand, from preflop to the end, taken apart into the numbers behind it. After each of your opponent’s actions you estimate what it says about their range, and watch the range narrow; at each of your decisions you estimate your equity, the price and how often a bet gets folds, then decide. Afterwards you see the solver’s EV of every action, and your action’s EV split into where it comes from: their folds, their calls, their raises, and the later streets.'}{' '}
            Each new flop is a 1–3 MB download.
          </p>
        </div>
      </Panel>
    )
  }

  if (setup.mode === 'steps') return <WorkItOut spots={setup.spots} seats={setup.seats} onExit={() => setStarted(false)} />

  if (setup.mode === 'full')
    return (
      <FullHand
        setup={setup}
        records={records}
        onRecords={(r) => {
          setRecords(r)
          saveRecords(r)
        }}
        onExit={() => setStarted(false)}
      />
    )

  return (
    <>
      <div className="stats">
        <Stat label="Hands" value={session.n} />
        <Stat label="Best or correct" value={session.n ? pct(session.good / session.n) : '–'} />
        <Stat label="Misses" value={session.misses} tone={session.misses ? 'bad' : undefined} />
      </div>
      {error && (
        <Panel title="Could not deal a hand">
          <p className="bad" style={{ marginTop: 0 }}>
            {error}
          </p>
          <button className="btn btn-sm" onClick={() => void next()}>
            Try again
          </button>
        </Panel>
      )}
      {!cur && loading && <p className="muted">Dealing…</p>}
      {cur && <Question p={cur} answer={answer} loading={loading} onAnswer={answerWith} onNext={() => void next()} />}
      <div className="btn-row">
        <button
          className="btn btn-ghost btn-sm"
          onClick={() => {
            setStarted(false)
            setCur(null)
            ahead.current = null
          }}
        >
          ← Change drill
        </button>
      </div>
    </>
  )
}

function WalkSetup() {
  const p = useWalkProgress()
  return (
    <>
      <ChipRow
        label="Detail"
        items={[
          ['key', 'Key steps'],
          ['every', 'Every step'],
        ]}
        on={[p.detail]}
        onToggle={(v) => setDetail(v as 'key' | 'every')}
      />
      <p className="muted small" style={{ margin: '-6px 0 0' }}>
        {p.detail === 'key'
          ? 'Key steps: about 6–9 questions a hand. Actions that tell you little are narrated, equity is asked only when something changed, and the price question fades once you get it right five times in a row.'
          : 'Every step: every range question, equity at every decision, the price every time, and whether your hand will make more or less than its equity from here.'}
      </p>
      <ChipRow
        label="Range questions"
        items={[
          ['paint', 'Paint the range'],
          ['type', 'Type a percentage'],
        ]}
        on={[p.rangeInput]}
        onToggle={(v) => setRangeInput(v as RangeInput)}
      />
      <p className="muted small" style={{ margin: '-6px 0 0' }}>
        {p.rangeInput === 'paint'
          ? 'Paint the range: mark the hands in their range that take the action on the 13×13 grid, then see which ones you had too wide and which you missed.'
          : 'Type a percentage: estimate the share of their range that takes the action.'}
      </p>
      <ChipRow
        label="Feedback"
        items={[
          ['step', 'After each step'],
          ['end', 'At the end of the hand'],
        ]}
        on={[p.feedback]}
        onToggle={(v) => setFeedback(v as FeedbackMode)}
      />
      <p className="muted small" style={{ margin: '-6px 0 0' }}>
        {p.feedback === 'step'
          ? 'After each step: every number is checked as soon as you give it, so a mistake is corrected before the next one.'
          : 'At the end of the hand: nothing is checked until the hand is over. Your picture of their range carries forward, so an early mistake keeps costing you; the debrief then shows where it started.'}
      </p>
      <Calibration />
    </>
  )
}

function ChipRow({ label, items, on, onToggle }: { label: string; items: [string, string][]; on: string[]; onToggle: (v: string) => void }) {
  return (
    <div>
      <div className="muted small" style={{ marginBottom: 4 }}>
        {label}
      </div>
      <div className="btn-row">
        {items.map(([id, text]) => (
          <button key={id} className={`chip${on.includes(id) ? ' on' : ''}`} aria-pressed={on.includes(id)} onClick={() => onToggle(id)}>
            {text}
          </button>
        ))}
      </div>
    </div>
  )
}

function Question({
  p,
  answer,
  loading,
  onAnswer,
  onNext,
  full = false,
}: {
  p: Prepared
  answer: { action: number; graded: PfGraded } | null
  loading: boolean
  onAnswer: (a: number) => void
  onNext: () => void
  /** Full-hand mode: the opponent's cards stay hidden and the button continues the hand. */
  full?: boolean
}) {
  const { q, f, index, st } = p
  const players: [string, string] = [index.spot.oop, index.spot.ip]
  const hero = q.hero
  const villain = (1 - hero) as 0 | 1
  const heroCards = holeOf(f, hero, q.hands[hero])
  const villainCards = holeOf(f, villain, q.hands[villain])
  const node = st.node
  const labels = node.actions.map((a) => actionLabel(a, st, hero))
  const colours = pfColours(node.actions)
  const toCall = st.invested[villain] - st.invested[hero]
  const potNow = st.pot + st.invested[0] + st.invested[1]
  const shown: [number[] | null, number[] | null] = [null, null]
  shown[hero] = heroCards
  if (answer && !full) shown[villain] = villainCards

  return (
    <Panel
      title={`${index.spot.label} · you are ${players[hero]}`}
      tag={<span className={`tag${q.review ? ' tag-warn' : ''}`}>{q.review ? 'Review of a miss' : `${st.street[0].toUpperCase()}${st.street.slice(1)}`}</span>}
    >
      <PostflopTable st={st} players={players} bottom={players[hero]} viewing={null} shown={shown} />
      <Story st={st} players={players} hero={hero} heroCards={heroCards}>
        <span className="muted">
          Pot {fmtChips(potNow)}
          {toCall > 0 ? ` · ${fmtChips(toCall)} to call` : ''}
        </span>
      </Story>
      <div className="btn-row" style={{ marginTop: 14, justifyContent: 'center' }}>
        {node.actions.map((_, i) => (
          <button
            key={i}
            className={`btn act-btn${answer?.action === i ? ' chosen' : ''}`}
            style={{ borderColor: colours[i] }}
            disabled={!!answer}
            onClick={() => onAnswer(i)}
          >
            <span className="q-key">{i + 1}</span> {labels[i]}
            {answer && <span className="num muted"> · {pct(answer.graded.mix[i])}</span>}
          </button>
        ))}
      </div>
      {answer && <Feedback p={p} labels={labels} answer={answer} loading={loading} onNext={onNext} villainCards={villainCards} full={full} />}
    </Panel>
  )
}

function Feedback({
  p,
  labels,
  answer,
  loading,
  onNext,
  villainCards,
  full,
}: {
  p: Prepared
  labels: string[]
  answer: { action: number; graded: PfGraded }
  loading: boolean
  onNext: () => void
  villainCards: number[]
  full: boolean
}) {
  const { q, f, index, st, weights } = p
  const hero = q.hero
  const players: [string, string] = [index.spot.oop, index.spot.ip]
  const g = answer.graded
  const info = GRADE_INFO[g.grade]
  const grid = useMemo(() => gridView(f, st, weights[hero]), [f, st, weights, hero])
  const e = useMemo(
    () => explainPf(f, st, q.hands, weights, players, labels, grid?.totals ?? [], Math.random),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [p],
  )
  const heroCards = handCards(f, hero, q.hands[hero])
  const theirRead = readHand(villainCards, st.board)
  const link = `#/solver?${new URLSearchParams({ pf: q.spot, f: q.flop, ...(q.line.length ? { pl: q.line.join('-') } : {}) }).toString()}`
  const best = g.mix.indexOf(Math.max(...g.mix))

  return (
    <div className={`q-feedback ${info.tone === 'good' ? 'ok' : 'no'}`} style={{ marginTop: 14 }}>
      <div className={`q-verdict ${info.tone}`}>
        {info.label}
        <span className="muted" style={{ fontWeight: 500 }}>
          {' '}
          · the solution takes this action {pct(g.freq)} of the time with this hand
          {g.evs && g.evLoss !== undefined && g.best !== undefined
            ? g.evLoss < 0.05
              ? `; worth ${evStr(g.evs[answer.action])}, as much as the best play`
              : `; worth ${evStr(g.evs[answer.action])}, ${g.evLoss.toFixed(2)}bb less than ${labels[g.best].toLowerCase()} (${evStr(g.evs[g.best])})`
            : ''}
        </span>
      </div>
      <p style={{ margin: '6px 0 10px' }}>
        {g.sizeOnly
          ? `The solution does bet or raise this hand, but mostly at another size: ${labels[best].toLowerCase()}. `
          : g.grade !== 'best' && g.mix[best] > 0.5
            ? `Its main play is ${labels[best].toLowerCase()}. `
            : ''}
        {!full && (
          <>
            {players[1 - hero]} held <strong>{villainCards.map(cardText).join(' ')}</strong> ({theirRead.made}).
          </>
        )}
      </p>
      <div className="why">
        <div className="why-title">Why</div>
        <ul>
          {e.points.map((t, i) => (
            <li key={i}>{t}</li>
          ))}
        </ul>
      </div>
      <div className="grid-2" style={{ alignItems: 'start', marginTop: 12 }}>
        {grid ? (
          <StrategyGrid
            strategy={grid.strategy}
            colours={colours(st)}
            order={pfOrder(st.node.actions)}
            reach={grid.reach}
            rangeHeight
            selected={classOf(heroCards[0], heroCards[1])}
            label={`${players[hero]} strategy`}
          />
        ) : (
          <div />
        )}
        <div className="stack small">
          <p className="muted" style={{ margin: 0 }}>
            The grid is your whole range here; your hand class is outlined.{' '}
            {g.basis === 'ev'
              ? 'Answers are graded by the EV you give up against the best action the solution uses with your exact hand, scaled to the pot: actions within about 0.05bb of each other are equally good, however often the solution mixes them. EV counts the chips you win from here minus the chips you put in from here, so folding is 0.'
              : 'This flop has no EVs in the library yet, so answers are graded by how often the solution takes your action with your exact hand: its most frequent action is best, 20% or more is correct, 3% or more an inaccuracy, less is wrong. Betting a hand the solution bets, at another size, counts as an inaccuracy.'}
          </p>
          {isMiss(g.grade) && !q.review && !full && <p style={{ margin: 0 }}>This hand will come back in a few questions.</p>}
          <div className="btn-row">
            <button className="btn btn-primary" autoFocus onClick={onNext} disabled={loading}>
              {loading ? (full ? 'Playing on…' : 'Dealing…') : full ? 'Continue the hand' : 'Next hand'}
            </button>
            {!full && (
              <a className="btn btn-ghost" href={link}>
                Open in solver
              </a>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

const colours = (st: PfState & { node: PfDecision }) => pfColours(st.node.actions)
const evStr = (x: number) => `${x < -0.0049 ? '−' : '+'}${Math.abs(x).toFixed(2)}bb`

// ---------- Full hands ----------

interface Played {
  street: string
  label: string
  graded: PfGraded
  best: string
}
interface HandSetup {
  f: PfFile
  index: PfIndex
  weights: [number[], number[]]
  hero: 0 | 1
  hands: [number, number]
  flop: string
  spot: string
  /** Turn and river cards, from a deck shuffled when the hand is dealt (so rivers can be solved early). */
  deal: CardDeal
  rec: PfFlopRecord
}

const START_BB = 100

function FullHand({
  setup,
  records,
  onRecords,
  onExit,
}: {
  setup: Setup
  records: Records
  onRecords: (r: Records) => void
  onExit: () => void
}) {
  const [hand, setHand] = useState<HandSetup | null>(null)
  const [st, setSt] = useState<PfState | null>(null)
  const [busy, setBusy] = useState<string | null>('Dealing…')
  const [error, setError] = useState<string | null>(null)
  const [answer, setAnswer] = useState<{ action: number; graded: PfGraded } | null>(null)
  const [log, setLog] = useState<Played[]>([])
  const [session, setSession] = useState({ hands: 0, decisions: 0, good: 0, net: 0 })
  const started = useRef(false)

  const solverFor = useCallback(
    (h: HandSetup): RiverSolve =>
      async (s, card) => {
        if (Math.min(s.stacks[0], s.stacks[1]) <= 0) return { root: { tag: 3 }, info: null }
        const inp = handRiverInputs(h.f, s, h.weights, card, h.hands)
        const settings = riverSettings(h.index)
        // Usually solved already, while you were deciding (see finish).
        if (!cachedRiver(inp, settings)) setBusy('Solving the river in your browser…')
        const r = await solveRiver(inp, settings, (pr) => setBusy(`Solving the river in your browser… ${pr.iterations} iterations`))
        return { root: decodeRiverTree(r.tree, r.hands, h.f), info: r.info }
      },
    [],
  )

  useEffect(() => {
    warmSolver()
    return () => cancelPrefetches('trainer')
  }, [])

  const finish = useCallback(
    (h: HandSetup, s: PfState) => {
      setSt(s)
      setBusy(null)
      if (s.node.tag === 0) {
        // While you decide, solve the rivers this hand can reach before your next river decision.
        prefetchHandRivers(h.f, s, h.weights, h.hands, h.hero, h.deal, riverSettings(h.index))
      } else {
        const out = handOutcome(h.f, s, h.hands)
        const invested = START_BB - s.stacks[h.hero] / CHIPS_PER_BB
        const won = out.winner === h.hero ? out.pot : out.winner === null ? out.pot / 2 : 0
        setSession((x) => ({ ...x, hands: x.hands + 1, net: x.net + won / CHIPS_PER_BB - invested }))
      }
    },
    [],
  )

  const deal = useCallback(async () => {
    setError(null)
    setBusy('Dealing…')
    setAnswer(null)
    setLog([])
    try {
      const keys = setup.spots.flatMap((spot) => setup.seats.map((seat) => ({ spot, hero: (seat === 'oop' ? 0 : 1) as 0 | 1 })))
      const k = keys[weightedIndex(keys.map((x) => spotWeight(records[recordKey(x.spot, x.hero, 'flop')])), Math.random)]
      const index = await loadIndex(k.spot)
      const rec = index.flops[weightedIndex(index.flops.map((x) => x.share), Math.random)]
      const [f, weights] = await Promise.all([loadFlop(k.spot, rec.file), rangesFor(index)])
      const hands = dealHands(f, weights, k.hero, Math.random)
      if (!hands) throw new Error('Could not deal a hand on this flop. Try again.')
      const h: HandSetup = { f, index, weights, hero: k.hero, hands, flop: rec.flop, spot: k.spot, deal: deckDeal(shuffledDeck(f, hands, Math.random)), rec }
      await withEvs(k.spot, rec, initialState(f))
      setHand(h)
      setSt(null)
      const s = await playToHero(f, initialState(f), hands, k.hero, Math.random, solverFor(h), h.deal)
      await withEvs(h.spot, h.rec, s)
      finish(h, s)
    } catch (e) {
      setBusy(null)
      setError(e instanceof Error && e.message.length > 20 ? e.message : describeRiverError(e))
    }
  }, [setup, records, solverFor, finish])

  useEffect(() => {
    if (started.current) return
    started.current = true
    void deal()
  }, [deal])

  const answerWith = useCallback(
    (action: number) => {
      if (!hand || !st || st.node.tag !== 0 || answer || busy) return
      const node = st.node
      const graded = gradePf(node, handCount(hand.f, hand.hero), hand.hands[hand.hero], action, st.pot + st.invested[0] + st.invested[1])
      const labels = node.actions.map((a) => actionLabel(a, st, hand.hero))
      const best = graded.best ?? graded.mix.indexOf(Math.max(...graded.mix))
      setAnswer({ action, graded })
      setLog((l) => [...l, { street: st.street, label: labels[action], graded, best: labels[best] }])
      const miss = isMiss(graded.grade)
      setSession((x) => ({ ...x, decisions: x.decisions + 1, good: x.good + (graded.grade === 'best' || graded.grade === 'correct' ? 1 : 0) }))
      const key = recordKey(hand.spot, hand.hero, st.street)
      onRecords({ ...records, [key]: { recent: [miss ? 0 : 1, ...(records[key]?.recent ?? [])].slice(0, RECENT) } })
    },
    [hand, st, answer, busy, records, onRecords],
  )

  const carryOn = useCallback(async () => {
    if (!hand || !st || !answer) return
    setBusy('Playing on…')
    try {
      const after = advance(hand.f, st, { action: answer.action })!
      setAnswer(null)
      setSt(after)
      const s = await playToHero(hand.f, after, hand.hands, hand.hero, Math.random, solverFor(hand), hand.deal)
      await withEvs(hand.spot, hand.rec, s)
      finish(hand, s)
    } catch (e) {
      setBusy(null)
      setError(describeRiverError(e))
    }
  }, [hand, st, answer, solverFor, finish])

  const over = !!st && st.node.tag !== 0 && !busy

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || busy) return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return
      if (st && st.node.tag === 0 && !answer) {
        const k = Number(e.key)
        if (k >= 1 && k <= st.node.actions.length) answerWith(k - 1)
      } else if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault()
        void (over ? deal() : carryOn())
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [st, answer, busy, over, answerWith, carryOn, deal])

  return (
    <>
      <div className="stats">
        <Stat label="Hands played" value={session.hands} />
        <Stat label="Decisions" value={session.decisions} />
        <Stat label="Best or correct" value={session.decisions ? pct(session.good / session.decisions) : '–'} />
        <Stat
          label="Won or lost"
          value={`${session.net >= 0 ? '+' : '−'}${Math.abs(session.net).toFixed(1)}bb`}
          tone={session.net > 0 ? 'good' : session.net < 0 ? 'bad' : undefined}
        />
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
      {hand && st && st.node.tag === 0 && !busy ? (
        <Question
          p={{
            q: { spot: hand.spot, flop: hand.flop, line: lineTokens(st), hero: hand.hero, hands: hand.hands },
            f: hand.f,
            index: hand.index,
            weights: hand.weights,
            st: st as PfState & { node: PfDecision },
          }}
          answer={answer}
          loading={!!busy}
          onAnswer={answerWith}
          onNext={() => void carryOn()}
          full
        />
      ) : hand && st && over ? (
        <HandOver hand={hand} st={st} log={log} onNext={() => void deal()} />
      ) : (
        hand &&
        st && (
          <Panel title={`${hand.index.spot.label} · you are ${[hand.index.spot.oop, hand.index.spot.ip][hand.hero]}`}>
            <PostflopTable st={st} players={[hand.index.spot.oop, hand.index.spot.ip]} bottom={[hand.index.spot.oop, hand.index.spot.ip][hand.hero]} viewing={null} shown={hand.hero === 0 ? [holeOf(hand.f, 0, hand.hands[0]), null] : [null, holeOf(hand.f, 1, hand.hands[1])]} />
          </Panel>
        )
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
    </>
  )
}

function HandOver({ hand, st, log, onNext }: { hand: HandSetup; st: PfState; log: Played[]; onNext: () => void }) {
  const players: [string, string] = [hand.index.spot.oop, hand.index.spot.ip]
  const hero = hand.hero
  const villain = (1 - hero) as 0 | 1
  const out = handOutcome(hand.f, st, hand.hands)
  const heroCards = holeOf(hand.f, hero, hand.hands[hero])
  const villainCards = holeOf(hand.f, villain, hand.hands[villain])
  const invested = START_BB - st.stacks[hero] / CHIPS_PER_BB
  const won = out.winner === hero ? out.pot : out.winner === null ? out.pot / 2 : 0
  const net = won / CHIPS_PER_BB - invested
  const shown: [number[] | null, number[] | null] = [null, null]
  shown[hero] = heroCards
  shown[villain] = villainCards
  const result =
    out.kind === 'fold'
      ? out.winner === hero
        ? `${players[villain]} folds. You win the ${fmtChips(out.pot)} pot.`
        : `You fold. ${players[villain]} wins the ${fmtChips(out.pot)} pot.`
      : out.winner === null
        ? `Showdown: a split pot of ${fmtChips(out.pot)}.`
        : out.winner === hero
          ? `Showdown: your ${out.made![hero]} beats ${players[villain]}’s ${out.made![villain]}. You win ${fmtChips(out.pot)}.`
          : `Showdown: ${players[villain]}’s ${out.made![villain]} beats your ${out.made![hero]}. ${players[villain]} wins ${fmtChips(out.pot)}.`
  const link = `#/solver?${new URLSearchParams({ pf: hand.spot, f: hand.flop, pl: lineTokens(st).join('-') }).toString()}`
  return (
    <Panel title={`${hand.index.spot.label} · you are ${players[hero]}`} tag={<span className="tag">Hand over</span>}>
      <PostflopTable st={st} players={players} bottom={players[hero]} viewing={null} shown={shown} />
      <Story st={st} players={players} hero={hero} heroCards={heroCards} />
      <div className={`q-feedback ${net >= 0 ? 'ok' : 'no'}`} style={{ marginTop: 10 }}>
        <div className={`q-verdict ${net > 0 ? 'good' : net < 0 ? 'bad' : ''}`}>
          {result}{' '}
          <span className="muted" style={{ fontWeight: 500 }}>
            ({net >= 0 ? '+' : '−'}
            {Math.abs(net).toFixed(1)}bb for you, counting the preflop chips)
          </span>
        </div>
        <p style={{ margin: '6px 0 10px' }}>
          {players[villain]} held <strong>{villainCards.map(cardText).join(' ')}</strong>.
        </p>
        {log.length > 0 ? (
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>Street</th>
                  <th>You</th>
                  <th>Grade</th>
                  <th>Solution with your hand</th>
                </tr>
              </thead>
              <tbody>
                {log.map((d, i) => (
                  <tr key={i}>
                    <td>{d.street[0].toUpperCase() + d.street.slice(1)}</td>
                    <td>{d.label}</td>
                    <td className={GRADE_INFO[d.graded.grade].tone === 'good' ? 'good' : GRADE_INFO[d.graded.grade].tone === 'bad' ? 'bad' : 'warn'}>
                      {GRADE_INFO[d.graded.grade].label} · {d.graded.evLoss !== undefined ? `−${d.graded.evLoss.toFixed(2)}bb` : pct(d.graded.freq)}
                    </td>
                    <td>
                      {d.best} {pct(Math.max(...d.graded.mix))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted small">You had no decision to make: the hand ended before your turn.</p>
        )}
        <div className="btn-row" style={{ marginTop: 10 }}>
          <button className="btn btn-primary" autoFocus onClick={onNext}>
            Next hand
          </button>
          <a className="btn btn-ghost" href={link}>
            Replay in the solver
          </a>
        </div>
      </div>
    </Panel>
  )
}
