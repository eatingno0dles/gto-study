import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { PostSetup } from '../practice/setup'
import type { PreflopSolution } from '../preflop/data'
import { StrategyGrid } from '../preflop/StrategyGrid'
import { GRADE_INFO, isMiss, spotWeight, type SpotRecord } from '../preflop/trainer'
import { NextBar, Stat } from '../ui/controls'
import { Panel } from '../ui/lesson'
import { logDecision } from './decisionLog'
import { CHIPS_PER_BB, handCards, handCount, type PfDecision, type PfFile } from './format'
import { actionLabel, advance, classOf, fmtChips, gridView, initialState, lineTokens, pfColours, pfOrder, type PfState } from './game'
import { hasEv, loadFlopEv, loadTurnEv } from './ev'
import { describeLoadError, loadFlop, loadIndex, type PfFlopRecord, type PfIndex } from './load'
import { PostflopTable } from './PostflopTable'
import { preflopLineActs } from './preflopLine'
import { PreflopReplay } from './PreflopReplay'
import { Story, cardText, holeOf, pct, preflopFor, rangesFor } from './trainerParts'
import { decodeRiverTree, handRiverInputs, riverSettings } from './river'
import { cachedRiver, cancelPrefetches, describeRiverError, prefetchHandRivers, solveRiver, warmSolver } from './riverClient'
import {
  dealHands,
  deckDeal,
  evShortfall,
  explainPf,
  gradePf,
  handOutcome,
  playToHero,
  type RiverSolve,
  playToDecision,
  questionState,
  readHand,
  repliesTo,
  shuffledDeck,
  weightedIndex,
  type CardDeal,
  type PfGraded,
  type PfQuestion,
  type Reply,
} from './trainer'

// The postflop drills: single decisions (a hand dealt from both ranges, played out with the solved
// strategies up to one of your flop or turn decisions) and full hands (you play every decision of
// your seat to the end of the hand). Graded by EV lost where the library has EVs, else by how often
// the solution takes your action with your exact hand. The Practice hub holds their settings.

interface Prepared {
  q: PfQuestion
  f: PfFile
  index: PfIndex
  weights: [number[], number[]]
  /** The preflop solution the spot comes from: its line is replayed and told in the story. */
  sol: PreflopSolution
  st: PfState & { node: PfDecision }
}
type Records = Record<string, SpotRecord>
type Answered = { action: number; graded: PfGraded }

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
const withResult = (records: Records, key: string, miss: boolean): Records => ({
  ...records,
  [key]: { recent: [miss ? 0 : 1, ...(records[key]?.recent ?? [])].slice(0, RECENT) },
})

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
  const [f, weights, sol] = await Promise.all([loadFlop(q.spot, rec.file), rangesFor(index), preflopFor(index)])
  const st = questionState(f, q)
  if (!st) throw new Error('This hand no longer fits the solved tree.')
  await withEvs(q.spot, rec, st)
  return { q, f, index, weights, sol, st }
}

/** Draws a new question: spots you miss more come up more, flops by how often they occur. */
async function makeQuestion(setup: PostSetup, records: Records): Promise<Prepared> {
  const keys = setup.spots.flatMap((spot) =>
    setup.seats.flatMap((s) => setup.streets.map((street) => ({ spot, hero: (s === 'oop' ? 0 : 1) as 0 | 1, street }))),
  )
  for (let tries = 0; tries < 8; tries++) {
    const k = keys[weightedIndex(keys.map((x) => spotWeight(records[recordKey(x.spot, x.hero, x.street)])), Math.random)]
    const index = await loadIndex(k.spot)
    const rec = index.flops[weightedIndex(index.flops.map((x) => x.share), Math.random)]
    const [f, weights, sol] = await Promise.all([loadFlop(k.spot, rec.file), rangesFor(index), preflopFor(index)])
    for (let i = 0; i < 12; i++) {
      const r = playToDecision(f, weights, k.hero, k.street, Math.random, { keepPure: setup.skipPure ? 0.25 : 1 })
      if (!r) continue
      const q: PfQuestion = { spot: k.spot, flop: rec.flop, line: r.line, hero: k.hero, hands: r.hands }
      const st = questionState(f, q)
      if (st) {
        await withEvs(k.spot, rec, st)
        return { q, f, index, weights, sol, st }
      }
    }
  }
  throw new Error('Could not deal a hand for this drill. Try adding more spots or streets.')
}

/** Ignores keys typed into form fields and keys with modifiers. */
const ignoreKey = (e: KeyboardEvent) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return true
  const tag = (e.target as HTMLElement | null)?.tagName
  return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA'
}

/** EV given up as a share of the best possible EV: "4.2%"; a dash without EVs or when there was nothing to win. */
const offMax = (s: { max: number; lost: number } | null) => (s && s.max >= 0.05 ? `${((100 * s.lost) / s.max).toFixed(1)}%` : '–')

// ---------- Single decisions ----------

export function SingleDrill({ setup }: { setup: PostSetup }) {
  const [records, setRecords] = useState<Records>(loadRecords)
  const [cur, setCur] = useState<Prepared | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [answer, setAnswer] = useState<Answered | null>(null)
  const [queue, setQueue] = useState<{ q: PfQuestion; due: number }[]>([])
  const [count, setCount] = useState(0)
  const [session, setSession] = useState({ n: 0, good: 0, misses: 0, lost: 0, evN: 0 })
  /** The preflop action of the new hand is still playing out on the table. */
  const [replay, setReplay] = useState(false)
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
      setReplay(setup.replay)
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

  const started = useRef(false)
  useEffect(() => {
    if (started.current) return
    started.current = true
    void next()
  }, [next])

  const answerWith = useCallback(
    (action: number) => {
      if (!cur || answer || loading || replay) return
      const { q, f, st } = cur
      const graded = gradePf(st.node, handCount(f, q.hero), q.hands[q.hero], action, st.pot + st.invested[0] + st.invested[1])
      setAnswer({ action, graded })
      const miss = isMiss(graded.grade)
      if (miss && !q.review) setQueue((x) => [...x, { q, due: count + 3 + Math.floor(Math.random() * 4) }])
      setSession((s) => ({
        n: s.n + 1,
        good: s.good + (graded.grade === 'best' || graded.grade === 'correct' ? 1 : 0),
        misses: s.misses + (miss ? 1 : 0),
        lost: s.lost + (graded.evLoss ?? 0),
        evN: s.evN + (graded.evLoss !== undefined ? 1 : 0),
      }))
      const nextRecords = withResult(records, recordKey(q.spot, q.hero, st.street), miss)
      setRecords(nextRecords)
      saveRecords(nextRecords)
      logDecision('single', { spot: q.spot, st, hero: q.hero, heroCards: handCards(f, q.hero, q.hands[q.hero]), action, graded })
    },
    [cur, answer, loading, replay, count, records],
  )

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (ignoreKey(e) || !cur || loading) return
      if (replay) {
        if (skipKey(e)) setReplay(false)
      } else if (!answer) {
        const k = Number(e.key)
        if (k >= 1 && k <= cur.st.node.actions.length) answerWith(k - 1)
      } else if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault()
        void next()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [cur, answer, loading, replay, answerWith, next])

  const link = cur ? `#/solver?${new URLSearchParams({ pf: cur.q.spot, f: cur.q.flop, ...(cur.q.line.length ? { pl: cur.q.line.join('-') } : {}) }).toString()}` : ''

  return (
    <>
      <div className="stats">
        <Stat label="Hands" value={session.n} />
        <Stat label="Best or correct" value={session.n ? pct(session.good / session.n) : '–'} />
        <Stat label="Misses" value={session.misses} tone={session.misses ? 'bad' : undefined} />
        <Stat label="EV lost per decision" value={session.evN ? `${(session.lost / session.evN).toFixed(2)}bb` : '–'} />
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
      {cur && replay ? (
        <ReplayPanel index={cur.index} sol={cur.sol} hero={cur.q.hero} cards={holeOf(cur.f, cur.q.hero, cur.q.hands[cur.q.hero])} onDone={() => setReplay(false)} />
      ) : cur ? (
        <Question
          p={cur}
          answer={answer}
          onAnswer={answerWith}
          bar={
            <NextBar>
              <button className="btn btn-primary" autoFocus onClick={() => void next()} disabled={loading}>
                {loading ? 'Dealing…' : 'Next hand'}
              </button>
              <a className="btn btn-ghost" href={link}>
                Open in solver
              </a>
            </NextBar>
          }
        />
      ) : null}
    </>
  )
}

/** Space, Enter or Escape (not held down) skips the preflop replay. */
const skipKey = (e: KeyboardEvent) => {
  if (e.key !== ' ' && e.key !== 'Enter' && e.key !== 'Escape') return false
  e.preventDefault()
  return !e.repeat
}

/** The new hand's preflop action playing out, in the place the decision will take. */
function ReplayPanel({ index, sol, hero, cards, onDone }: { index: PfIndex; sol: PreflopSolution; hero: 0 | 1; cards: number[]; onDone: () => void }) {
  const seat = hero === 0 ? index.spot.oop : index.spot.ip
  return (
    <Panel title={`${index.spot.label} · you are ${seat}`} tag={<span className="tag">Preflop</span>}>
      <PreflopReplay sol={sol} line={index.spot.line} bottom={seat} cards={cards} onDone={onDone} />
    </Panel>
  )
}

/**
 * One decision: the table, the story, then the action buttons; once answered, `bar` (the primary
 * button) takes the place of the action buttons and the feedback follows.
 */
function Question({
  p,
  answer,
  onAnswer,
  bar,
  full = false,
  tag,
}: {
  p: Prepared
  answer: Answered | null
  onAnswer?: (a: number) => void
  bar?: ReactNode
  /** Full-hand mode: the opponent's cards stay hidden. */
  full?: boolean
  tag?: ReactNode
}) {
  const { q, f, index, st } = p
  const players: [string, string] = [index.spot.oop, index.spot.ip]
  const hero = q.hero
  const villain = (1 - hero) as 0 | 1
  const pre = preflopLineActs(p.sol, index.spot.line, players[hero])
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
      tag={tag ?? <span className={`tag${q.review ? ' tag-warn' : ''}`}>{q.review ? 'Review of a miss' : `${st.street[0].toUpperCase()}${st.street.slice(1)}`}</span>}
    >
      <PostflopTable st={st} players={players} bottom={players[hero]} viewing={null} shown={shown} />
      <Story st={st} players={players} hero={hero} heroCards={heroCards} pre={pre}>
        <span className="muted">
          Pot {fmtChips(potNow)}
          {toCall > 0 ? ` · ${fmtChips(toCall)} to call` : ''}
        </span>
      </Story>
      {answer ? (
        bar
      ) : (
        <div className="btn-row act-bar">
          {node.actions.map((_, i) => (
            <button key={i} className="btn act-btn" style={{ borderColor: colours[i] }} disabled={!onAnswer} onClick={() => onAnswer?.(i)}>
              <span className="q-key">{i + 1}</span> {labels[i]}
            </button>
          ))}
        </div>
      )}
      {answer && <Feedback p={p} labels={labels} answer={answer} villainCards={villainCards} full={full} />}
    </Panel>
  )
}

function Feedback({ p, labels, answer, villainCards, full }: { p: Prepared; labels: string[]; answer: Answered; villainCards: number[]; full: boolean }) {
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
  const best = g.mix.indexOf(Math.max(...g.mix))
  const replies = useMemo(() => repliesTo(f, st, q.hands, weights), [f, st, q.hands, weights])
  const villainName = players[1 - hero]
  // Every action the solution uses that is worth as much as the best one (within 0.05bb) is tagged best.
  const isBest = (a: number) => g.best !== undefined && !!g.evs && (a === g.best || (g.mix[a] > 0.001 && g.evs[g.best] - g.evs[a] <= 0.05))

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
        You chose <strong>{labels[answer.action].toLowerCase()}</strong>.{' '}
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
      <div className="why opts">
        <div className="why-title">Your options</div>
        <table className="data opt-table">
          <thead>
            <tr>
              <th>Option</th>
              <th className="num">Solver, this hand</th>
              <th className="num">EV</th>
              <th>Then {villainName}</th>
            </tr>
          </thead>
          <tbody>
            {labels.map((l, a) => {
              const then = replyText(replies[a], st.node.actions[a].kind, st.street)
              return (
                <tr key={a} className={a === answer.action ? 'hl' : undefined}>
                  <td>
                    {l}
                    {a === answer.action && <span className="opt-tag">you</span>}
                    {isBest(a) && <span className="opt-tag best">best</span>}
                    {/* Narrow screens: the reply sits under the option instead of in a fourth column. */}
                    <div className="opt-then-inline" aria-hidden="true">
                      {replies[a] ? `${villainName} ${then}` : then}
                    </div>
                  </td>
                  <td className="num">{pct(g.mix[a])}</td>
                  <td className="num">{g.evs ? evStr(g.evs[a]) : '–'}</td>
                  <td className="opt-then">{then}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
        <p className="muted small" style={{ margin: '6px 0 0' }}>
          {villainName}’s replies are over the hands they can hold given your cards.
        </p>
      </div>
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
        </div>
      </div>
    </div>
  )
}

const colours = (st: PfState & { node: PfDecision }) => pfColours(st.node.actions)

/** "bets 68% · checks 32%" after your check; "folds 37% · calls 63%" after your bet; where the hand goes when they do not act. */
function replyText(r: Reply | null, kind: string, street: string): string {
  if (!r) return kind === 'fold' ? 'the hand ends' : street === 'river' ? 'showdown' : `the ${street === 'flop' ? 'turn' : 'river'} is dealt`
  const parts: [string, number][] =
    kind === 'check'
      ? [
          ['bets', r.raise],
          ['checks', r.check],
        ]
      : [
          ['folds', r.fold],
          ['calls', r.call],
          ['raises', r.raise],
        ]
  return parts
    .filter(([, x]) => x >= 0.005)
    .map(([w, x]) => `${w} ${pct(x)}`)
    .join(' · ')
}
const evStr = (x: number) => `${x < -0.0049 ? '−' : '+'}${Math.abs(x).toFixed(2)}bb`

// ---------- Full hands ----------

/** One of your decisions in a full hand, kept so the summary can show it again exactly as it was. */
interface Played {
  p: Prepared
  action: number
  graded: PfGraded
  label: string
  /** Every action's label at this decision, in the node's order. */
  labels: string[]
  /** The highest-EV action (the most frequent one where the node has no EVs). */
  bestAction: number
  /** Chips you had put in before this decision, preflop included, bb. */
  investedBefore: number
}
interface HandSetup {
  f: PfFile
  index: PfIndex
  weights: [number[], number[]]
  sol: PreflopSolution
  hero: 0 | 1
  hands: [number, number]
  flop: string
  spot: string
  /** Turn and river cards, from a deck shuffled when the hand is dealt (so rivers can be solved early). */
  deal: CardDeal
  rec: PfFlopRecord
  /** When the hand was dealt: the decision log's hand key. */
  key: number
}
/** A finished hand's numbers for the session tiles. */
interface HandTally {
  n: number
  good: number
  lost: number
  evN: number
  /** The hand's best possible EV and the EV given up (evShortfall), bb. */
  short: { max: number; lost: number } | null
}

const START_BB = 100

const tallyOf = (log: readonly Played[]) => ({
  n: log.length,
  good: log.filter((d) => d.graded.grade === 'best' || d.graded.grade === 'correct').length,
  lost: log.reduce((s, d) => s + (d.graded.evLoss ?? 0), 0),
  evN: log.filter((d) => d.graded.evLoss !== undefined).length,
})

/** The hand's best possible EV and what you gave up of it (see evShortfall), from your logged decisions. */
const handShort = (log: readonly Played[]) =>
  evShortfall(
    log.map((d) => ({
      bestEv: d.graded.evs && d.graded.best !== undefined ? d.graded.evs[d.graded.best] : undefined,
      evLoss: d.graded.evLoss,
      investedBefore: d.investedBefore,
    })),
  )

/** Your actual result, bb, counting the preflop chips. */
function netOf(h: HandSetup, s: PfState): number {
  const out = handOutcome(h.f, s, h.hands)
  const invested = START_BB - s.stacks[h.hero] / CHIPS_PER_BB
  const won = out.winner === h.hero ? out.pot : out.winner === null ? out.pot / 2 : 0
  return won / CHIPS_PER_BB - invested
}

export function FullHandDrill({ setup }: { setup: PostSetup }) {
  const end = setup.feedback === 'end'
  const [records, setRecordsState] = useState<Records>(loadRecords)
  const [hand, setHand] = useState<HandSetup | null>(null)
  const [st, setSt] = useState<PfState | null>(null)
  const [busy, setBusy] = useState<string | null>('Dealing…')
  const [error, setError] = useState<string | null>(null)
  const [answer, setAnswer] = useState<Answered | null>(null)
  const [log, setLog] = useState<Played[]>([])
  const [done, setDone] = useState<HandTally[]>([])
  const [peek, setPeek] = useState<number | null>(null)
  /** The preflop action of the new hand is still playing out on the table. */
  const [replay, setReplay] = useState(false)
  const logRef = useRef<Played[]>([])
  const counted = useRef<PfState | null>(null)
  const started = useRef(false)

  const setRecords = (r: Records) => {
    setRecordsState(r)
    saveRecords(r)
  }
  const pushLog = (d: Played) => {
    logRef.current = [...logRef.current, d]
    setLog(logRef.current)
  }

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

  const finish = useCallback((h: HandSetup, s: PfState) => {
    setSt(s)
    setBusy(null)
    if (s.node.tag === 0) {
      // While you decide, solve the rivers this hand can reach before your next river decision.
      prefetchHandRivers(h.f, s, h.weights, h.hands, h.hero, h.deal, riverSettings(h.index))
    } else if (counted.current !== s) {
      // The hand is over: its numbers join the session (in end-of-hand mode, only now).
      counted.current = s
      const l = logRef.current
      setDone((x) => [...x, { ...tallyOf(l), short: handShort(l) }])
    }
  }, [])

  const deal = useCallback(async () => {
    setError(null)
    setBusy('Dealing…')
    setAnswer(null)
    setPeek(null)
    logRef.current = []
    setLog([])
    try {
      const keys = setup.spots.flatMap((spot) => setup.seats.map((seat) => ({ spot, hero: (seat === 'oop' ? 0 : 1) as 0 | 1 })))
      const k = keys[weightedIndex(keys.map((x) => spotWeight(records[recordKey(x.spot, x.hero, 'flop')])), Math.random)]
      const index = await loadIndex(k.spot)
      const rec = index.flops[weightedIndex(index.flops.map((x) => x.share), Math.random)]
      const [f, weights, sol] = await Promise.all([loadFlop(k.spot, rec.file), rangesFor(index), preflopFor(index)])
      const hands = dealHands(f, weights, k.hero, Math.random)
      if (!hands) throw new Error('Could not deal a hand on this flop. Try again.')
      const h: HandSetup = {
        f,
        index,
        weights,
        sol,
        hero: k.hero,
        hands,
        flop: rec.flop,
        spot: k.spot,
        deal: deckDeal(shuffledDeck(f, hands, Math.random)),
        rec,
        key: Date.now(),
      }
      await withEvs(k.spot, rec, initialState(f))
      setHand(h)
      setSt(null)
      // The preflop action plays out on the table while the hand is played to your first decision.
      setReplay(setup.replay)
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

  /** Plays your action and on to your next decision or the end of the hand. */
  const playOn = useCallback(
    async (from: PfState, action: number) => {
      if (!hand) return
      setBusy('Playing on…')
      try {
        const after = advance(hand.f, from, { action })!
        setAnswer(null)
        setSt(after)
        const s = await playToHero(hand.f, after, hand.hands, hand.hero, Math.random, solverFor(hand), hand.deal)
        await withEvs(hand.spot, hand.rec, s)
        finish(hand, s)
      } catch (e) {
        setBusy(null)
        setError(describeRiverError(e))
      }
    },
    [hand, solverFor, finish],
  )

  const answerWith = (action: number) => {
    if (!hand || !st || st.node.tag !== 0 || answer || busy || replay) return
    const dst = st as PfState & { node: PfDecision }
    const node = dst.node
    const graded = gradePf(node, handCount(hand.f, hand.hero), hand.hands[hand.hero], action, st.pot + st.invested[0] + st.invested[1])
    const labels = node.actions.map((a) => actionLabel(a, st, hand.hero))
    const best = graded.best ?? graded.mix.indexOf(Math.max(...graded.mix))
    const p: Prepared = {
      q: { spot: hand.spot, flop: hand.flop, line: lineTokens(st), hero: hand.hero, hands: hand.hands },
      f: hand.f,
      index: hand.index,
      weights: hand.weights,
      sol: hand.sol,
      st: dst,
    }
    pushLog({ p, action, graded, label: labels[action], labels, bestAction: best, investedBefore: START_BB - st.stacks[hand.hero] / CHIPS_PER_BB })
    setRecords(withResult(records, recordKey(hand.spot, hand.hero, st.street), isMiss(graded.grade)))
    logDecision('full', { spot: hand.spot, st: dst, hero: hand.hero, heroCards: handCards(hand.f, hand.hero, hand.hands[hand.hero]), action, graded, hand: hand.key })
    // End-of-hand feedback: nothing about the decision is shown, and the hand moves on at once.
    if (end) void playOn(st, action)
    else setAnswer({ action, graded })
  }

  const carryOn = () => {
    if (st && answer && !busy) void playOn(st, answer.action)
  }

  const over = !!st && st.node.tag !== 0 && !busy

  // Opening a decision from the summary starts at its table; going back returns to the decision list.
  const lastPeek = useRef<number | null>(null)
  useEffect(() => {
    if (peek !== null) window.scrollTo({ top: 0 })
    else if (lastPeek.current !== null) document.querySelector('.hand-log')?.scrollIntoView({ block: 'center' })
    lastPeek.current = peek
  }, [peek])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (ignoreKey(e)) return
      if (replay) {
        if (skipKey(e)) setReplay(false)
        return
      }
      if (busy) return
      if (peek !== null) {
        if (e.key === ' ' || e.key === 'Enter' || e.key === 'Escape') {
          e.preventDefault()
          setPeek(null)
        }
      } else if (st && st.node.tag === 0 && !answer) {
        const k = Number(e.key)
        if (k >= 1 && k <= st.node.actions.length) answerWith(k - 1)
      } else if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault()
        if (over) void deal()
        else carryOn()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // Session numbers: finished hands, plus (with feedback after each decision) the hand being played.
  const live = end || over ? { n: 0, good: 0, lost: 0, evN: 0 } : tallyOf(log)
  const tot = done.reduce((a, h) => ({ n: a.n + h.n, good: a.good + h.good, lost: a.lost + h.lost, evN: a.evN + h.evN }), live)
  const short = done.reduce((a, h) => (h.short ? { max: a.max + h.short.max, lost: a.lost + h.short.lost } : a), { max: 0, lost: 0 })
  const players: [string, string] | null = hand ? [hand.index.spot.oop, hand.index.spot.ip] : null

  return (
    <>
      <div className="stats">
        <Stat label="Hands played" value={done.length} />
        <Stat label="Best or correct" value={tot.n ? pct(tot.good / tot.n) : '–'} />
        <Stat label="EV lost per decision" value={tot.evN ? `${(tot.lost / tot.evN).toFixed(2)}bb` : '–'} />
        <Stat label="Off the best possible EV" value={offMax(short)} />
      </div>
      <p className="muted small stats-note">
        Off the best possible EV: the EV you gave up, as a share of what your hands were worth with every decision played best. 0% is perfect play; the luck of
        the cards does not move it.
        {end ? ' Feedback comes at the end of each hand.' : ''}
      </p>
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
      {hand && replay ? (
        <ReplayPanel index={hand.index} sol={hand.sol} hero={hand.hero} cards={holeOf(hand.f, hand.hero, hand.hands[hand.hero])} onDone={() => setReplay(false)} />
      ) : hand && st && st.node.tag === 0 && !busy ? (
        <Question
          p={{
            q: { spot: hand.spot, flop: hand.flop, line: lineTokens(st), hero: hand.hero, hands: hand.hands },
            f: hand.f,
            index: hand.index,
            weights: hand.weights,
            sol: hand.sol,
            st: st as PfState & { node: PfDecision },
          }}
          answer={answer}
          onAnswer={answerWith}
          full
          bar={
            <NextBar>
              <button className="btn btn-primary" autoFocus onClick={carryOn}>
                Continue the hand
              </button>
            </NextBar>
          }
        />
      ) : hand && st && over && peek !== null && log[peek] ? (
        <Question
          p={log[peek].p}
          answer={{ action: log[peek].action, graded: log[peek].graded }}
          full
          tag={
            <span className="tag">
              Decision {peek + 1} of {log.length} · {log[peek].p.st.street}
            </span>
          }
          bar={
            <NextBar>
              <button className="btn btn-primary" autoFocus onClick={() => setPeek(null)}>
                ← Back to the hand summary
              </button>
            </NextBar>
          }
        />
      ) : hand && st && over ? (
        <HandOver hand={hand} st={st} log={log} onNext={() => void deal()} onOpen={setPeek} />
      ) : (
        hand &&
        st &&
        players && (
          <Panel title={`${hand.index.spot.label} · you are ${players[hand.hero]}`}>
            <PostflopTable
              st={st}
              players={players}
              bottom={players[hand.hero]}
              viewing={null}
              shown={hand.hero === 0 ? [holeOf(hand.f, 0, hand.hands[0]), null] : [null, holeOf(hand.f, 1, hand.hands[1])]}
            />
            <Story
              st={st}
              players={players}
              hero={hand.hero}
              heroCards={holeOf(hand.f, hand.hero, hand.hands[hand.hero])}
              pre={preflopLineActs(hand.sol, hand.index.spot.line, players[hand.hero])}
            />
            {busy && (
              <p className="act-wait muted" role="status">
                {busy}
              </p>
            )}
          </Panel>
        )
      )}
      {busy && !(hand && (st || replay)) && (
        <p className="muted" role="status">
          {busy}
        </p>
      )}
    </>
  )
}

function HandOver({
  hand,
  st,
  log,
  onNext,
  onOpen,
}: {
  hand: HandSetup
  st: PfState
  log: Played[]
  onNext: () => void
  onOpen: (i: number) => void
}) {
  const players: [string, string] = [hand.index.spot.oop, hand.index.spot.ip]
  const hero = hand.hero
  const villain = (1 - hero) as 0 | 1
  const out = handOutcome(hand.f, st, hand.hands)
  const heroCards = holeOf(hand.f, hero, hand.hands[hero])
  const villainCards = holeOf(hand.f, villain, hand.hands[villain])
  const net = netOf(hand, st)
  const short = handShort(log)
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
      <Story st={st} players={players} hero={hero} heroCards={heroCards} pre={preflopLineActs(hand.sol, hand.index.spot.line, players[hero])} />
      <NextBar>
        <button className="btn btn-primary" autoFocus onClick={onNext}>
          Next hand
        </button>
        <a className="btn btn-ghost" href={link}>
          Replay in the solver
        </a>
      </NextBar>
      <div className={`q-feedback hand-over ${net >= 0 ? 'ok' : 'no'}`}>
        <div className={`q-verdict ${net > 0 ? 'good' : net < 0 ? 'bad' : ''}`}>{result}</div>
        <p className="hand-result">
          <span>
            Off the best possible EV <strong>{offMax(short)}</strong>
          </span>
          {short && (
            <span className="muted">
              gave up {short.lost.toFixed(2)}bb of {short.max.toFixed(2)}bb
            </span>
          )}
          <span className="muted">
            {players[villain]} held <strong>{villainCards.map(cardText).join(' ')}</strong>
          </span>
        </p>
        {log.length > 0 ? (
          <>
            <div className="table-scroll">
              <table className="data hand-log">
                <thead>
                  <tr>
                    <th>Decision</th>
                    <th>You</th>
                    <th>Solver, with your hand</th>
                    <th>Grade</th>
                    <th>EV lost</th>
                  </tr>
                </thead>
                <tbody>
                  {log.map((d, i) => {
                    const tone = GRADE_INFO[d.graded.grade].tone
                    const board = d.p.st.board
                    return (
                      <tr key={i} className="clickable" tabIndex={0} onClick={() => onOpen(i)} onKeyDown={(e) => e.key === 'Enter' && onOpen(i)}>
                        <td>
                          <span className="hl-street">{d.p.st.street[0].toUpperCase() + d.p.st.street.slice(1)}</span>{' '}
                          <span className="muted small">
                            {board.slice(3).length ? board.slice(3).map(cardText).join(' ') + ' · ' : ''}pot {fmtChips(d.p.st.pot + d.p.st.invested[0] + d.p.st.invested[1])}
                          </span>
                        </td>
                        <td>{d.label}</td>
                        <td>
                          <ul className="hl-mix" aria-label="How often the solver takes each action with your hand">
                            {d.labels.map((l, a) => (
                              <li key={a} className={`${a === d.bestAction ? 'best' : ''}${a === d.action ? ' you' : ''}`}>
                                <span className="hl-mix-label">{l}</span>
                                <span className="hl-mix-bar" aria-hidden="true">
                                  <i style={{ width: `${Math.round(d.graded.mix[a] * 100)}%` }} />
                                </span>
                                <span className="hl-mix-pct">{pct(d.graded.mix[a])}</span>
                                <span className="hl-mix-tag">{a === d.bestAction ? 'best' : ''}</span>
                              </li>
                            ))}
                          </ul>
                        </td>
                        <td className={tone === 'good' ? 'good' : tone === 'bad' ? 'bad' : 'warn'}>{GRADE_INFO[d.graded.grade].label}</td>
                        <td className="num">{d.graded.evLoss !== undefined ? `${d.graded.evLoss.toFixed(2)}bb` : pct(d.graded.freq)}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <p className="muted small" style={{ margin: '6px 0 0' }}>
              The percentages are how often the solver takes each action with your exact hand; “best” marks the highest EV. Open any decision for its full feedback.
            </p>
          </>
        ) : (
          <p className="muted small">You had no decision to make: the hand ended before your turn.</p>
        )}
      </div>
    </Panel>
  )
}
