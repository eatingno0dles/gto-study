import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { SUIT_SYMBOLS, rankOf, suitOf, RANKS } from '../poker/cards'
import { loadSolution } from '../preflop/data'
import { StrategyGrid } from '../preflop/StrategyGrid'
import { GRADE_INFO, isMiss, spotWeight, type SpotRecord } from '../preflop/trainer'
import { Stat } from '../ui/controls'
import { Panel } from '../ui/lesson'
import { handCards, handCount, type PfDecision, type PfFile } from './format'
import { actionLabel, classOf, fmtChips, gridView, pfColours, pfOrder, type PfState } from './game'
import { PF_SPOTS, describeLoadError, loadFlop, loadIndex, type PfIndex } from './load'
import { PostflopTable } from './PostflopTable'
import {
  explainPf,
  gradePf,
  playToDecision,
  questionState,
  readHand,
  weightedIndex,
  type PfGraded,
  type PfQuestion,
  type TrainStreet,
} from './trainer'

// The postflop trainer: a hand dealt from both ranges, played out with the solved strategies up
// to one of your flop or turn decisions. Graded by how often the solution takes your action with
// your exact hand.

type Seat = 'oop' | 'ip'
interface Setup {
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
const PREFLOP = '6max-100bb-nl'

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
const cardText = (c: number) => RANKS[rankOf(c)] + SUIT_SYMBOLS[suitOf(c)]
/** Hole cards, higher card first. */
const holeOf = (f: PfFile, p: 0 | 1, h: number) => [...handCards(f, p, h)].sort((a, b) => b - a)
/** "Bet 1.8bb (33%)" → "bets 1.8bb (33%)", "All-in 97bb" → "goes all-in for 97bb". */
const thirdPerson = (label: string) =>
  label.startsWith('All-in') ? `goes all-in for ${label.slice(7)}` : label.replace(/^(\w+)/, (w) => `${w.toLowerCase()}s`)
const pct = (x: number) => `${Math.round(x * 100)}%`

async function rangesFor(index: PfIndex): Promise<[number[], number[]]> {
  const sol = await loadSolution(index.spot.preflop || PREFLOP)
  const entry = sol.flops?.find((x) => x.line === index.spot.line)
  if (!entry) throw new Error('The preflop ranges for this spot are missing.')
  return [entry.ranges[index.spot.oop], entry.ranges[index.spot.ip]]
}

async function prepare(q: PfQuestion): Promise<Prepared> {
  const index = await loadIndex(q.spot)
  const rec = index.flops.find((x) => x.flop === q.flop)
  if (!rec) throw new Error('missing')
  const [f, weights] = await Promise.all([loadFlop(q.spot, rec.file), rangesFor(index)])
  const st = questionState(f, q)
  if (!st) throw new Error('This hand no longer fits the solved tree.')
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
      if (st) return { q, f, index, weights, st }
    }
  }
  throw new Error('Could not deal a hand for this drill. Try adding more spots or streets.')
}

export function PostflopTrainer() {
  const [setup, setSetup] = useState<Setup>({ spots: [PF_SPOTS[0].id], seats: ['oop', 'ip'], streets: ['flop'], skipPure: true })
  const [records, setRecords] = useState<Records>(loadRecords)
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
      const graded = gradePf(st.node, handCount(f, q.hero), q.hands[q.hero], action)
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
  const ready = setup.spots.length > 0 && setup.seats.length > 0 && setup.streets.length > 0

  if (!started) {
    return (
      <Panel title="Set up a postflop drill">
        <div className="stack">
          <ChipRow label="Spots" items={PF_SPOTS.map((s) => [s.id, s.label])} on={setup.spots} onToggle={(v) => setSetup({ ...setup, spots: toggle(setup.spots, v) })} />
          <ChipRow
            label="Your seat"
            items={[
              ['oop', 'Out of position'],
              ['ip', 'In position'],
            ]}
            on={setup.seats}
            onToggle={(v) => setSetup({ ...setup, seats: toggle(setup.seats, v as Seat) })}
          />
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
          <div className="btn-row">
            <button
              className="btn btn-primary"
              disabled={!ready}
              onClick={() => {
                ahead.current = null
                setStarted(true)
                void next()
              }}
            >
              Start
            </button>
            <span className="muted small">Keys: 1–5 to answer, Space for the next hand.</span>
          </div>
          <p className="muted small" style={{ margin: 0 }}>
            Both players are dealt a real hand from their preflop ranges, and the hand is played out with the solved strategies until
            it is your turn on the chosen street. Rivers are not drilled yet. Each new flop is a 1–3 MB download.
          </p>
        </div>
      </Panel>
    )
  }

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
}: {
  p: Prepared
  answer: { action: number; graded: PfGraded } | null
  loading: boolean
  onAnswer: (a: number) => void
  onNext: () => void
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
  if (answer) shown[villain] = villainCards

  // The story so far, street by street.
  const story: { street: string; cards: number[]; acts: string[] }[] = [{ street: 'Flop', cards: st.board.slice(0, 3), acts: [] }]
  for (const s of st.steps) {
    if (s.kind === 'card') story.push({ street: story.length === 1 ? 'Turn' : 'River', cards: [s.card], acts: [] })
    else story[story.length - 1].acts.push(s.player === hero ? `you ${s.label.toLowerCase()}` : `${players[s.player]} ${thirdPerson(s.label)}`)
  }

  return (
    <Panel
      title={`${index.spot.label} · you are ${players[hero]}`}
      tag={<span className={`tag${q.review ? ' tag-warn' : ''}`}>{q.review ? 'Review of a miss' : `${st.street[0].toUpperCase()}${st.street.slice(1)}`}</span>}
    >
      <PostflopTable st={st} players={players} bottom={players[hero]} viewing={null} shown={shown} />
      <p className="trainer-story">
        You hold <strong>{heroCards.map(cardText).join(' ')}</strong> in the {players[hero]}.{' '}
        {story.map((s, i) => (
          <span key={i}>
            {s.street} {s.cards.map(cardText).join(' ')}
            {s.acts.length ? `: ${s.acts.join(', ')}` : ''}.{' '}
          </span>
        ))}
        <span className="muted">
          Pot {fmtChips(potNow)}
          {toCall > 0 ? ` · ${fmtChips(toCall)} to call` : ''}
        </span>
      </p>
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
      {answer && <Feedback p={p} labels={labels} answer={answer} loading={loading} onNext={onNext} villainCards={villainCards} />}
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
}: {
  p: Prepared
  labels: string[]
  answer: { action: number; graded: PfGraded }
  loading: boolean
  onNext: () => void
  villainCards: number[]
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
        </span>
      </div>
      <p style={{ margin: '6px 0 10px' }}>
        {g.sizeOnly
          ? `The solution does bet or raise this hand, but mostly at another size: ${labels[best].toLowerCase()}. `
          : g.grade !== 'best' && g.mix[best] > 0.5
            ? `Its main play is ${labels[best].toLowerCase()}. `
            : ''}
        {players[1 - hero]} held <strong>{villainCards.map(cardText).join(' ')}</strong> ({theirRead.made}).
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
            The grid is your whole range here; your hand class is outlined. The library stores strategies, not per-hand EVs, so
            answers are graded by how often the solution takes your action with your exact hand: its most frequent action is best,
            20% or more is correct, 3% or more an inaccuracy, less is wrong. Betting a hand the solution bets, at another size,
            counts as an inaccuracy.
          </p>
          {isMiss(g.grade) && !q.review && <p style={{ margin: 0 }}>This hand will come back in a few questions.</p>}
          <div className="btn-row">
            <button className="btn btn-primary" autoFocus onClick={onNext} disabled={loading}>
              {loading ? 'Dealing…' : 'Next hand'}
            </button>
            <a className="btn btn-ghost" href={link}>
              Open in solver
            </a>
          </div>
        </div>
      </div>
    </div>
  )
}

const colours = (st: PfState & { node: PfDecision }) => pfColours(st.node.actions)
