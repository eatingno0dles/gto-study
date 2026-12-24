import { RANKS, SUIT_SYMBOLS, rankOf, suitOf, type Rng } from '../poker/cards'
import { evaluate } from '../poker/evaluator'
import { equityVsRange } from '../poker/pushfold'
import { HAND_CLASSES, classCombos } from '../poker/range'
import { actionLabel as pfActionLabel, actionTotals, childKey, rangeAt, rangeCombos, stepsOf, type PreflopAction, type PreflopNode, type PreflopSolution } from '../preflop/data'
import { comboEquities, equityAgainst } from './comboEquity'
import { CHIPS_PER_BB, handCards, handCount, type PfAction, type PfDecision, type PfFile } from './format'
import { COMBOS, actionLabel, advance, classOf, initialState, prob, type PfState } from './game'
import { enterRiver } from './river'
import { HAND_TYPES, handType, type HandType } from './summary'
import { cardsThatCanCome, gradePf, handEvs, readHand, weightedIndex, type CardDeal, type PfGraded, type RiverSolve } from './trainer'

// "Work it out": one hand from preflop to the end, taken apart into the numbers behind each
// decision. Preflop replays the spot's line from the preflop solution; after the flop both players'
// actual hands are walked through the solved tree (the opponent acting with the solved strategy for
// their exact cards). After each informative opponent action you estimate something about their
// range; at each of your decisions your equity, the price and the fold equity of a bet; after you
// decide, the solver's EV of every action, and your action's EV split into where it comes from.
//
// Everything here is pure (no DOM), so it runs in tests against the real library.

export type WStreet = 'preflop' | 'flop' | 'turn' | 'river'
export type QKind = 'pfShare' | 'pfEquity' | 'share' | 'bucket' | 'equity' | 'beats' | 'price' | 'foldEq' | 'realize'

export const KIND_LABEL: Record<QKind, string> = {
  pfShare: 'Preflop: how often they take an action',
  pfEquity: 'Preflop equity',
  share: 'How often they take an action',
  bucket: 'What their range holds',
  equity: 'Your equity',
  beats: 'River: share that beats you',
  price: 'The price (equity needed)',
  foldEq: 'Fold equity',
  realize: 'More or less than equity',
}
/** The same, as the subject of a sentence ("You overestimate fold equity by 9 points"). */
export const KIND_NOUN: Record<QKind, string> = {
  pfShare: 'their preflop action shares',
  pfEquity: 'your preflop equity',
  share: 'how often they take an action',
  bucket: 'what their range holds',
  equity: 'your equity',
  beats: 'the share that beats you on the river',
  price: 'the price',
  foldEq: 'fold equity',
  realize: 'realization',
}

export interface Question {
  kind: QKind
  street: WStreet
  text: string
  /** The true value: a share (0–1) for '%', or one of `choices` for 'choice'. */
  answer: number
  unit: '%' | 'choice'
  choices?: { value: number; label: string }[]
  /** Within this is "close", within twice this "near" (shares, so 0.1 = 10 points). */
  tolerance: number
  /** How the true value comes out, one line per point. */
  working: string[]
  /**
   * The line that matters, if there is one (the equity a call needs, the folds a bet needs): being
   * on the right side of it matters more than the exact number. `complement`: the line applies to
   * 1 − value (the share that beats you, against the equity you need).
   */
  line?: { at: number; what: string; noun: string; complement?: boolean }
  /** Preflop range questions: remembered once answered close, so Key steps stops asking them. */
  learnKey?: string
  /** Range questions (how often they take an action, fold equity): what painting the range on the grid needs. */
  range?: RangeAsk
}

/** A range as hand classes: combos per class, and (postflop) combos per class by hand type. */
export interface ClassView {
  /** 169 values: weighted combos of each hand class in the range (your cards and the board removed). */
  combos: number[]
  /** Postflop: per hand class, combos by hand type (HAND_TYPES order). */
  byType?: number[][]
}

/** A range question asked as "mark the hands that …" on the 13×13 grid. */
export interface RangeAsk {
  /** "BB raises to 6bb. Mark the hands in BB’s range that raise here." */
  prompt: string
  /** What the marked hands do, for the readout and feedback: "raise to 6bb", "open", "continue". */
  target: string
  /** Their range before the action: the hands that can be marked. */
  view: ClassView
  /** 169 values: the solver's share of each class's combos taking the action (continuing, for fold equity). */
  truth: number[]
  /** Fold equity: you mark the hands that continue, and the answer is 1 − the marked share. */
  invert?: boolean
}

/** The opponent action an item is about, for following a believed range: preflop by class, postflop by hand. */
export type VAct = { kind: 'pre'; frac: number[] } | { kind: 'post'; st: PfState; a: number }

/** A worked line at a decision that replaces a question (Key steps): the value, and whether it is solver information. */
export interface SheetNote {
  kind: QKind
  value: number
  /** True when the value comes from the solution (hidden until the end in end-of-hand feedback). */
  secret: boolean
}

/** One row of the opponent's range funnel: their range after one of their actions. */
export interface FunnelRow {
  street: WStreet
  label: string
  /** Share of their range before the action that takes it. */
  share?: number
  /** Weighted combos, with your cards and the board removed. */
  combos: number
  /** Postflop rows: combos by hand type on the board at the time. */
  types?: Record<HandType, number>
  /** 169 values: the share of each hand class's combos still in the range. */
  grid: number[]
}

/**
 * Items of the walk. `plain`: the note without solver numbers (end-of-hand feedback). `act`: the
 * opponent action the item is about. `sheet`: part of the worksheet of the decision that follows.
 * `pfStep`: preflop, the index of the last step of the preflop line the item covers.
 */
export type Item =
  | { kind: 'street'; street: WStreet; cards: number[]; st?: PfState }
  | { kind: 'note'; street: WStreet; text: string; plain?: string; row?: FunnelRow; st?: PfState; act?: VAct; sheet?: SheetNote; pfStep?: number }
  | { kind: 'ask'; q: Question; row?: FunnelRow; st?: PfState; act?: VAct; sheet?: true; pfStep?: number }
  | { kind: 'decide'; street: WStreet; st: PfState; spot: DecisionSpot }

export type Detail = 'key' | 'every'

export interface Policy {
  /** Key steps (about 6–9 questions a hand) or every step. */
  detail: Detail
  /** Range questions are painted on the grid (Key steps then asks the painting in place of the "what share is …" question). */
  paint?: boolean
  /** Price questions answered close in a row; at PRICE_FADE, Key steps shows the working instead. */
  priceStreak: number
  /** Preflop range questions already answered close (Question.learnKey). */
  learned: ReadonlySet<string>
}
export const PRICE_FADE = 5

/** What the walk remembers within one hand, to decide what to ask. */
export interface Memo {
  /** Alternates the two kinds of range question. */
  rotate: number
  /** Streets on which a range question was asked (Key steps asks one per street). */
  ranged: WStreet[]
  /** Board size and informative opponent actions when equity was last asked. */
  eqKey: string | null
  /** Opponent actions so far that changed their range. */
  infoActs: number
  /** Questions asked so far this hand. */
  asked: number
}
export const newMemo = (): Memo => ({ rotate: 0, ranged: [], eqKey: null, infoActs: 0, asked: 0 })

/**
 * Key steps aims for about 6–9 questions a hand: once this many have been asked, each decision
 * gets one question (your equity) with the rest shown as worked lines, and the opponent's actions
 * are narrated with their numbers.
 */
export const KEY_BUDGET = 6
const tight = (policy: Policy, memo: Memo) => policy.detail === 'key' && memo.asked >= KEY_BUDGET

/** The hand being walked. */
export interface WalkHand {
  f: PfFile
  /** Preflop class weights at the flop, [OOP, IP]. */
  weights: readonly [readonly number[], readonly number[]]
  hero: 0 | 1
  hands: [number, number]
  /** Seat names, [OOP, IP]. */
  names: [string, string]
  /** Turn and river cards, from a deck shuffled when the hand was dealt. */
  deal: CardDeal
}

// ---------- Text helpers ----------

const CB = CHIPS_PER_BB
export const pct = (x: number) => `${Math.round(x * 100)}%`
/** "1.8bb", "−0.4bb" */
export const bbText = (x: number, digits = 1) => `${x < -0.0049 ? '−' : ''}${Math.abs(x).toFixed(digits)}bb`
/** "+0.42bb", "−0.10bb" */
export const evText = (x: number) => `${x < -0.0049 ? '−' : '+'}${Math.abs(x).toFixed(2)}bb`
const fmtN = (x: number) => Math.round(x).toLocaleString('en-US')
export const cardText = (c: number) => RANKS[rankOf(c)] + SUIT_SYMBOLS[suitOf(c)]
const listText = (items: string[]) => (items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`)
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
/** "Bet 1.8bb (33%)" → "bets 1.8bb (33%)", "All-in 97bb" → "goes all-in for 97bb". */
/** "Bet 1.8bb (33%)" → "bet 1.8bb (33%)", "All-in 97bb" → "go all-in for 97bb" (after "you"). */
const youDo = (label: string) => (label.startsWith('All-in') ? `go all-in for ${label.slice(7)}` : label.toLowerCase())
const third = (label: string) => (label.startsWith('All-in') ? `goes all-in for ${label.slice(7)}` : label.replace(/^(\w+)/, (w) => `${w.toLowerCase()}s`))

export const TYPE_WORDS: Record<HandType, string> = {
  strong: 'two pair or better',
  top: 'top pair or an overpair',
  pair: 'a weaker pair',
  draw: 'a draw (flush or open-ended)',
  air: 'nothing (no pair, no real draw)',
}
const TYPE_SHORT: Record<HandType, string> = {
  strong: 'two pair+',
  top: 'top pair',
  pair: 'weaker pairs',
  draw: 'draws',
  air: 'nothing',
}

export const heroCardsOf = (h: WalkHand) => [...handCards(h.f, h.hero, h.hands[h.hero])].sort((a, b) => b - a)
export const handText = (cards: readonly number[]) => [...cards].sort((a, b) => b - a).map(cardText).join('')

// ---------- Ranges ----------

/** Opponent hands with a preflop weight: the hands per-hand equities are worked out for. */
export function includeMask(h: WalkHand): Uint8Array {
  const v = (1 - h.hero) as 0 | 1
  const n = handCount(h.f, v)
  const out = new Uint8Array(n)
  for (let j = 0; j < n; j++) {
    const [a, b] = handCards(h.f, v, j)
    out[j] = h.weights[v][classOf(a, b)] > 0 ? 1 : 0
  }
  return out
}

/** The opponent's weight on each of their hands here (preflop weight × their own actions), your cards and the board removed. */
export function villainWeights(h: WalkHand, st: PfState): Float64Array {
  const v = (1 - h.hero) as 0 | 1
  const n = handCount(h.f, v)
  const [a, b] = handCards(h.f, h.hero, h.hands[h.hero])
  const board = st.board
  const out = new Float64Array(n)
  for (let j = 0; j < n; j++) {
    const [c1, c2] = handCards(h.f, v, j)
    if (c1 === a || c1 === b || c2 === a || c2 === b || board.includes(c1) || board.includes(c2)) continue
    const w = h.weights[v][classOf(c1, c2)] * st.reach[v][j]
    if (w > 1e-9) out[j] = w
  }
  return out
}

const sum = (xs: ArrayLike<number>) => {
  let s = 0
  for (let i = 0; i < xs.length; i++) s += xs[i]
  return s
}

/** At an opponent decision: the share of their range (your cards and the board removed) taking each action. */
export function actionShares(h: WalkHand, st: PfState): number[] {
  const node = st.node as PfDecision
  const v = node.player
  const n = handCount(h.f, v)
  const w = villainWeights(h, st)
  const tot = sum(w)
  return node.actions.map((_, a) => {
    let s = 0
    for (let j = 0; j < n; j++) if (w[j] > 0) s += w[j] * prob(node, n, a, j)
    return tot > 0 ? s / tot : 0
  })
}

const typeCache = new WeakMap<PfFile, Map<string, Uint8Array>>()
/** Hand type (index into HAND_TYPES) of each of player p's hands on this board; 255 when it uses a board card. */
function typesOn(f: PfFile, p: 0 | 1, board: readonly number[]): Uint8Array {
  let m = typeCache.get(f)
  if (!m) typeCache.set(f, (m = new Map()))
  const key = `${p}|${board.join(',')}`
  let t = m.get(key)
  if (t) return t
  const n = handCount(f, p)
  t = new Uint8Array(n).fill(255)
  for (let j = 0; j < n; j++) {
    const c = handCards(f, p, j)
    if (board.includes(c[0]) || board.includes(c[1])) continue
    t[j] = HAND_TYPES.indexOf(handType(c, board))
  }
  m.set(key, t)
  if (m.size > 12) m.delete(m.keys().next().value!)
  return t
}

const emptyTypes = (): Record<HandType, number> => ({ strong: 0, top: 0, pair: 0, draw: 0, air: 0 })

function typeTotals(h: WalkHand, board: readonly number[], w: ArrayLike<number>): Record<HandType, number> {
  const v = (1 - h.hero) as 0 | 1
  const t = typesOn(h.f, v, board)
  const out = emptyTypes()
  for (let j = 0; j < w.length; j++) if (w[j] > 0 && t[j] !== 255) out[HAND_TYPES[t[j]]] += w[j]
  return out
}

function postRow(h: WalkHand, board: readonly number[], w: ArrayLike<number>, street: WStreet, label: string, share?: number): FunnelRow {
  const v = (1 - h.hero) as 0 | 1
  const grid = new Array(169).fill(0)
  for (let j = 0; j < w.length; j++) {
    if (w[j] <= 0) continue
    const [a, b] = handCards(h.f, v, j)
    grid[classOf(a, b)] += w[j]
  }
  return { street, label, share, combos: sum(w), types: typeTotals(h, board, w), grid: grid.map((x, c) => Math.min(1, x / COMBOS[c])) }
}

/** Combos of each hand class left once your two cards are out. */
function availability(cards: readonly number[]): number[] {
  return HAND_CLASSES.map((c) => classCombos(c, cards).length)
}

function preRow(range: readonly number[], avail: number[], label: string, share?: number): FunnelRow {
  let combos = 0
  const grid = range.map((w, c) => {
    combos += w * avail[c]
    return (w * avail[c]) / COMBOS[c]
  })
  return { street: 'preflop', label, share, combos, grid }
}

const classCache = new WeakMap<PfFile, [Uint8Array, Uint8Array]>()
/** Hand class of each of player p's hands. */
function classesOf(f: PfFile, p: 0 | 1): Uint8Array {
  let c = classCache.get(f)
  if (!c) {
    const make = (q: 0 | 1) => {
      const n = handCount(f, q)
      const out = new Uint8Array(n)
      for (let j = 0; j < n; j++) {
        const [a, b] = handCards(f, q, j)
        out[j] = classOf(a, b)
      }
      return out
    }
    c = [make(0), make(1)]
    classCache.set(f, c)
  }
  return c[p]
}

/** A preflop range (169 class weights) as combos per class, your cards removed. */
export function preClassView(range: readonly number[], avail: readonly number[]): ClassView {
  return { combos: range.map((w, c) => w * avail[c]) }
}

/** The opponent's weights on their hands (postflop) as combos per class and by hand type on this board. */
export function classView(h: WalkHand, board: readonly number[], w: ArrayLike<number>): ClassView {
  const v = (1 - h.hero) as 0 | 1
  const cls = classesOf(h.f, v)
  const t = typesOn(h.f, v, board)
  const combos = new Array(169).fill(0)
  const byType = Array.from({ length: 169 }, () => [0, 0, 0, 0, 0])
  for (let j = 0; j < w.length; j++) {
    if (w[j] <= 0) continue
    combos[cls[j]] += w[j]
    if (t[j] !== 255) byType[cls[j]][t[j]] += w[j]
  }
  return { combos, byType }
}

/**
 * Per hand class, the share of the class's combos taking an action: `p(j)` averaged over the class's
 * combos with the opponent's weights `w`. A class with no weight (outside the range) gets the plain
 * average over its combos your cards and the board leave, so a believed range that holds it can be graded.
 */
function classTruth(h: WalkHand, board: readonly number[], w: ArrayLike<number>, p: (j: number) => number): number[] {
  const v = (1 - h.hero) as 0 | 1
  const cls = classesOf(h.f, v)
  const [a, b] = handCards(h.f, h.hero, h.hands[h.hero])
  const num = new Array(169).fill(0)
  const den = new Array(169).fill(0)
  const un = new Array(169).fill(0)
  const uc = new Array(169).fill(0)
  for (let j = 0; j < cls.length; j++) {
    const [c1, c2] = handCards(h.f, v, j)
    if (c1 === a || c1 === b || c2 === a || c2 === b || board.includes(c1) || board.includes(c2)) continue
    const x = p(j)
    un[cls[j]] += x
    uc[cls[j]]++
    if (w[j] > 0) {
      num[cls[j]] += w[j] * x
      den[cls[j]] += w[j]
    }
  }
  return num.map((x, c) => (den[c] > 1e-12 ? x / den[c] : uc[c] ? un[c] / uc[c] : 0))
}

// ---------- Preflop ----------

export interface PreflopInput {
  sol: PreflopSolution
  /** The spot's preflop line, e.g. "F/F/F/R2.5/F/C". */
  line: string
  /** Library spot id (for remembering learned questions). */
  spot: string
  /** 169 × 169 hand-class equity table (pushfold.ts decodeEquity). */
  eq: Float32Array
}

interface PfWords {
  /** "raises first in to 2.5bb" */
  third: string
  /** "raise first in to 2.5bb" (after "You") */
  you: string
  /** "open" (after "does BTN") */
  base: string
  /** "opens" (after "what share") */
  base3: string
  /** "opened with" (after "the hands BTN") */
  past: string
  /** Funnel row: "Opens to 2.5bb" */
  row: string
}

const RAISE_NAMES = ['raise', '3-bet', '4-bet', '5-bet', '6-bet']

function pfWords(a: PreflopAction, node: PreflopNode, raises: number, lastRaiserIsOther: boolean): PfWords {
  const to = a.toBb !== undefined ? `${Number(a.toBb.toFixed(2))}bb` : ''
  if (a.kind === 'raise') {
    if (raises === 0)
      return { third: `raises first in to ${to}`, you: `raise first in to ${to}`, base: 'open', base3: 'opens', past: 'opened with', row: `Opens to ${to}` }
    const nm = RAISE_NAMES[Math.min(raises, RAISE_NAMES.length - 1)]
    return { third: `${nm}s to ${to}`, you: `${nm} to ${to}`, base: nm, base3: `${nm}s`, past: `${nm} with`, row: `${cap(nm)}s to ${to}` }
  }
  if (a.kind === 'allin') return { third: 'goes all-in', you: 'go all-in', base: 'go all-in', base3: 'goes all-in', past: 'went all-in with', row: 'All-in' }
  if (a.kind === 'call' && node.toCallBb > 0) {
    const what = `${lastRaiserIsOther ? 'your' : 'the'} ${RAISE_NAMES[Math.max(0, Math.min(raises - 1, RAISE_NAMES.length - 1))]}`
    return { third: `calls ${what}`, you: `call ${what}`, base: 'call', base3: 'calls', past: 'called with', row: `Calls ${what}` }
  }
  if (a.kind === 'call') return { third: 'checks', you: 'check', base: 'check', base3: 'checks', past: 'checked with', row: 'Checks' }
  return { third: 'folds', you: 'fold', base: 'fold', base3: 'folds', past: 'folded', row: 'Folds' }
}

/**
 * The preflop part of the hand: other seats' folds in one line, a range question for each of the
 * opponent's voluntary actions (the share of their range so far that takes it, from the preflop
 * solution), one equity question after their last action (by hand class), and your own actions
 * narrated with the solution's frequency, the price and the EVs. Your actions are not quizzed: the
 * hand was dealt from hands that take this line, so the answer would be given away.
 */
export function preflopItems(h: WalkHand, p: PreflopInput, policy: Policy, memo: Memo): Item[] {
  const heroName = h.names[h.hero]
  const vil = h.names[1 - h.hero]
  const cards = heroCardsOf(h)
  const hand = handText(cards)
  const cls = classOf(cards[0], cards[1])
  const avail = availability(cards)
  const steps = stepsOf(p.sol, p.line)
  let lastV = -1
  steps.forEach((s, i) => {
    if (s.node.actor === vil && s.action.kind !== 'fold') lastV = i
  })
  const items: Item[] = [{ kind: 'street', street: 'preflop', cards: [] }]
  items.push({
    kind: 'note',
    street: 'preflop',
    text: `You are dealt ${hand} in the ${heroName}. Your opponent in this hand is the ${vil}.`,
    row: preRow(new Array(169).fill(1), avail, 'Any two cards'),
    pfStep: -1,
  })
  let folds: string[] = []
  let lastFold = -1
  const flush = () => {
    if (folds.length) items.push({ kind: 'note', street: 'preflop', text: `${listText(folds)} fold${folds.length === 1 ? 's' : ''}.`, pfStep: lastFold })
    folds = []
  }
  let raises = 0
  let lastRaiser: string | null = null
  let vPast: string | null = null
  steps.forEach((s, i) => {
    const { node, action: a } = s
    const actor = node.actor
    const ai = node.actions.findIndex((x) => x.id === a.id)
    const raising = a.kind === 'raise' || a.kind === 'allin'
    if (actor !== heroName && actor !== vil) {
      if (a.kind === 'fold') {
        folds.push(actor)
        lastFold = i
      } else {
        flush()
        items.push({ kind: 'note', street: 'preflop', text: `${actor} ${a.kind === 'call' ? 'calls' : 'raises'}.`, pfStep: i })
      }
      if (raising) {
        raises++
        lastRaiser = actor
      }
      return
    }
    flush()
    const words = pfWords(a, node, raises, lastRaiser !== null && lastRaiser !== actor)
    if (actor === vil) {
      const before = rangeAt(p.sol, s.key, vil)
      const anyTwo = before.every((x) => x >= 0.9999)
      const share = actionTotals(p.sol, s.key).freq[ai]
      const after = rangeAt(p.sol, childKey(s.key, a.id), vil)
      const row = preRow(after, avail, words.row, share)
      const scope = anyTwo ? 'all hands' : `the hands ${vil} ${vPast}`
      const working = [
        `${vil} ${words.base3}${a.kind === 'call' ? ' with' : ''} ${pct(share)} of ${scope} here: ${fmtN(rangeCombos(after))} of ${fmtN(rangeCombos(before))} combos (from the preflop solution).`,
        `Your ${hand} takes some of those combos away: ${fmtN(row.combos)} are left in ${vil}’s range now.`,
      ]
      const learnKey = `${p.spot}|${h.hero}|${i}`
      const text = anyTwo
        ? `${vil} ${words.third}. What share of all hands does ${vil} ${words.base} here?`
        : `${vil} ${words.third}. Of the hands ${vil} ${vPast}, what share ${words.base3} here?`
      const frac = node.strategy.map((r) => r[ai])
      const act: VAct = { kind: 'pre', frac }
      if (policy.detail === 'key' && policy.learned.has(learnKey))
        items.push({
          kind: 'note',
          street: 'preflop',
          text: `${vil} ${words.third}: ${pct(share)} of ${scope} do this here (you have estimated this one well before).`,
          plain: `${vil} ${words.third}.`,
          row,
          act,
          pfStep: i,
        })
      else {
        const range: RangeAsk = {
          prompt: anyTwo
            ? `${vil} ${words.third}. Mark the hands ${vil} ${words.base3} with here.`
            : `${vil} ${words.third}. Of the hands ${vil} ${vPast}, mark the ones that ${words.base} here.`,
          target: words.base,
          view: preClassView(before, avail),
          truth: frac,
        }
        items.push({ kind: 'ask', q: { kind: 'pfShare', street: 'preflop', text, answer: share, unit: '%', tolerance: 0.1, working, learnKey, range }, row, act, pfStep: i })
      }
      vPast = words.past
      if (i === lastV) {
        const eq = equityVsRange(cls, after, p.eq)
        const next = steps.slice(i + 1).find((x) => x.node.actor === heroName)
        const need = next && next.action.kind === 'call' && next.node.toCallBb > 0 ? next.node.toCallBb / (next.node.potBb + next.node.toCallBb) : null
        items.push({
          kind: 'ask',
          q: {
            kind: 'pfEquity',
            street: 'preflop',
            text: `Your ${hand} against that range: what is your equity?`,
            answer: eq,
            unit: '%',
            tolerance: 0.07,
            working: [
              `Against ${vil}’s ${fmtN(row.combos)} combos, ${hand} has ${pct(eq)} equity: the share of the pot it wins on average if all five cards are dealt with no more betting.`,
              `Preflop equity here is worked out by hand class: every combo of ${HAND_CLASSES[cls].name} counts alike, with card removal between the two hands counted.`,
            ],
            line: need !== null ? { at: need, what: `the ${pct(need)} you need to call`, noun: 'equity' } : undefined,
          },
          pfStep: i,
        })
        memo.eqKey = 'preflop'
      }
    } else {
      const row = node.strategy[cls]
      const freq = row[ai]
      const aev = node.actionEv?.[cls]
      const parts: string[] = []
      if (a.kind === 'call' && node.toCallBb > 0) {
        const need = node.toCallBb / (node.potBb + node.toCallBb)
        const eq = equityVsRange(cls, rangeAt(p.sol, s.key, vil), p.eq)
        parts.push(
          `You call ${Number(node.toCallBb.toFixed(2))}bb to win ${Number(node.potBb.toFixed(2))}bb: you need ${pct(need)} equity, and you have ${pct(eq)} against ${vil}’s range.`,
        )
      } else parts.push(`You ${words.you}.`)
      const others = node.actions
        .map((x, j) => ({ j, f: row[j], label: pfActionLabel(x, node).toLowerCase() }))
        .filter((x) => x.j !== ai && x.f >= 0.01)
        .map((x) => `${x.label} ${pct(x.f)}`)
      parts.push(
        `The solution plays ${hand} this way ${pct(freq)} of the time${others.length ? ` (otherwise ${listText(others)})` : ''}.`,
      )
      if (aev) {
        const evs = node.actions
          .map((x, j) => ({ x, j }))
          .filter(({ x, j }) => x.kind !== 'fold' && (row[j] >= 0.01 || j === ai))
          .map(({ x, j }) => `${pfActionLabel(x, node).toLowerCase()} ${evText(aev[j])}`)
        if (evs.length) parts.push(`Compared with folding (0): ${listText(evs)}.`)
      }
      items.push({ kind: 'note', street: 'preflop', text: parts.join(' '), plain: `You ${words.you}.`, pfStep: i })
    }
    if (raising) {
      raises++
      lastRaiser = actor
    }
  })
  flush()
  memo.asked += items.filter((x) => x.kind === 'ask').length
  return items
}

// ---------- After the flop: the opponent's actions ----------

type Bucket = 'strong' | 'topPlus' | 'pair' | 'draw' | 'air'
const BUCKET_WORDS: Record<Bucket, string> = {
  strong: 'two pair or better',
  topPlus: 'top pair or better (overpairs count)',
  pair: 'a pair below top pair',
  draw: 'a draw with no pair (flush draw or open-ended)',
  air: 'nothing: no pair and no real draw',
}
const bucketOf = (t: Record<HandType, number>, b: Bucket) => (b === 'topPlus' ? t.strong + t.top : t[b])

/** "the hands that bet 1.8bb (33%)", for "Of the hands that …". */
function pluralVerb(a: PfAction, label: string): string {
  switch (a.kind) {
    case 'check':
      return 'check'
    case 'call':
      return 'call'
    case 'fold':
      return 'fold'
    case 'bet':
      return `bet ${label.slice(4)}`
    case 'raise':
      return `raise ${label.slice(6)}`
    case 'allin':
      return 'go all-in'
  }
}

/** "two pair+ 35%, top pair 20%, nothing 30%" */
function typeMix(t: Record<HandType, number>): string {
  const tot = HAND_TYPES.reduce((s, k) => s + t[k], 0)
  if (tot <= 0) return 'nothing'
  return HAND_TYPES.filter((k) => t[k] / tot >= 0.005)
    .map((k) => `${TYPE_SHORT[k]} ${pct(t[k] / tot)}`)
    .join(', ')
}

/** Items for the opponent taking action `a` at `st` (their decision). Near-universal actions are narrated, not asked. */
export function villainActionItems(h: WalkHand, st: PfState, a: number, policy: Policy, memo: Memo): Item[] {
  const node = st.node as PfDecision
  const v = node.player
  const V = h.names[v]
  const n = handCount(h.f, v)
  const street = st.street as WStreet
  const w = villainWeights(h, st)
  const tot = sum(w)
  const wa = new Float64Array(n)
  for (let j = 0; j < n; j++) if (w[j] > 0) wa[j] = w[j] * prob(node, n, a, j)
  const share = tot > 0 ? sum(wa) / tot : 0
  const label = actionLabel(node.actions[a], st, v)
  const narr = `${V} ${third(label)}`
  const after = advance(h.f, st, { action: a })!
  const row = postRow(h, st.board, wa, street, `${cap(third(label))} on the ${street}`, share)
  const act: VAct = { kind: 'post', st, a }

  if (share >= 0.9) {
    return [
      {
        kind: 'note',
        street,
        text: `${narr}, as with ${share >= 0.995 ? 'every' : 'nearly every'} hand here (${pct(share)}): their range has ${share >= 0.995 ? 'not changed' : 'hardly changed'}.`,
        plain: `${narr}.`,
        row,
        st: after,
        act,
      },
    ]
  }
  memo.infoActs++
  // Key steps: one range question a street, none once the budget is spent, and none about an action that ends the hand.
  if (policy.detail === 'key' && (memo.ranged.includes(street) || tight(policy, memo) || after.node.tag === 3)) {
    return [{ kind: 'note', street, text: `${narr}. ${pct(share)} of their range does this here.`, plain: `${narr}.`, row, st: after, act }]
  }
  memo.ranged.push(street)
  memo.asked++
  const before = typeTotals(h, st.board, w)
  const others = node.actions
    .map((x, i) => ({ i, label: actionLabel(x, st, v).toLowerCase() }))
    .filter((x) => x.i !== a)
    .map((x) => {
      let s = 0
      for (let j = 0; j < n; j++) if (w[j] > 0) s += w[j] * prob(node, n, x.i, j)
      return `${x.label} ${pct(tot > 0 ? s / tot : 0)}`
    })
  // Key steps with painting asks the painting every time (its feedback shows what the hands are).
  const rot = memo.rotate++
  const kind = (policy.detail === 'key' && policy.paint) || rot % 2 === 0 || row.combos < 3 ? 'share' : 'bucket'
  if (kind === 'share') {
    const verb = node.actions[a].kind === 'bet' ? 'bets this size' : third(label).replace(/ \(.*\)$/, '')
    const plural = pluralVerb(node.actions[a], label)
    return [
      {
        kind: 'ask',
        q: {
          kind: 'share',
          street,
          text: `${narr}. How much of ${V}’s range ${verb} here?`,
          answer: share,
          unit: '%',
          tolerance: 0.1,
          working: [
            `${V}’s range here is ${fmtN(tot)} combos (your cards and the board removed). ${fmtN(row.combos)} of them ${plural}: ${pct(share)}.`,
            others.length ? `The rest: ${listText(others)}.` : '',
            `What they ${plural} with: ${typeMix(row.types!)}. Their whole range before this: ${typeMix(before)}.`,
          ].filter(Boolean),
          range: {
            prompt: `${narr}. Mark the hands in ${V}’s range that ${plural} here.`,
            target: plural,
            view: classView(h, st.board, w),
            truth: classTruth(h, st.board, w, (j) => prob(node, n, a, j)),
          },
        },
        row,
        st: after,
        act,
      },
    ]
  }
  // What share of the hands that take the action fall in one bucket: the bucket the action says most about.
  const tb = HAND_TYPES.reduce((s, k) => s + before[k], 0)
  const ta = row.combos
  const buckets: Bucket[] = ['strong', 'topPlus', 'pair', 'draw', 'air']
  const pick = buckets
    .map((b) => ({ b, now: bucketOf(row.types!, b) / ta, was: bucketOf(before, b) / tb }))
    .sort((x, y) => Math.abs(y.now - y.was) - Math.abs(x.now - x.was))[0]
  return [
    {
      kind: 'ask',
      q: {
        kind: 'bucket',
        street,
        text: `${narr}. Of the hands that ${pluralVerb(node.actions[a], label)} here, what share is ${BUCKET_WORDS[pick.b]}?`,
        answer: pick.now,
        unit: '%',
        tolerance: 0.1,
        working: [
          `${V} ${pluralVerb(node.actions[a], label).replace(/^(\w+)/, (x) => (x === 'go' ? 'goes' : `${x}s`))} with ${fmtN(ta)} combos (${pct(share)} of their range); ${fmtN(bucketOf(row.types!, pick.b))} of them are ${BUCKET_WORDS[pick.b].split(' (')[0].split(':')[0]}: ${pct(pick.now)}.`,
          `Before this action it was ${pct(pick.was)} of their range, so this action makes it ${pick.now > pick.was + 0.02 ? 'more' : pick.now < pick.was - 0.02 ? 'less' : 'about as'} likely${Math.abs(pick.now - pick.was) <= 0.02 ? ' as before' : ''}.`,
          `All of it: ${typeMix(row.types!)}.`,
        ],
      },
      row,
      st: after,
      act,
    },
  ]
}

// ---------- After the flop: your decisions ----------

export interface DecisionSpot {
  st: PfState & { node: PfDecision }
  street: 'flop' | 'turn' | 'river'
  /** Chips in the middle, including this street's bets. */
  potNow: number
  /** Chips to call (0 when not facing a bet). */
  toCall: number
  /** Equity a call needs from the price alone, when facing a bet. */
  need: number | null
  /** The opponent's weight on each of their hands here, your cards and the board removed. */
  vw: Float64Array
  /** Your all-in equity against each of their hands on this board (NaN where none). */
  eqv: Float64Array
  /** Your equity against their range here. */
  equity: number
}

export function decisionSpot(h: WalkHand, st: PfState & { node: PfDecision }, eqv: Float64Array): DecisionSpot {
  const vw = villainWeights(h, st)
  const potNow = st.pot + st.invested[0] + st.invested[1]
  const toCall = st.invested[1 - h.hero] - st.invested[h.hero]
  return {
    st,
    street: st.street,
    potNow,
    toCall,
    need: toCall > 0 ? toCall / (potNow + toCall) : null,
    vw,
    eqv,
    equity: equityAgainst(eqv, vw),
  }
}

/** Your equities against the opponent's hands on this board, worked out here (tests, and the river). */
export function heroEquities(h: WalkHand, board: readonly number[]): Float64Array {
  const v = (1 - h.hero) as 0 | 1
  return comboEquities(handCards(h.f, h.hero, h.hands[h.hero]), board, h.f.hands[v], includeMask(h))
}

/** The bet whose fold equity is asked: the size the solution uses most with this hand, or with the whole range when this hand never bets. */
export function probeBet(h: WalkHand, st: PfState & { node: PfDecision }): number | null {
  const node = st.node
  const n = handCount(h.f, h.hero)
  const bets = node.actions.map((a, i) => ({ a, i })).filter((x) => x.a.kind === 'bet' || x.a.kind === 'raise' || x.a.kind === 'allin')
  if (!bets.length) return null
  const mine = bets.map((x) => prob(node, n, x.i, h.hands[h.hero]))
  let k = mine.indexOf(Math.max(...mine))
  if (mine[k] < 0.05) {
    const tot = bets.map((x) => {
      let s = 0
      for (let j = 0; j < n; j++) {
        const [a, b] = handCards(h.f, h.hero, j)
        s += h.weights[h.hero][classOf(a, b)] * st.reach[h.hero][j] * prob(node, n, x.i, j)
      }
      return s
    })
    k = tot.indexOf(Math.max(...tot))
  }
  return bets[k].i
}

/** How the opponent answers a bet or raise of yours: share folding, calling, raising (over their range here). */
export function replyShares(h: WalkHand, d: DecisionSpot, action: number): { after: PfState; fold: number; call: number; raise: number; by: number[] } | null {
  const after = advance(h.f, d.st, { action })
  if (!after || after.node.tag !== 0) return null
  const reply = after.node
  const vn = handCount(h.f, reply.player)
  const tot = sum(d.vw)
  const by = reply.actions.map((_, r) => {
    let s = 0
    for (let j = 0; j < vn; j++) if (d.vw[j] > 0) s += d.vw[j] * prob(reply, vn, r, j)
    return tot > 0 ? s / tot : 0
  })
  let fold = 0
  let call = 0
  let raise = 0
  reply.actions.forEach((a, r) => {
    if (a.kind === 'fold') fold += by[r]
    else if (a.kind === 'call' || a.kind === 'check') call += by[r]
    else raise += by[r]
  })
  return { after, fold, call, raise, by }
}

/** The river's "share that beats you", from the opponent's weights (`weights`: another picture of their range). */
export function beatsShare(
  h: WalkHand,
  d: DecisionSpot,
  weights: ArrayLike<number> = d.vw,
): { beats: number; ties: number; total: number; byType: Record<HandType, { beats: number; other: number }> } {
  const v = (1 - h.hero) as 0 | 1
  const mine = evaluate([...d.st.board, ...handCards(h.f, h.hero, h.hands[h.hero])])
  const types = typesOn(h.f, v, d.st.board)
  const byType = Object.fromEntries(HAND_TYPES.map((t) => [t, { beats: 0, other: 0 }])) as Record<HandType, { beats: number; other: number }>
  let beats = 0
  let ties = 0
  let total = 0
  for (let j = 0; j < weights.length; j++) {
    const w = weights[j]
    if (w <= 0) continue
    const s = evaluate([...d.st.board, ...handCards(h.f, v, j)])
    total += w
    const t = HAND_TYPES[types[j]] ?? 'air'
    if (s > mine) {
      beats += w
      byType[t].beats += w
    } else {
      if (s === mine) ties += w
      byType[t].other += w
    }
  }
  return { beats, ties, total, byType }
}

function describeSide(by: Record<HandType, { beats: number; other: number }>, side: 'beats' | 'other'): string {
  const list = HAND_TYPES.map((t) => ({ t, w: by[t][side] }))
    .filter((x) => x.w >= 0.5)
    .sort((a, b) => b.w - a.w)
    .slice(0, 3)
  return list.length ? list.map((x) => `${TYPE_SHORT[x.t]} (${fmtN(x.w)})`).join(', ') : 'almost nothing'
}

/** Your equity against each hand type in their range: "two pair+ (12% of their range): you have 8%". */
function equityByType(h: WalkHand, d: DecisionSpot): string[] {
  const v = (1 - h.hero) as 0 | 1
  const types = typesOn(h.f, v, d.st.board)
  const acc = HAND_TYPES.map(() => ({ w: 0, e: 0 }))
  let tot = 0
  for (let j = 0; j < d.vw.length; j++) {
    const w = d.vw[j]
    if (w <= 0 || types[j] === 255 || Number.isNaN(d.eqv[j])) continue
    acc[types[j]].w += w
    acc[types[j]].e += w * d.eqv[j]
    tot += w
  }
  return HAND_TYPES.map((t, i) => ({ t, ...acc[i] }))
    .filter((x) => tot > 0 && x.w / tot >= 0.08)
    .sort((a, b) => b.w - a.w)
    .map((x) => `${TYPE_SHORT[x.t]} (${pct(x.w / tot)} of their range): you have ${pct(x.e / x.w)}`)
}

/**
 * The questions at one of your decisions: the price when facing a bet, your equity (on the river:
 * the share of their range that beats you), and the fold equity of a bet when you can bet. Ends
 * with the decision itself.
 */
export function heroDecisionItems(h: WalkHand, d: DecisionSpot, policy: Policy, memo: Memo): Item[] {
  const V = h.names[1 - h.hero]
  const street = d.street
  const hand = handText(heroCardsOf(h))
  const items: Item[] = []
  const tot = sum(d.vw)
  const short = tight(policy, memo)

  if (d.need !== null) {
    const call = bbText(d.toCall / CB)
    const pot = bbText(d.potNow / CB)
    const work = `Needed equity = call ÷ (pot after you call) = ${call} ÷ (${pot} + ${call}) = ${pct(d.need)}.`
    if (policy.detail === 'key' && (policy.priceStreak >= PRICE_FADE || short))
      items.push({ kind: 'note', street, text: `The price: you call ${call} to win ${pot}. ${work}`, sheet: { kind: 'price', value: d.need, secret: false } })
    else
      items.push({
        kind: 'ask',
        sheet: true,
        q: {
          kind: 'price',
          street,
          text: `The price: you must call ${call} to win a pot of ${pot}. What equity do you need to break even?`,
          answer: d.need,
          unit: '%',
          tolerance: 0.02,
          working: [work, 'This is the price alone. Equity you will not fully realize later (or extra you will win) moves the real line; the EV breakdown after your decision shows by how much.'],
        },
      })
  }

  const eqLine = d.need !== null ? { at: d.need, what: `the ${pct(d.need)} you need to call`, noun: 'equity' } : undefined
  if (street === 'river') {
    const r = beatsShare(h, d)
    const behind = r.total > 0 ? (r.beats + r.ties / 2) / r.total : 0
    items.push({
      kind: 'ask',
      sheet: true,
      q: {
        kind: 'beats',
        street,
        text: d.toCall > 0 ? `What share of ${V}’s betting range here beats your ${hand}?` : `What share of ${V}’s range here beats your ${hand}?`,
        answer: behind,
        unit: '%',
        tolerance: 0.1,
        working: [
          `${V} gets here with about ${fmtN(r.total)} combos, after removing the ones your cards and the board block.`,
          `${fmtN(r.beats)} beat you: ${describeSide(r.byType, 'beats')}.`,
          `${fmtN(r.total - r.beats)} do not: ${describeSide(r.byType, 'other')}${r.ties >= 0.5 ? `, including ${fmtN(r.ties)} that tie` : ''}.`,
          `So ${pct(behind)} of the range beats you, and your equity is ${pct(d.equity)}${r.ties >= 0.5 ? ' (ties count half)' : ''}. On the river this is exact.`,
        ],
        line: eqLine ? { ...eqLine, complement: true } : undefined,
      },
    })
    memo.eqKey = `${d.st.board.length}|${memo.infoActs}`
  } else {
    const key = `${d.st.board.length}|${memo.infoActs}`
    const work = [
      `Against ${V}’s ${fmtN(tot)} combos here, over every ${street === 'flop' ? 'turn and river' : 'river'}: ${pct(d.equity)}.`,
      ...(() => {
        const by = equityByType(h, d)
        return by.length ? [`By what they hold: ${by.join('; ')}.`] : []
      })(),
      'Equity is the share of the pot you win on average if all the cards are dealt with no more betting. Betting on later streets changes how much of it you actually get.',
    ]
    if (policy.detail === 'key' && memo.eqKey === key)
      items.push({
        kind: 'note',
        street,
        text: `Your equity is still ${pct(d.equity)}: neither their range nor the board has changed since you last worked it out.`,
        plain: 'Neither their range nor the board has changed since you last worked out your equity.',
        sheet: { kind: 'equity', value: d.equity, secret: true },
      })
    else
      items.push({
        kind: 'ask',
        sheet: true,
        q: {
          kind: 'equity',
          street,
          text: `Your ${hand} against ${V}’s range here: what is your equity?`,
          answer: d.equity,
          unit: '%',
          tolerance: 0.07,
          working: work,
          line: eqLine,
        },
      })
    memo.eqKey = key
  }

  if (d.toCall === 0) {
    const b = probeBet(h, d.st)
    const rep = b !== null ? replyShares(h, d, b) : null
    if (b !== null && rep) {
      const label = actionLabel(d.st.node.actions[b], d.st, h.hero)
      const B = (rep.after.invested[h.hero] - d.st.invested[h.hero]) / CB
      const pot = d.potNow / CB
      const be = B / (pot + B)
      if (short && items.some((x) => x.kind === 'ask'))
        items.push({
          kind: 'note',
          street,
          text: `If you ${youDo(label)}, ${V} folds ${pct(rep.fold)} of the time; a bet that never wins when called needs ${pct(be)} (bet ÷ (pot + bet)).`,
          plain: `If you ${youDo(label)}, a bet that never wins when called needs ${pct(be)} folds (bet ÷ (pot + bet)).`,
          sheet: { kind: 'foldEq', value: rep.fold, secret: true },
        })
      else {
        const reply = rep.after.node as PfDecision
        const vn = handCount(h.f, reply.player)
        const folds = reply.actions.map((x, r) => (x.kind === 'fold' ? r : -1)).filter((r) => r >= 0)
        items.push({
        kind: 'ask',
        sheet: true,
        q: {
          kind: 'foldEq',
          street,
          text: `If you ${youDo(label)}, how often does ${V} fold?`,
          answer: rep.fold,
          unit: '%',
          tolerance: 0.1,
          working: [
            `Facing that bet, ${V} folds ${pct(rep.fold)}, calls ${pct(rep.call)}${rep.raise >= 0.005 ? ` and raises ${pct(rep.raise)}` : ''} (their solved strategy, over their range here).`,
            `A bet that never wins when called breaks even when they fold bet ÷ (pot + bet) = ${bbText(B)} ÷ (${bbText(pot)} + ${bbText(B)}) = ${pct(be)} of the time.`,
            rep.fold >= be
              ? `They fold more than that, so the folds alone pay for the bet${rep.raise >= 0.005 ? ' (before counting their raises)' : ''}.`
              : 'They fold less than that, so the bet has to win often enough when called, or later.',
          ],
          line: { at: be, what: `the ${pct(be)} a bet needs to break even on folds alone`, noun: 'fold rate' },
          range: {
            prompt: `If you ${youDo(label)}, mark the hands in ${V}’s range that continue (call or raise).`,
            target: 'continue',
            view: classView(h, d.st.board, d.vw),
            truth: classTruth(h, d.st.board, d.vw, (j) => 1 - folds.reduce((s2, r) => s2 + prob(reply, vn, r, j), 0)),
            invert: true,
          },
        },
      })
      }
    }
  }
  items.push({ kind: 'decide', street, st: d.st, spot: d })
  memo.asked += items.filter((x) => x.kind === 'ask').length
  return items
}

// ---------- Walking the hand ----------

export interface WalkHooks {
  /** Solves a river (the browser's river solver, or a test's). */
  solve: RiverSolve
  /** Called when a turn card comes (the app loads that card's EVs). */
  onTurn?: (card: number) => Promise<void>
  /** Your per-hand equities on this board (comboEquities, in a worker in the app). */
  equities: (board: number[]) => Promise<Float64Array>
}

/**
 * Plays on from `st` (the flop root, or the state after your action) until your next decision or
 * the end of the hand: cards come from the hand's shuffled deck, the opponent acts with the solved
 * strategy for their exact hand, rivers are solved by `hooks.solve`. Returns the items to show and,
 * at a decision, the numbers behind it.
 */
export async function walkOn(
  h: WalkHand,
  st: PfState,
  policy: Policy,
  memo: Memo,
  rng: Rng,
  hooks: WalkHooks,
): Promise<{ st: PfState; items: Item[]; spot: DecisionSpot | null }> {
  const items: Item[] = []
  if (st.steps.length === 0) items.push({ kind: 'street', street: 'flop', cards: [...st.board], st })
  for (let guard = 0; guard < 64; guard++) {
    const node = st.node
    if (node.tag === 3) return { st, items, spot: null }
    if (node.tag === 1) {
      const card = h.deal(cardsThatCanCome(h.f, st, h.hands))
      st = advance(h.f, st, { card })!
      await hooks.onTurn?.(card)
      items.push({ kind: 'street', street: 'turn', cards: [card], st })
      continue
    }
    if (node.tag === 2) {
      const card = h.deal(cardsThatCanCome(h.f, st, h.hands))
      const { root, info } = await hooks.solve(st, card)
      st = enterRiver(st, card, root, info)
      items.push({ kind: 'street', street: 'river', cards: [card], st })
      continue
    }
    if (node.player !== h.hero) {
      const n = handCount(h.f, node.player)
      const a = Math.max(
        0,
        weightedIndex(
          node.actions.map((_, i) => prob(node, n, i, h.hands[node.player])),
          rng,
        ),
      )
      items.push(...villainActionItems(h, st, a, policy, memo))
      st = advance(h.f, st, { action: a })!
      continue
    }
    const here = st as PfState & { node: PfDecision }
    const eqv = await hooks.equities([...st.board])
    const spot = decisionSpot(h, here, eqv)
    items.push(...heroDecisionItems(h, spot, policy, memo))
    return { st, items, spot }
  }
  throw new Error('The hand did not finish')
}

/** The flop root of the hand. */
export const flopStart = (h: WalkHand) => initialState(h.f)

// ---------- After your decision ----------

export interface Part {
  kind: 'fold' | 'raise' | 'showdown' | 'later'
  label: string
  /** bb */
  value: number
}

export interface Breakdown {
  action: number
  label: string
  /** The solver's EV of the action, bb. Equal to the sum of the parts. */
  total: number
  parts: Part[]
  /** The part that comes from betting later (null on the river or with no chips left). */
  later: number | null
  /** One sentence on what the later part means for this hand. */
  sentence: string | null
}

/** Whether checking here ends the betting on this street. */
const closesStreet = (after: PfState) => after.node.tag !== 0

/**
 * Your action's EV split into where it comes from, all in bb and adding up to the solver's EV:
 * - bet or raise: they fold (+ fold share × pot); they raise (raise share × (your EV at the node
 *   after their raise − your bet)); they call: your share at showdown if no more money went in
 *   (equity against the calling range × final pot − bet, times the call share), and later streets
 *   (the rest).
 * - call, or check: your share if no more money went in (equity × pot after calling − call), and
 *   later streets (the rest).
 * On the river (or with no chips left behind) there is no later part, and everything is exact.
 * Null for folds and when the node has no EVs for this hand.
 */
export function breakdown(h: WalkHand, d: DecisionSpot, action: number): Breakdown | null {
  const node = d.st.node
  const n = handCount(h.f, h.hero)
  const hh = h.hands[h.hero]
  const evc = handEvs(node, n, hh)
  if (!evc) return null
  const a = node.actions[action]
  if (a.kind === 'fold') return null
  const total = evc[action] / CB
  const label = actionLabel(a, d.st, h.hero)
  const after = advance(h.f, d.st, { action })!
  const potBb = d.potNow / CB
  const parts: Part[] = []
  let later: number | null = null

  if (a.kind === 'call' || a.kind === 'check') {
    const potAfter = (after.pot + after.invested[0] + after.invested[1]) / CB
    const put = (after.invested[h.hero] - d.st.invested[h.hero]) / CB
    const show = d.equity * potAfter - put
    const closes = a.kind === 'call' || closesStreet(after)
    const noMore = closes && (d.street === 'river' || Math.min(after.stacks[0], after.stacks[1]) <= 0)
    const showLabel = `Your ${pct(d.equity)} share of the ${bbText(potAfter)} pot${put > 0 ? `, minus your ${bbText(put)} call` : ''}${noMore ? ', at showdown' : ', if no more money went in'}`
    if (noMore) parts.push({ kind: 'showdown', label: showLabel, value: total })
    else {
      parts.push({ kind: 'showdown', label: showLabel, value: show })
      later = total - show
      parts.push({
        kind: 'later',
        label: closes ? 'Later streets' : d.street === 'river' ? `${h.names[1 - h.hero]}’s bets after your check` : `${h.names[1 - h.hero]}’s bets and later streets`,
        value: later,
      })
    }
  } else {
    const rep = replyShares(h, d, action)
    if (!rep) return null
    const reply = rep.after.node as PfDecision
    const B = (rep.after.invested[h.hero] - d.st.invested[h.hero]) / CB
    let known = 0
    if (rep.fold > 0) {
      const v = rep.fold * potBb
      parts.push({ kind: 'fold', label: `They fold ${pct(rep.fold)} → you win the ${bbText(potBb)} pot`, value: v })
      known += v
    }
    let unknownRaise = false
    reply.actions.forEach((ra, r) => {
      if (ra.kind !== 'raise' && ra.kind !== 'allin') return
      const p = rep.by[r]
      if (p < 1e-6) return
      const child = reply.children[r]
      const ev = child.tag === 0 && child.player === h.hero ? handEvs(child, n, hh) : null
      if (!ev || child.tag !== 0) {
        unknownRaise = true
        return
      }
      let evR = 0
      ev.forEach((x, k) => (evR += prob(child, n, k, hh) * x))
      evR /= CB
      const v = p * (evR - B)
      const size = ra.kind === 'allin' ? 'go all-in' : `raise to ${bbText(ra.amount / CB)}`
      // How often your hand folds to the raise in the solution.
      const foldP = child.actions.reduce((s, x, k) => s + (x.kind === 'fold' ? prob(child, n, k, hh) : 0), 0)
      const then =
        foldP >= 0.995
          ? `you fold to the raise and lose your ${bbText(B)} bet`
          : foldP >= 0.05
            ? `you fold ${pct(foldP)} of the time and play on otherwise (worth ${evText(evR)} at that point, folds counted as 0), minus your ${bbText(B)} bet`
            : `you play on from there (worth ${evText(evR)} at that point), minus your ${bbText(B)} bet`
      parts.push({ kind: 'raise', label: `They ${size} ${pct(p)} of the time → ${then}`, value: v })
      known += v
    })
    const ci = reply.actions.findIndex((x) => x.kind === 'call')
    if (ci >= 0 && rep.by[ci] > 0) {
      const pc = rep.by[ci]
      const afterCall = advance(h.f, rep.after, { action: ci })!
      const potCall = (afterCall.pot + afterCall.invested[0] + afterCall.invested[1]) / CB
      const vn = handCount(h.f, reply.player)
      const wc = new Float64Array(d.vw.length)
      for (let j = 0; j < vn; j++) if (d.vw[j] > 0) wc[j] = d.vw[j] * prob(reply, vn, ci, j)
      const eqC = equityAgainst(d.eqv, wc)
      const noMore = d.street === 'river' || Math.min(afterCall.stacks[0], afterCall.stacks[1]) <= 0
      const show = pc * (eqC * potCall - B)
      const showLabel = `They call ${pct(pc)} → your ${pct(eqC)} share of the ${bbText(potCall)} pot, minus your ${bbText(B)} bet${noMore ? ', at showdown' : ', if no more money went in'}`
      if (noMore && !unknownRaise) parts.push({ kind: 'showdown', label: showLabel, value: total - known })
      else {
        parts.push({ kind: 'showdown', label: showLabel, value: show })
        later = total - known - show
        parts.push({ kind: 'later', label: unknownRaise ? 'Their raises and later streets' : 'Later streets, when called', value: later })
      }
    } else {
      // Nothing calls (a pure fold-or-raise reply): whatever is left is the rest of the hand.
      const rest = total - known
      if (Math.abs(rest) >= 0.005) parts.push({ kind: 'later', label: 'The rest of the hand', value: rest })
    }
  }
  const sentence =
    later === null
      ? null
      : d.street === 'river'
        ? `This part (${evText(later)}) is what their betting after your check adds or costs, compared with checking the hand down.`
        : laterSentence(h, d, later)
  return { action, label, total, parts, later, sentence }
}

/** The later part counts as "about zero" within this many bb. */
export const laterNoise = (potBb: number) => Math.max(0.1, 0.03 * potBb)

/** One honest sentence about the later-streets part, from facts about this hand: position, what it holds, draws. */
export function laterSentence(h: WalkHand, d: DecisionSpot, later: number): string {
  const potBb = d.potNow / CB
  const hole = handCards(h.f, h.hero, h.hands[h.hero])
  const t = handType(hole, d.st.board)
  const read = readHand(hole, d.st.board)
  const draw = read.draws.some((x) => !x.includes('backdoor'))
  const oop = h.hero === 0
  if (Math.abs(later) <= laterNoise(potBb)) return `About zero (${evText(later)}): from here this hand wins roughly its equity share.`
  const why: string[] = []
  if (later < 0) {
    if (oop) why.push('you are out of position (you act first on every later street)')
    if (t === 'top' || t === 'pair') why.push('one pair often faces bets it must fold to or pay off')
    if (t === 'air' && !draw) why.push('with no pair and no draw it often gives up to a bet')
    if (draw) why.push('a draw that misses rarely wins at showdown')
    return `Negative (${evText(later)}): this hand will not realize all its equity from here.${why.length ? ` Likely reasons: ${why.slice(0, 2).join('; ')}.` : ''}`
  }
  if (draw) why.push('a draw that comes in can win a bigger pot (implied odds)')
  if (t === 'strong') why.push('a strong hand gets paid on later streets')
  if (!oop) why.push('you are in position (you act last on every later street)')
  return `Positive (${evText(later)}): this hand makes more than its raw equity share from here.${why.length ? ` Likely reasons: ${why.slice(0, 2).join('; ')}.` : ''}`
}

export interface Review {
  graded: PfGraded
  labels: string[]
  /** Actions worth the same as the best (within 0.05bb), with EVs. */
  equal: boolean[]
  mine: Breakdown | null
  /** The best action's breakdown, when you chose another. */
  best: Breakdown | null
  /** After a fold that gives up more than a little: the call to play on with. */
  playOn: number | null
  /** Every step, flop and turn: "more or less than its equity share?", asked before the reveal. */
  realize: Question | null
  /** The later-streets sign of your action: 1 more, 0 about the same, −1 less. */
  sign: number | null
}

export function reviewDecision(h: WalkHand, d: DecisionSpot, action: number, detail: Detail): Review {
  const node = d.st.node
  const n = handCount(h.f, h.hero)
  const graded = gradePf(node, n, h.hands[h.hero], action, d.potNow)
  const labels = node.actions.map((a) => actionLabel(a, d.st, h.hero))
  const evs = graded.evs
  const top = evs ? Math.max(...evs.filter((_, i) => graded.mix[i] > 0.001 || i === graded.best)) : 0
  const equal = node.actions.map((_, i) => !!evs && evs[i] >= top - 0.05)
  const mine = breakdown(h, d, action)
  const best = graded.best !== undefined && graded.best !== action ? breakdown(h, d, graded.best) : null
  const potBb = d.potNow / CB
  const ci = node.actions.findIndex((a) => a.kind === 'call')
  const playOn =
    node.actions[action].kind === 'fold' && ci >= 0 && graded.evLoss !== undefined && graded.evLoss >= Math.max(0.2, 0.02 * potBb) ? ci : null
  const sign = mine && mine.later !== null ? (Math.abs(mine.later) <= laterNoise(potBb) ? 0 : mine.later > 0 ? 1 : -1) : null
  const realize: Question | null =
    detail === 'every' && d.street !== 'river' && sign !== null && mine
      ? {
          kind: 'realize',
          street: d.street,
          text: `Before the numbers: from here, will your hand make more or less than its raw equity share${node.actions[action].kind === 'bet' || node.actions[action].kind === 'raise' || node.actions[action].kind === 'allin' ? ' when they call' : ''}?`,
          answer: sign,
          unit: 'choice',
          choices: [
            { value: 1, label: 'More' },
            { value: 0, label: 'About the same' },
            { value: -1, label: 'Less' },
          ],
          tolerance: 0,
          working: [mine.sentence ?? ''],
        }
      : null
  return { graded, labels, equal, mine, best, playOn, realize, sign }
}

/** Facing a bet, a call or fold against the raw price that cost EV (brings the price question back). */
export function againstPrice(d: DecisionSpot, action: number, graded: PfGraded): boolean {
  if (d.need === null || graded.basis !== 'ev' || (graded.evLoss ?? 0) < 0.1) return false
  const kind = d.st.node.actions[action].kind
  return (kind === 'call' && d.equity < d.need - 0.02) || (kind === 'fold' && d.equity > d.need + 0.02)
}

// ---------- Grading estimates ----------

export type EstGrade = 'close' | 'near' | 'off'

export function gradeEstimate(q: Question, given: number): EstGrade {
  if (q.unit === 'choice') return given === q.answer ? 'close' : 'off'
  const err = Math.abs(given - q.answer)
  return err <= q.tolerance + 1e-9 ? 'close' : err <= 2 * q.tolerance + 1e-9 ? 'near' : 'off'
}

/** "You were 12 points high", "Spot on". */
export function errorWords(q: Question, given: number): string {
  if (q.unit === 'choice') {
    const word = (x: number) => q.choices?.find((c) => c.value === x)?.label.toLowerCase() ?? String(x)
    return given === q.answer ? 'Right' : `You said ${word(given)}; it is ${word(q.answer)}`
  }
  const d = Math.round((given - q.answer) * 100)
  if (d === 0) return 'Spot on'
  return `You were ${Math.abs(d)} point${Math.abs(d) === 1 ? '' : 's'} ${d > 0 ? 'high' : 'low'}`
}

/** Which side of the line that matters the estimate fell on, compared with the true value. */
export function lineWords(q: Question, given: number): { ok: boolean; text: string } | null {
  if (!q.line) return null
  const conv = (x: number) => (q.line!.complement ? 1 - x : x)
  const est = conv(given)
  const truth = conv(q.answer)
  const at = q.line.at
  const noun = q.line.noun
  if (Math.abs(truth - at) < 0.01) return { ok: true, text: `The true ${noun} (${pct(truth)}) sits right on ${q.line.what}, so either side is close.` }
  const sideT = truth > at
  const sideE = est > at
  const where = (up: boolean) => (up ? 'above' : 'below')
  const estText = q.line.complement ? `your estimate (about ${pct(est)} ${noun})` : 'your estimate'
  if (sideT === sideE) return { ok: true, text: `Right side of the line: ${estText} and the true ${noun} (${pct(truth)}) are both ${where(sideT)} ${q.line.what}.` }
  return { ok: false, text: `Wrong side of the line: ${estText} is ${where(sideE)} ${q.line.what}, but the true ${noun} (${pct(truth)}) is ${where(sideT)} it.` }
}

// ---------- Painting a range ----------

/** "Some" on the paint brush counts as half the class. */
export const SOME = 0.5

/** Share of the range's combos marked: marks are 0, SOME or 1 per hand class. */
export function markedShare(view: ClassView, marks: readonly number[]): number {
  let tot = 0
  let m = 0
  for (let c = 0; c < 169; c++) {
    tot += view.combos[c]
    m += view.combos[c] * (marks[c] ?? 0)
  }
  return tot > 0 ? m / tot : 0
}

/** The number a painting answers: the marked share, or 1 − it for fold equity (you mark the hands that continue). */
export function paintValue(r: RangeAsk, marks: readonly number[], view: ClassView = r.view): number {
  const s = markedShare(view, marks)
  return r.invert ? 1 - s : s
}

/** Combos marked, by hand type (postflop). */
export function markedTypes(view: ClassView, marks: readonly number[]): Record<HandType, number> {
  const out = emptyTypes()
  if (!view.byType) return out
  for (let c = 0; c < 169; c++) {
    const m = marks[c] ?? 0
    if (m > 0) HAND_TYPES.forEach((t, k) => (out[t] += m * view.byType![c][k]))
  }
  return out
}

/** 1 − Σ combos × |your mark − the solver's share| ÷ Σ combos: 1 is a perfect painting. */
export function paintAccuracy(view: ClassView, marks: readonly number[], truth: readonly number[]): number {
  let tot = 0
  let err = 0
  for (let c = 0; c < 169; c++) {
    const w = view.combos[c]
    if (w <= 0) continue
    tot += w
    err += w * Math.abs((marks[c] ?? 0) - truth[c])
  }
  return tot > 0 ? 1 - err / tot : 1
}

/** Below this share of a class taking the action, marking it is "too wide"; at or above MISS_AT, leaving it out is "missed". */
export const WIDE_AT = 0.25
export const MISS_AT = 0.75

/** The classes you marked that the solver rarely takes the action with, and the ones you left out that it nearly always does; heaviest first. */
export function paintMisses(
  view: ClassView,
  marks: readonly number[],
  truth: readonly number[],
  limit = 8,
): { tooWide: number[]; missed: number[]; tooWideCount: number; missedCount: number } {
  const inRange = (c: number) => view.combos[c] > 1e-6
  const by = (xs: number[]) => xs.sort((a, b) => view.combos[b] - view.combos[a] || a - b)
  const all = Array.from({ length: 169 }, (_, c) => c).filter(inRange)
  const wide = by(all.filter((c) => (marks[c] ?? 0) > 0 && truth[c] <= WIDE_AT))
  const missed = by(all.filter((c) => (marks[c] ?? 0) === 0 && truth[c] >= MISS_AT))
  return { tooWide: wide.slice(0, limit), missed: missed.slice(0, limit), tooWideCount: wide.length, missedCount: missed.length }
}

/** The hand type most of a class's combos (by weight) fall in, or null when none are in the range. */
export function majorityType(byType: readonly number[] | undefined): HandType | null {
  if (!byType) return null
  let k = -1
  let best = 0
  byType.forEach((x, i) => {
    if (x > best + 1e-12) {
      best = x
      k = i
    }
  })
  return k >= 0 ? HAND_TYPES[k] : null
}

/** In-range classes grouped by their majority hand type, with the combos in each group. */
export function typeGroups(view: ClassView): Record<HandType, { classes: number[]; combos: number }> {
  const out = Object.fromEntries(HAND_TYPES.map((t) => [t, { classes: [] as number[], combos: 0 }])) as Record<HandType, { classes: number[]; combos: number }>
  for (let c = 0; c < 169; c++) {
    if (view.combos[c] <= 1e-6) continue
    const t = majorityType(view.byType?.[c])
    if (!t) continue
    out[t].classes.push(c)
    out[t].combos += view.combos[c]
  }
  return out
}

let orderCache: { eq: Float32Array; order: number[] } | null = null
/** Hand classes from strongest to weakest preflop: by equity against a random hand (the preflop equity table). */
export function strengthOrder(eq: Float32Array): number[] {
  if (orderCache?.eq === eq) return orderCache.order
  const ones = new Array(169).fill(1)
  const e = HAND_CLASSES.map((_, c) => equityVsRange(c, ones, eq))
  const order = HAND_CLASSES.map((_, c) => c).sort((a, b) => e[b] - e[a] || a - b)
  orderCache = { eq, order }
  return order
}

/** Marks the strongest classes of the range (in `order`) until `share` of its combos is covered. */
export function topMarks(view: ClassView, order: readonly number[], share: number): number[] {
  const marks = new Array(169).fill(0)
  const tot = view.combos.reduce((s, x) => s + x, 0)
  let got = 0
  for (const c of order) {
    if (view.combos[c] <= 1e-6) continue
    if (got >= share * tot - 1e-9) break
    marks[c] = 1
    got += view.combos[c]
  }
  return marks
}

// ---------- The range as you have it (feedback at the end of the hand) ----------

/** A believed opponent range: by class preflop (169 weights), by hand after the flop. */
export type Belief = { kind: 'pre'; w: number[] } | { kind: 'post'; w: Float64Array; board: number[] }

export interface BeliefTrail {
  /** The believed range before each item (same index as the items), up to `upto`. */
  before: Belief[]
  /** After the last item looked at. */
  last: Belief
  /** Combos your preflop picture gave them that they never hold here (outside the flop solution's range for them). */
  phantom: number
  /** Paintings that would have left them no hands (ignored: the range before them was kept), by item index. */
  emptied: number[]
  /** The believed range after each opponent action (and at the start), like the true funnel's rows. */
  rows: (FunnelRow & { index: number })[]
}

/**
 * Follows the opponent's range as you have painted it. Preflop, each class weight is multiplied by
 * your mark where you painted their action and by the solution's frequency where you did not; at the
 * flop it becomes per-hand weights (the true preflop weights, rescaled by your marks), restricted to
 * the hands the flop solution has for them. After the flop, each action you painted multiplies each
 * hand by your mark for its class, and each one you did not paint by the solved strategy for that hand.
 * Hands that use the board or your cards are removed as cards come. Fold-equity paintings change nothing.
 * With no paintings at all this is exactly the true range (villainWeights).
 */
export function beliefTrail(h: WalkHand, items: readonly Item[], marks: Readonly<Record<number, readonly number[] | undefined>>, upto = items.length): BeliefTrail {
  const v = (1 - h.hero) as 0 | 1
  const heroCards = handCards(h.f, h.hero, h.hands[h.hero])
  const avail = availability(heroCards)
  const cls = classesOf(h.f, v)
  const n = handCount(h.f, v)
  let pre = new Array(169).fill(1)
  const truePre = new Array(169).fill(1)
  let cur: Belief = { kind: 'pre', w: pre }
  const before: Belief[] = []
  const emptied: number[] = []
  const rows: BeliefTrail['rows'] = []
  let phantom = 0
  const rowOf = (b: Belief, label: string, street: WStreet, index: number) => {
    const r = b.kind === 'pre' ? preRow(b.w, avail, label) : postRow(h, b.board, b.w, street, label)
    rows.push({ ...r, index })
  }
  const blocked = (j: number, cards: readonly number[]) => {
    const [c1, c2] = handCards(h.f, v, j)
    return cards.includes(c1) || cards.includes(c2)
  }
  for (let i = 0; i < Math.min(upto, items.length); i++) {
    before.push(cur)
    const it = items[i]
    if (it.kind === 'street' && it.street !== 'preflop') {
      if (cur.kind === 'pre') {
        // To the flop: the true preflop weights, rescaled class by class by your picture of them.
        const board = [...it.cards]
        const w = new Float64Array(n)
        for (let j = 0; j < n; j++) {
          const c = cls[j]
          if (h.weights[v][c] <= 0 || truePre[c] <= 0 || blocked(j, [...heroCards, ...board])) continue
          w[j] = h.weights[v][c] * (pre[c] / truePre[c])
        }
        // Classes you gave them that the true range does not have (beyond what the solution itself gives them).
        for (let c = 0; c < 169; c++) {
          if (truePre[c] <= 0) phantom += pre[c] * avail[c]
          else if (h.weights[v][c] <= 0) phantom += Math.max(0, pre[c] - truePre[c]) * avail[c]
        }
        cur = { kind: 'post', w, board }
      } else {
        const board: number[] = [...cur.board, ...it.cards]
        const w: Float64Array = cur.w.slice()
        for (let j = 0; j < n; j++) if (w[j] > 0 && blocked(j, it.cards)) w[j] = 0
        cur = { kind: 'post', w, board }
      }
      continue
    }
    if (it.kind !== 'note' && it.kind !== 'ask') continue
    const m = it.kind === 'ask' ? marks[i] : undefined
    if (it.act?.kind === 'pre') {
      const frac = it.act.frac
      for (let c = 0; c < 169; c++) truePre[c] *= frac[c]
      const next = pre.map((x, c) => x * (m ? m[c] : frac[c]))
      if (next.some((x, c) => x * avail[c] > 1e-9)) pre = next
      else emptied.push(i)
      cur = { kind: 'pre', w: pre }
    } else if (it.act?.kind === 'post' && cur.kind === 'post') {
      const node = it.act.st.node as PfDecision
      const a = it.act.a
      const w = new Float64Array(n)
      let tot = 0
      for (let j = 0; j < n; j++) {
        if (cur.w[j] <= 0) continue
        w[j] = cur.w[j] * (m ? m[cls[j]] : prob(node, n, a, j))
        tot += w[j]
      }
      if (tot > 1e-9) cur = { kind: 'post', w, board: cur.board }
      else emptied.push(i)
    }
    if (it.row) rowOf(cur, it.row.label, it.kind === 'ask' ? it.q.street : it.street, i)
  }
  return { before, last: cur, phantom, emptied, rows }
}

/** The believed range as a ClassView (what a painting in end-of-hand feedback starts from). */
export function beliefView(h: WalkHand, b: Belief): ClassView {
  if (b.kind === 'pre') return preClassView(b.w, availability(heroCardsOf(h)))
  return classView(h, b.board, b.w)
}

/** Share of two ranges in common: Σ min(a ÷ Σa, b ÷ Σb) over hands (1 = the same range). */
export function overlap(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const sa = sum(a)
  const sb = sum(b)
  if (sa <= 0 || sb <= 0) return 0
  let s = 0
  for (let j = 0; j < a.length; j++) s += Math.min(a[j] / sa, b[j] / sb)
  return s
}

export interface DecisionChain {
  /** Item index of the decision. */
  index: number
  street: 'flop' | 'turn' | 'river'
  /** Their range: yours against the true one at this decision. */
  range: { believed: number; truth: number; overlap: number; believedTypes: Record<HandType, number>; trueTypes: Record<HandType, number> }
  /**
   * Your equity (on the river, the share of their range that beats you): your estimate, the value
   * against the range as you have it, and the true value. given − believed is the part from the
   * estimate; believed − truth the part from the range.
   */
  equity: { kind: 'equity' | 'beats'; given: number | null; believed: number; truth: number }
  price: { given: number | null; truth: number } | null
  foldEq: { given: number | null; truth: number } | null
  action: { yours: string; best: string | null; evLoss: number | null }
}

/** One decision taken apart for the debrief: where your numbers came from and where they went. */
export function decisionChain(
  h: WalkHand,
  index: number,
  d: DecisionSpot,
  belief: Float64Array,
  sheet: readonly { q: Question; given: number | null }[],
  action: number,
  graded: PfGraded,
): DecisionChain {
  const find = (k: QKind) => sheet.find((x) => x.q.kind === k)
  const labels = d.st.node.actions.map((a) => actionLabel(a, d.st, h.hero))
  let equity: DecisionChain['equity']
  if (d.street === 'river') {
    const share = (w: ArrayLike<number>) => {
      const r = beatsShare(h, d, w)
      return r.total > 0 ? (r.beats + r.ties / 2) / r.total : 0
    }
    equity = { kind: 'beats', given: find('beats')?.given ?? null, believed: share(belief), truth: share(d.vw) }
  } else equity = { kind: 'equity', given: find('equity')?.given ?? null, believed: equityAgainst(d.eqv, belief), truth: d.equity }
  const pq = find('price')
  const fq = find('foldEq')
  const best = graded.best ?? graded.mix.indexOf(Math.max(...graded.mix))
  return {
    index,
    street: d.street,
    range: {
      believed: sum(belief),
      truth: sum(d.vw),
      overlap: overlap(belief, d.vw),
      believedTypes: typeTotals(h, d.st.board, belief),
      trueTypes: typeTotals(h, d.st.board, d.vw),
    },
    equity,
    price: d.need !== null ? { given: pq?.given ?? null, truth: d.need } : null,
    foldEq: fq ? { given: fq.given, truth: fq.q.answer } : null,
    action: { yours: labels[action], best: best >= 0 ? labels[best] : null, evLoss: graded.evLoss ?? null },
  }
}

/** One graded number of the hand, for the debrief verdict. */
export interface ChainStep {
  index: number
  street: WStreet
  kind: QKind
  given: number
  truth: number
  grade: EstGrade
}

/** EV lost at a decision that counts as a real cost in the verdict, bb. */
const COSTLY = 0.1

/**
 * One sentence for the debrief: the earliest number that was off, and what the numbers show at the
 * decision after it (the equity your picture of their range gave against the true one, and the EV
 * your action gave up). It states what the numbers show and does not claim causes they do not.
 */
export function debriefVerdict(steps: readonly ChainStep[], chains: readonly DecisionChain[]): string {
  const first = [...steps].sort((a, b) => a.index - b.index).find((s) => s.grade === 'off')
  const costly = chains.filter((c) => (c.action.evLoss ?? 0) >= COSTLY).sort((a, b) => b.action.evLoss! - a.action.evLoss!)[0]
  if (!first) {
    if (costly)
      return `None of your numbers was off by more than twice its tolerance; your costliest decision was on the ${costly.street}: ${costly.action.yours.toLowerCase()} instead of ${costly.action.best?.toLowerCase()} (${bbText(costly.action.evLoss!, 2)}).`
    return `None of your numbers was off by more than twice its tolerance, and no decision gave up ${bbText(COSTLY, 2)} or more.`
  }
  const where = first.kind === 'pfShare' || first.kind === 'pfEquity' || first.kind === 'beats' ? '' : first.street === 'preflop' ? ' preflop' : ` on the ${first.street}`
  const head = `The first number that was off was ${KIND_NOUN[first.kind]}${where} (you said ${pct(first.given)}, the true value was ${pct(first.truth)})`
  const next = chains.find((c) => c.index > first.index)
  if (!next) return `${head}. It came after your last decision, so no decision this hand was made with it.`
  const parts: string[] = []
  const e = next.equity
  const rangeGap = e.believed - e.truth
  if (Math.abs(rangeGap) >= 0.03)
    parts.push(
      e.kind === 'beats'
        ? `at your river decision, their range as you had it put ${pct(e.believed)} of their hands ahead of you, against ${pct(e.truth)} in truth`
        : `at your ${next.street} decision, their range as you had it gave you ${pct(e.believed)} equity, against ${pct(e.truth)} in truth`,
    )
  const loss = next.action.evLoss
  if (loss === null) parts.push(`you chose ${next.action.yours.toLowerCase()} there (no EVs on this flop to price it)`)
  else if (loss >= COSTLY) parts.push(`you chose ${next.action.yours.toLowerCase()} there, ${bbText(loss, 2)} worse than ${next.action.best?.toLowerCase()}`)
  else parts.push(`your action there (${next.action.yours.toLowerCase()}) gave up ${loss < 0.005 ? 'nothing' : `only ${bbText(loss, 2)}`}`)
  return `${head}. After it, ${parts.join('; ')}.`
}

// ---------- The action line ----------

/** Preflop actions up to step `upto` of the line, short: "UTG, HJ and CO fold", "BTN opens 2.5bb", "you call". */
export function preflopActs(h: WalkHand, p: PreflopInput, upto: number): string[] {
  const heroName = h.names[h.hero]
  const out: string[] = []
  let folds: string[] = []
  let raises = 0
  const flush = () => {
    if (folds.length) out.push(`${listText(folds)} fold${folds.length === 1 ? 's' : ''}`)
    folds = []
  }
  stepsOf(p.sol, p.line).forEach((s, i) => {
    if (i > upto) return
    const { node, action: a } = s
    const you = node.actor === heroName
    if (a.kind === 'fold' && !you) {
      folds.push(node.actor)
      return
    }
    flush()
    const to = a.toBb !== undefined ? `${Number(a.toBb.toFixed(2))}bb` : ''
    const nm = RAISE_NAMES[Math.min(raises, RAISE_NAMES.length - 1)]
    const [base, third3] =
      a.kind === 'raise'
        ? raises === 0
          ? [`open ${to}`, `opens ${to}`]
          : [`${nm} to ${to}`, `${nm}s to ${to}`]
        : a.kind === 'allin'
          ? ['go all-in', 'goes all-in']
          : a.kind === 'call'
            ? node.toCallBb > 0
              ? ['call', 'calls']
              : ['check', 'checks']
            : ['fold', 'folds']
    out.push(you ? `you ${base}` : `${node.actor} ${third3}`)
    if (a.kind === 'raise' || a.kind === 'allin') raises++
  })
  flush()
  return out
}

/** The postflop line by street: "Flop K♠4♥2♦: BB checks, you bet 1.8bb (33%)". */
export function postflopSegs(h: WalkHand, st: PfState): { street: WStreet; cards: number[]; acts: string[] }[] {
  const segs: { street: WStreet; cards: number[]; acts: string[] }[] = [{ street: 'flop', cards: st.board.slice(0, 3), acts: [] }]
  for (const s of st.steps) {
    if (s.kind === 'card') segs.push({ street: segs.length === 1 ? 'turn' : 'river', cards: [s.card], acts: [] })
    else segs[segs.length - 1].acts.push(s.player === h.hero ? `you ${youDo(s.label)}` : `${h.names[s.player]} ${third(s.label)}`)
  }
  return segs
}
