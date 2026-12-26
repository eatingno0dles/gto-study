import { RANK_NAMES, RANK_PLURALS, rankOf, remainingDeck, suitOf, type Card, type Rng } from '../poker/cards'
import { categoryOf, describeHand, evaluate } from '../poker/evaluator'
import { CHIPS_PER_BB, handCards, handCount, type PfDecision, type PfFile, type PfNode, type RiverInfo } from './format'
import { advance, classOf, followLine, initialState, prob, type PfState } from './game'
import { enterRiver } from './river'
import { handType, type HandType } from './summary'
import type { Grade } from '../preflop/trainer'

// The postflop trainer: deal both players a hand from their ranges, play the hand out with the
// solved strategies, and stop at one of hero's decisions on the chosen street.

export type TrainStreet = 'flop' | 'turn'

export interface PfQuestion {
  spot: string
  /** Solved flop name, the library file key. */
  flop: string
  /** Tokens from the flop root to hero's decision. */
  line: string[]
  hero: 0 | 1
  /** Hand index in each player's hand list (OOP, IP). */
  hands: [number, number]
  review?: boolean
}

/** Picks an index with probability proportional to its weight. */
export function weightedIndex(weights: ArrayLike<number>, rng: Rng): number {
  let total = 0
  for (let i = 0; i < weights.length; i++) total += weights[i]
  if (total <= 0) return -1
  let x = rng() * total
  for (let i = 0; i < weights.length; i++) {
    x -= weights[i]
    if (x < 0 && weights[i] > 0) return i
  }
  for (let i = weights.length - 1; i >= 0; i--) if (weights[i] > 0) return i
  return -1
}

/** Each hand's preflop weight (how often the player arrives at the flop with it). */
export function handWeights(f: PfFile, p: 0 | 1, classWeights: readonly number[], dead: readonly Card[] = []): Float64Array {
  const n = handCount(f, p)
  const out = new Float64Array(n)
  for (let h = 0; h < n; h++) {
    const [a, b] = handCards(f, p, h)
    if (dead.includes(a) || dead.includes(b)) continue
    out[h] = classWeights[classOf(a, b)]
  }
  return out
}

/**
 * Plays one hand from the flop. Both hands are dealt from the preflop ranges, every action is
 * drawn from the solved strategy for that exact hand, and turn cards avoid both hands. Each of
 * hero's decisions on the chosen street can become the question; returns null when the hand
 * ends before one does (or every one was skipped as automatic).
 */
export function playToDecision(
  f: PfFile,
  weights: [readonly number[], readonly number[]],
  hero: 0 | 1,
  street: TrainStreet,
  rng: Rng,
  opts: { keepPure?: number; stopChance?: number } = {},
): { line: string[]; hands: [number, number]; st: PfState } | null {
  const keepPure = opts.keepPure ?? 1
  const stopChance = opts.stopChance ?? 0.6
  const h = weightedIndex(handWeights(f, hero, weights[hero]), rng)
  if (h < 0) return null
  const heroCards = handCards(f, hero, h)
  const v = weightedIndex(handWeights(f, (1 - hero) as 0 | 1, weights[1 - hero], heroCards), rng)
  if (v < 0) return null
  const hands: [number, number] = hero === 0 ? [h, v] : [v, h]
  const dead = [...heroCards, ...handCards(f, (1 - hero) as 0 | 1, v)]

  let st = initialState(f)
  let fallback: PfState | null = null
  for (let guard = 0; guard < 64; guard++) {
    const node = st.node
    if (node.tag === 3 || node.tag === 2) break
    if (node.tag === 1) {
      if (street === 'flop') break
      const cards = node.cards.filter((c) => !dead.includes(c))
      const next = advance(f, st, { card: cards[Math.floor(rng() * cards.length)] })
      if (!next) break
      st = next
      continue
    }
    const p = node.player
    const n = handCount(f, p)
    const mix = node.actions.map((_, a) => prob(node, n, a, hands[p]))
    if (p === hero && st.street === street) {
      const pure = Math.max(...mix) >= 0.97
      if (!pure || rng() < keepPure) {
        if (rng() < stopChance) return { line: lineOf(st), hands, st }
        fallback = st
      }
    }
    const a = weightedIndex(mix, rng)
    const next = a >= 0 ? advance(f, st, { action: a }) : null
    if (!next) break
    st = next
  }
  return fallback ? { line: lineOf(fallback), hands, st: fallback } : null
}

const lineOf = (st: PfState) => st.steps.map((s) => s.token)

/** The decision state a question points at, or null if the line no longer fits the file. */
export function questionState(f: PfFile, q: Pick<PfQuestion, 'line' | 'hero'>): (PfState & { node: PfDecision }) | null {
  const st = followLine(f, q.line)
  if (st.steps.length !== q.line.length || st.node.tag !== 0 || st.node.player !== q.hero) return null
  return st as PfState & { node: PfDecision }
}

// ---------- Grading ----------

export interface PfGraded {
  grade: Grade
  freq: number
  /** The chosen action is a bet or raise at a size the solution rarely uses, but it does bet or raise this hand. */
  sizeOnly: boolean
  mix: number[]
  /** 'ev' when the node has the solver's EV of every action for this hand, else 'frequency'. */
  basis: 'ev' | 'frequency'
  /** With EVs: each action's EV in bb (folding 0), the best one the solution uses, and what the chosen action gives up, in bb. */
  evs?: number[]
  best?: number
  evLoss?: number
}

const aggressive = (kind: string) => kind === 'bet' || kind === 'raise' || kind === 'allin'

/** Each action's EV for this hand in chips, or null when the node has none for it. */
export function handEvs(node: PfDecision, n: number, hand: number): number[] | null {
  const ev = node.actionEv
  if (!ev) return null
  const out = node.actions.map((_, a) => ev[a * n + hand])
  return out.every((x) => Number.isFinite(x)) ? out : null
}

/** EV-loss bands as a share of the pot at the decision (with a floor in bb), like the preflop trainer's EV_BANDS. */
export const PF_EV_BANDS = {
  /** Within this of the best, actions count as equally good. */
  same: { pot: 0, bb: 0.05 },
  best: { pot: 0.002, bb: 0.02 },
  correct: { pot: 0.015, bb: 0.05 },
  inaccuracy: { pot: 0.05, bb: 0.15 },
  mistake: { pot: 0.15, bb: 0.5 },
}
const band = (b: { pot: number; bb: number }, potBb: number) => Math.max(b.bb, b.pot * potBb)

/**
 * Grades a postflop action. When the node carries the solver's EV of every action for this hand
 * (the EV sidecar on flop and turn, river solves), the grade is set by the EV given up against the
 * best action the solution actually uses, in bands scaled to the pot `potChips` (as the preflop
 * trainer grades by EV lost): two actions worth the same are both fine, however rarely one is
 * mixed. Without EVs it falls back to how often the solution takes the action with this exact
 * hand: its most frequent action is best, 20% or more is correct, 3% or more an inaccuracy, less
 * is wrong; betting a hand the solution mostly bets, at another size, is an inaccuracy.
 */
export function gradePf(node: PfDecision, n: number, hand: number, action: number, potChips?: number): PfGraded {
  const mix = node.actions.map((_, a) => prob(node, n, a, hand))
  const freq = mix[action]
  const top = Math.max(...mix)
  const chips = handEvs(node, n, hand)
  if (chips) {
    const evs = chips.map((x) => x / CHIPS_PER_BB)
    const used = evs.map((_, i) => i).filter((i) => mix[i] > 0.001)
    const pool = used.length ? used : evs.map((_, i) => i)
    const best = pool.reduce((b, i) => (evs[i] > evs[b] ? i : b), pool[0])
    const evLoss = Math.max(0, evs[best] - evs[action])
    // Without a pot, bands in bb as preflop (a 4bb pot).
    const potBb = potChips !== undefined ? potChips / CHIPS_PER_BB : 4
    let grade: Grade
    if (freq >= top - 1e-6 || evLoss <= band(PF_EV_BANDS.best, potBb)) grade = 'best'
    else if (evLoss <= band(PF_EV_BANDS.correct, potBb)) grade = 'correct'
    else if (evLoss <= band(PF_EV_BANDS.inaccuracy, potBb)) grade = 'inaccuracy'
    else if (evLoss <= band(PF_EV_BANDS.mistake, potBb)) grade = 'mistake'
    else grade = 'blunder'
    return { grade, freq, sizeOnly: false, mix, basis: 'ev', evs, best, evLoss }
  }
  let grade: Grade
  if (freq >= top - 1e-6) grade = 'best'
  else if (freq >= 0.2) grade = 'correct'
  else if (freq >= 0.03) grade = 'inaccuracy'
  else grade = 'wrong'
  let sizeOnly = false
  if ((grade === 'wrong' || grade === 'inaccuracy') && aggressive(node.actions[action].kind)) {
    const agg = node.actions.reduce((s, a, i) => s + (aggressive(a.kind) ? mix[i] : 0), 0)
    if (agg >= 0.5) {
      grade = 'inaccuracy'
      sizeOnly = true
    }
  }
  return { grade, freq, sizeOnly, mix, basis: 'frequency' }
}

// ---------- Reading the hand ----------

function straightHigh(mask: number): number {
  for (let high = 12; high >= 4; high--) if (((mask >> (high - 4)) & 0x1f) === 0x1f) return high
  return (mask & 0x100f) === 0x100f ? 3 : -1
}

const rankMask = (cards: readonly Card[]) => cards.reduce((m, c) => m | (1 << rankOf(c)), 0)
const article = (word: string) => (/^[AE8]/i.test(word) ? 'an' : 'a')

export interface HandRead {
  /** "top pair, queen kicker" */
  made: string
  draws: string[]
  /** Made-hand category (0 high card … 8 straight flush), from the evaluator. */
  category: number
  score: number
}

/** Describes hero's hand on the board: what it has made relative to the board, and its draws. */
export function readHand(hole: readonly Card[], board: readonly Card[]): HandRead {
  const score = evaluate([...hole, ...board])
  const cat = categoryOf(score)
  const boardRanks = [...new Set(board.map(rankOf))].sort((a, b) => b - a)
  const [r1, r2] = hole.map(rankOf)
  const pocket = r1 === r2
  const boardHas = (r: number) => boardRanks.includes(r)
  const boardPaired = boardRanks.length < board.length

  const high = `${RANK_NAMES[Math.max(r1, r2)].toLowerCase()}-high`
  // The pair hero makes with the board (or holds), ignoring any pair the board has by itself.
  const ownPair = (): string | null => {
    if (pocket) {
      const above = boardRanks.filter((r) => r > r1).length
      return above === 0
        ? `an overpair (${RANK_PLURALS[r1].toLowerCase()})`
        : `pocket ${RANK_PLURALS[r1].toLowerCase()} with ${above} board card${above > 1 ? 's' : ''} above`
    }
    const hits = [r1, r2].filter((r) => boardHas(r))
    if (!hits.length) return null
    const pr = Math.max(...hits)
    const kicker = pr === r1 ? r2 : r1
    const pos = boardRanks.indexOf(pr)
    const which = pos === 0 ? 'top pair' : pos === boardRanks.length - 1 ? 'bottom pair' : pos === 1 ? 'second pair' : 'third pair'
    return `${which} (${RANK_PLURALS[pr].toLowerCase()}) with ${article(RANK_NAMES[kicker])} ${RANK_NAMES[kicker].toLowerCase()} kicker`
  }
  const boardTrips = boardRanks.length === 1 || board.some((c) => board.filter((d) => rankOf(d) === rankOf(c)).length >= 3)

  let made: string
  if (cat === 0) made = `no pair, ${high}`
  else if (cat === 1) made = ownPair() ?? `no pair of your own (the board is paired), ${high}`
  else if (cat === 2) {
    if (!boardPaired) made = pocket ? 'two pair' : 'two pair, using both your cards'
    else {
      const own = ownPair()
      made = own ? `${own} (the board is paired)` : `no pair of your own (two pair on the board), ${high}`
    }
  } else if (cat === 3) {
    if (boardTrips && !boardHas(r1) && !boardHas(r2)) made = `no pair of your own (trips on the board), ${high}`
    else made = pocket && boardHas(r1) ? `a set of ${RANK_PLURALS[r1].toLowerCase()}` : 'trips'
  } else made = describeHand(score).toLowerCase().replace(/^(straight|flush|full house|four)/, (m) => `${article(m)} ${m}`)
  made = made.replace(/^a four/, 'four')

  const draws: string[] = []
  if (board.length < 5) {
    if (cat < 5) {
      for (let s = 0; s < 4; s++) {
        const mine = hole.filter((c) => suitOf(c) === s)
        const onBoard = board.filter((c) => suitOf(c) === s)
        if (!mine.length) continue
        if (mine.length + onBoard.length === 4) {
          const taken = new Set([...mine, ...onBoard].map(rankOf))
          let top = 12
          while (taken.has(top) && !mine.some((c) => rankOf(c) === top)) top--
          const nut = mine.some((c) => rankOf(c) === top)
          draws.push(nut ? 'the nut flush draw' : 'a flush draw')
        } else if (board.length === 3 && mine.length + onBoard.length === 3) draws.push('a backdoor flush draw')
      }
    }
    if (cat < 4) {
      const all = rankMask([...hole, ...board])
      const bm = rankMask(board)
      let outs = 0
      for (let r = 0; r < 13; r++) {
        if (all & (1 << r)) continue
        if (straightHigh(all | (1 << r)) >= 0 && straightHigh(bm | (1 << r)) < 0) outs++
      }
      if (outs >= 2) draws.push('an open-ended straight draw')
      else if (outs === 1) draws.push('a gutshot straight draw')
    }
  }
  return { made, draws, category: cat, score }
}

// ---------- Equity and range position ----------

export interface WeightedHand {
  cards: [number, number]
  weight: number
}

/** A player's hands at this point with their weights (preflop weight × own actions), minus dead cards. */
export function rangeHands(f: PfFile, st: PfState, p: 0 | 1, classWeights: readonly number[], dead: readonly Card[]): WeightedHand[] {
  const n = handCount(f, p)
  const block = new Set([...dead, ...st.board])
  const out: WeightedHand[] = []
  for (let h = 0; h < n; h++) {
    const cards = handCards(f, p, h)
    if (block.has(cards[0]) || block.has(cards[1])) continue
    const w = classWeights[classOf(cards[0], cards[1])] * st.reach[p][h]
    if (w > 1e-9) out.push({ cards, weight: w })
  }
  return out
}

/**
 * Hero's showdown equity against a weighted range if all remaining cards are dealt with no more
 * betting. Exact with one card to come; sampled on the flop.
 */
export function equityVs(hole: readonly Card[], range: readonly WeightedHand[], board: readonly Card[], rng: Rng, samples = 12000): number {
  if (!range.length) return 0
  const deadHero = new Set([...hole, ...board])
  const need = 5 - board.length
  // Always seven cards: two hole cards, the board, and the cards still to come.
  const h = [...hole, ...board, 0, 0].slice(0, 7)
  const v = [0, 0, ...board, 0, 0].slice(0, 7)
  const base = 2 + board.length
  let won = 0
  let total = 0
  if (need <= 1) {
    for (const r of range) {
      v[0] = r.cards[0]
      v[1] = r.cards[1]
      const deck = need ? remainingDeck([...deadHero, ...r.cards]) : [-1]
      let w = 0
      for (const c of deck) {
        if (need) h[base] = v[base] = c
        const a = evaluate(h)
        const b = evaluate(v)
        w += a > b ? 1 : a === b ? 0.5 : 0
      }
      won += (w / deck.length) * r.weight
      total += r.weight
    }
    return total ? won / total : 0
  }
  const cum = new Float64Array(range.length)
  let acc = 0
  range.forEach((r, i) => (cum[i] = acc += r.weight))
  const deck = remainingDeck([...deadHero])
  for (let s = 0; s < samples; s++) {
    const x = rng() * acc
    let lo = 0
    let hi = range.length - 1
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (cum[mid] > x) hi = mid
      else lo = mid + 1
    }
    const vc = range[lo].cards
    v[0] = vc[0]
    v[1] = vc[1]
    let c1: number
    let c2: number
    do c1 = deck[Math.floor(rng() * deck.length)]
    while (c1 === vc[0] || c1 === vc[1])
    do c2 = deck[Math.floor(rng() * deck.length)]
    while (c2 === vc[0] || c2 === vc[1] || c2 === c1)
    h[base] = v[base] = c1
    h[base + 1] = v[base + 1] = c2
    const a = evaluate(h)
    const b = evaluate(v)
    won += a > b ? 1 : a === b ? 0.5 : 0
    total++
  }
  return won / total
}

/** Share of a range (by weight) whose made hand right now beats hero's. */
export function shareStronger(score: number, range: readonly WeightedHand[], board: readonly Card[]): number {
  let better = 0
  let total = 0
  for (const r of range) {
    total += r.weight
    if (evaluate([...r.cards, ...board]) > score) better += r.weight
  }
  return total ? better / total : 0
}

// ---------- Why ----------

export interface PfExplanation {
  read: HandRead
  /** Showdown equity against the opponent's range here. */
  equity: number
  /** Equity a call needs from the price alone, when facing a bet. */
  need: number | null
  /** Share of hero's own range here with a better made hand right now. */
  stronger: number
  villainCombos: number
  points: string[]
}

const pctStr = (x: number) => `${Math.round(x * 100)}%`
const listText = (items: string[]) =>
  items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`

/** How the opponent answers one of hero's actions: shares of the hands they can hold. `raise` counts bets, raises and all-ins. */
export interface Reply {
  fold: number
  check: number
  call: number
  raise: number
}

/**
 * What the opponent does after each of hero's actions at this decision, from their solved strategy
 * over the hands they can hold (hero's cards and the board removed). Null for an action they do not
 * answer on this street: a fold, or a call or check that ends the street.
 */
export function repliesTo(f: PfFile, st: PfState & { node: PfDecision }, hands: readonly [number, number], weights: readonly [readonly number[], readonly number[]]): (Reply | null)[] {
  const hero = st.node.player
  const villain = (1 - hero) as 0 | 1
  const vn = handCount(f, villain)
  const dead = new Set<number>([...handCards(f, hero, hands[hero]), ...st.board])
  return st.node.actions.map((_, a) => {
    const reply = advance(f, st, { action: a })?.node
    if (!reply || reply.tag !== 0 || reply.player !== villain) return null
    const out: Reply = { fold: 0, check: 0, call: 0, raise: 0 }
    let tot = 0
    for (let j = 0; j < vn; j++) {
      const cards = handCards(f, villain, j)
      if (dead.has(cards[0]) || dead.has(cards[1])) continue
      const w = weights[villain][classOf(cards[0], cards[1])] * st.reach[villain][j]
      if (w <= 1e-9) continue
      tot += w
      reply.actions.forEach((b, k) => {
        out[b.kind === 'fold' || b.kind === 'check' || b.kind === 'call' ? b.kind : 'raise'] += w * prob(reply, vn, k, j)
      })
    }
    if (tot <= 0) return null
    return { fold: out.fold / tot, check: out.check / tot, call: out.call / tot, raise: out.raise / tot }
  })
}

/**
 * Plain-language reasons for a postflop decision: what the hand is, how it does against the
 * opponent's range, where it sits in hero's range, the price, and the usual role of the main action.
 */
export function explainPf(
  f: PfFile,
  st: PfState & { node: PfDecision },
  hands: [number, number],
  weights: [readonly number[], readonly number[]],
  names: [string, string],
  labels: string[],
  rangeTotals: number[],
  rng: Rng,
): PfExplanation {
  const hero = st.node.player
  const villain = (1 - hero) as 0 | 1
  const V = names[villain]
  const hole = handCards(f, hero, hands[hero])
  const read = readHand(hole, st.board)
  const theirs = rangeHands(f, st, villain, weights[villain], hole)
  const mine = rangeHands(f, st, hero, weights[hero], [])
  const equity = equityVs(hole, theirs, st.board, rng)
  const stronger = shareStronger(read.score, mine, st.board)
  const villainCombos = theirs.reduce((s, r) => s + r.weight, 0)
  const toCall = st.invested[villain] - st.invested[hero]
  const potNow = st.pot + st.invested[0] + st.invested[1]
  const need = toCall > 0 ? toCall / (potNow + toCall) : null
  const n = handCount(f, hero)
  const mix = st.node.actions.map((_, a) => prob(st.node, n, a, hands[hero]))
  const order = mix.map((_, i) => i).sort((a, b) => mix[b] - mix[a])
  const main = st.node.actions[order[0]]
  const mixText = (m: number[]) =>
    listText(
      m
        .map((x, i) => ({ x, i }))
        .filter((e) => e.x >= 0.01)
        .sort((a, b) => b.x - a.x)
        .map((e) => `${labels[e.i].toLowerCase()} ${pctStr(e.x)}`),
    )

  const points: string[] = []
  points.push(`You have ${read.made}${read.draws.length ? `, plus ${listText(read.draws)}` : ''}.`)
  points.push(
    `Against the ${Math.round(villainCombos)} combos ${V} can hold here, it has ${pctStr(equity)} equity if the hand is checked down from here.`,
  )
  if (need !== null) {
    const verdict =
      equity >= need + 0.05
        ? 'This hand has more than that.'
        : equity < need - 0.05
          ? 'This hand has less, so continuing has to come from draws, bluffs it can catch later, or a raise.'
          : 'This hand is close to that line.'
    points.push(`A call puts in ${fmtBb(toCall)} to win ${fmtBb(potNow)}, so it needs ${pctStr(need)} equity from the price alone. ${verdict}`)
  }
  points.push(
    stronger < 0.005
      ? 'Nothing in your own range here has a better made hand right now.'
      : `About ${pctStr(stronger)} of your own range here has a better made hand right now.`,
  )
  points.push(`With your whole range here the solution plays ${mixText(rangeTotals)}.`)

  const draws = read.draws.filter((d) => !d.includes('backdoor')).length > 0
  if (aggressive(main.kind)) {
    // Who folds and who continues against the main bet or raise, from their solved strategy.
    const reply = advance(f, st, { action: order[0] })?.node
    if (reply && reply.tag === 0 && reply.player === villain) {
      const vn = handCount(f, villain)
      const fi = reply.actions.findIndex((a) => a.kind === 'fold')
      const dead = new Set([...hole, ...st.board])
      const goOn: WeightedHand[] = []
      const folds: Record<HandType, number> = { strong: 0, top: 0, pair: 0, draw: 0, air: 0 }
      const conts: Record<HandType, number> = { strong: 0, top: 0, pair: 0, draw: 0, air: 0 }
      let tot = 0
      let fold = 0
      for (let j = 0; j < vn; j++) {
        const cards = handCards(f, villain, j)
        if (dead.has(cards[0]) || dead.has(cards[1])) continue
        const w = weights[villain][classOf(cards[0], cards[1])] * st.reach[villain][j]
        if (w <= 1e-9) continue
        const pf = fi >= 0 ? prob(reply, vn, fi, j) : 0
        const t = handType(cards, st.board)
        tot += w
        fold += w * pf
        folds[t] += w * pf
        conts[t] += w * (1 - pf)
        if (pf < 1) goOn.push({ cards, weight: w * (1 - pf) })
      }
      if (tot > 0) {
        const mostly = (by: Record<HandType, number>, sum: number) =>
          listText(
            (Object.keys(by) as HandType[])
              .filter((t) => by[t] / sum >= 0.15)
              .sort((a, b) => by[b] - by[a])
              .slice(0, 2)
              .map((t) => `${TYPE_SHORT[t]} (${pctStr(by[t] / sum)})`),
          )
        const eqCont = goOn.length ? equityVs(hole, goOn, st.board, rng) : 0
        const cont = 1 - fold / tot
        points.push(
          `If you ${labels[order[0]].toLowerCase()}, ${V} folds ${pctStr(fold / tot)} of the time${fold / tot >= 0.05 ? `, mostly ${mostly(folds, fold)}` : ''}, and continues ${pctStr(cont)}${cont >= 0.05 ? ` with mostly ${mostly(conts, tot - fold)}` : ''}.`,
        )
        if (cont >= 0.01)
          points.push(
            `Against the hands that continue you have ${pctStr(eqCont)} equity, against their whole range ${pctStr(equity)}${draws ? ' (your draws count in both)' : ''}.`,
          )
      }
    }
  } else if (main.kind === 'check') {
    if (equity >= 0.7) {
      // A strong hand that checks: how often their chips go in after a check, against after a bet.
      const replies = repliesTo(f, st, hands, weights)
      const evs = handEvs(st.node, n, hands[hero])
      const bets = st.node.actions.map((_, i) => i).filter((i) => aggressive(st.node.actions[i].kind) && replies[i])
      const bet = bets.length ? bets.reduce((b, i) => ((evs ? evs[i] > evs[b] : mix[i] > mix[b]) ? i : b), bets[0]) : -1
      const afterCheck = replies[order[0]]
      if (afterCheck && bet >= 0) {
        const cont = 1 - replies[bet]!.fold
        points.push(
          `If you check, ${V} bets ${pctStr(afterCheck.raise)} of the time; if you ${labels[bet].toLowerCase()}, ${V} continues ${pctStr(cont)}. ` +
            (afterCheck.raise > cont + 0.01
              ? `Their chips go in more often after a check, and checking strong hands keeps your checks from being only weak ones.`
              : `Checking strong hands some of the time keeps your checks from being only weak ones.`),
        )
      } else points.push(`Strong hands sometimes check too, which keeps your checks from being only weak hands and lets ${V} bet.`)
    }
    else if (equity >= 0.45)
      points.push(`Medium-strength hands often check: they win at showdown often enough, but a bet gets called mostly by better hands.`)
    else
      points.push(
        draws
          ? `Checking takes a free look at the next card with the draw and keeps the pot small while behind.`
          : `Weak hands that make poor bluffs check, hoping to see a free card or get to showdown cheaply.`,
      )
  } else if (main.kind === 'call') {
    points.push(
      need !== null && equity >= need
        ? `Calling is enough: the hand beats enough of ${V}'s betting range, and raising would mostly fold out worse hands.`
        : `The price alone is not quite enough, but the hand can improve or catch bluffs later, so the solution continues.`,
    )
  } else if (main.kind === 'fold') {
    points.push(`Too little equity for the price, and too little chance to win on later streets.`)
  }
  if (mix[order[1]] >= 0.2)
    points.push(
      `The solution mixes ${labels[order[0]].toLowerCase()} and ${labels[order[1]].toLowerCase()} with this hand. At equilibrium a mixed hand earns about the same either way, so both are fine.`,
    )
  return { read, equity, need, stronger, villainCombos, points }
}

const fmtBb = (chips: number) => `${Number((chips / CHIPS_PER_BB).toFixed(2))}bb`
const TYPE_SHORT: Record<HandType, string> = {
  strong: 'two pair or better',
  top: 'top pairs and overpairs',
  pair: 'weaker pairs',
  draw: 'draws',
  air: 'no pair',
}

// ---------- Full hands ----------

/** Solves the river after `card` from state `st` and returns the river subtree (or a terminal). */
export type RiverSolve = (st: PfState, card: number) => Promise<{ root: PfNode; info: RiverInfo | null }>

/** Picks the next turn or river card from the cards that can come. */
export type CardDeal = (choices: readonly number[]) => number

/**
 * Deals from a deck shuffled in advance: each card is the first of `order` that can come. The
 * cards are as random as drawing each one when it comes, but they are known ahead, so the app can
 * solve the river while the player is still thinking (see riversAhead).
 */
export function deckDeal(order: readonly number[]): CardDeal {
  return (choices) => order.find((c) => choices.includes(c)) ?? choices[0]
}

/** The cards not in either hand or on the flop, shuffled. */
export function shuffledDeck(f: PfFile, hands: [number, number], rng: Rng): number[] {
  const dead = new Set([...f.flop, ...handCards(f, 0, hands[0]), ...handCards(f, 1, hands[1])])
  const deck = remainingDeck([...dead])
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[deck[i], deck[j]] = [deck[j], deck[i]]
  }
  return deck
}

/** The turn cards (at a turn deal) or river cards (at a river deal) that can come in this hand. */
export function cardsThatCanCome(f: PfFile, st: PfState, hands: [number, number]): number[] {
  const dead = [...handCards(f, 0, hands[0]), ...handCards(f, 1, hands[1]), ...st.board]
  const all = st.node.tag === 1 ? st.node.cards : Array.from({ length: 52 }, (_, c) => c)
  return all.filter((c) => !dead.includes(c))
}

export interface RiverAhead {
  /** The state at the river deal. */
  st: PfState
  /** The river card `deal` will give. */
  card: number
  /** How likely the hand goes this way (hero's own strategy, with a floor, × the opponent's). */
  weight: number
}

/**
 * The rivers this hand can reach from `st` before hero has to act again on the river, most likely
 * first: every hero action (weighted by the solution's frequency for hero's hand, with a floor,
 * since the player may choose anything), the opponent's actions with its exact hand, and the cards
 * `deal` will give. Lines where nobody has chips left are skipped (nothing to solve).
 */
export function riversAhead(
  f: PfFile,
  st: PfState,
  hands: [number, number],
  hero: 0 | 1,
  deal: CardDeal,
  limit = 12,
): RiverAhead[] {
  const out: RiverAhead[] = []
  const walk = (s: PfState, weight: number, depth: number) => {
    const node = s.node
    if (node.tag === 3 || depth > 24 || weight < 1e-4) return
    if (node.tag === 2) {
      if (Math.min(s.stacks[0], s.stacks[1]) > 0) out.push({ st: s, card: deal(cardsThatCanCome(f, s, hands)), weight })
      return
    }
    if (node.tag === 1) {
      const next = advance(f, s, { card: deal(cardsThatCanCome(f, s, hands)) })
      if (next) walk(next, weight, depth + 1)
      return
    }
    const p = node.player
    const n = handCount(f, p)
    node.actions.forEach((_, a) => {
      const q = prob(node, n, a, hands[p])
      const w = p === hero ? 0.1 + q : q
      if (w <= 0) return
      const next = advance(f, s, { action: a })
      if (next) walk(next, weight * w, depth + 1)
    })
  }
  walk(st, 1, 0)
  return out.sort((a, b) => b.weight - a.weight).slice(0, limit)
}

/** Deals both players a hand from their preflop ranges. */
export function dealHands(f: PfFile, weights: [readonly number[], readonly number[]], hero: 0 | 1, rng: Rng): [number, number] | null {
  const h = weightedIndex(handWeights(f, hero, weights[hero]), rng)
  if (h < 0) return null
  const v = weightedIndex(handWeights(f, (1 - hero) as 0 | 1, weights[1 - hero], handCards(f, hero, h)), rng)
  if (v < 0) return null
  return hero === 0 ? [h, v] : [v, h]
}

/**
 * Plays on from `st` until it is hero's turn or the hand is over: the opponent acts with the solved
 * strategy for its exact hand, turn and river cards avoid both hands, and rivers are solved by `solve`.
 */
export async function playToHero(
  f: PfFile,
  st: PfState,
  hands: [number, number],
  hero: 0 | 1,
  rng: Rng,
  solve: RiverSolve,
  deal: CardDeal = (choices) => choices[Math.floor(rng() * choices.length)],
): Promise<PfState> {
  for (let guard = 0; guard < 64; guard++) {
    const node = st.node
    if (node.tag === 3) return st
    if (node.tag === 0) {
      if (node.player === hero) return st
      const n = handCount(f, node.player)
      const a = weightedIndex(
        node.actions.map((_, i) => prob(node, n, i, hands[node.player])),
        rng,
      )
      st = advance(f, st, { action: Math.max(0, a) })!
      continue
    }
    if (node.tag === 1) {
      st = advance(f, st, { card: deal(cardsThatCanCome(f, st, hands)) })!
      continue
    }
    // River deal: solved separately for this exact line.
    const card = deal(cardsThatCanCome(f, st, hands))
    const { root, info } = await solve(st, card)
    st = enterRiver(st, card, root, info)
  }
  throw new Error('The hand did not finish')
}

export interface HandOutcome {
  /** 'fold': someone folded; 'showdown': cards compared. */
  kind: 'fold' | 'showdown'
  /** Winner (0 OOP, 1 IP), or null for a split pot. */
  winner: 0 | 1 | null
  /** Final pot in chips. */
  pot: number
  /** Each player's hand description at showdown. */
  made?: [string, string]
}

/** "flush, ace-high", "two pair, kings and sevens", "pair of nines", "king-high". */
const showdownName = (score: number) => {
  const d = describeHand(score)
  return d[0].toLowerCase() + d.slice(1).replace(/\b(Ace|King|Queen|Jack|Ten|Nine|Eight|Seven|Six|Five|Four|Three|Two|Aces|Kings|Queens|Jacks|Tens|Nines|Eights|Sevens|Sixes|Fives|Fours|Threes|Twos|Deuces)\b/g, (w) => w.toLowerCase())
}

export function handOutcome(f: PfFile, st: PfState, hands: [number, number]): HandOutcome {
  const pot = st.pot + st.invested[0] + st.invested[1]
  const last = [...st.steps].reverse().find((s) => s.kind === 'action')
  if (last && last.kind === 'action' && last.action.kind === 'fold') return { kind: 'fold', winner: (1 - last.player) as 0 | 1, pot }
  const c0 = handCards(f, 0, hands[0])
  const c1 = handCards(f, 1, hands[1])
  // Run out any cards still to come (an all-in before the river is decided at showdown).
  const board = [...st.board]
  const a = evaluate([...c0, ...board])
  const b = evaluate([...c1, ...board])
  return {
    kind: 'showdown',
    winner: a > b ? 0 : b > a ? 1 : null,
    pot,
    made: [showdownName(a), showdownName(b)],
  }
}

// ---------- What a hand was worth ----------

export interface HandDecisionEv {
  /** The EV of the best action at this decision (bb), when the node has EVs. */
  bestEv?: number
  /** EV given up against the best action (bb), when the node has EVs. */
  evLoss?: number
  /** Chips hero had put in before this decision, preflop included (bb). */
  investedBefore: number
}

/**
 * What hero's play in one hand was worth on average, in bb, with the luck of the cards removed:
 * the solver's EV of hero's exact hand at the first decision (its best action), minus the EV given
 * up at each decision, minus what hero had already put in before that first decision (the library's
 * EVs count only chips from the decision on, so this makes it comparable with the actual result,
 * which counts the preflop chips). Decisions without EVs add no loss; null when the first decision
 * has no EVs (or there was none).
 */
export function evResult(decisions: readonly HandDecisionEv[]): number | null {
  const first = decisions[0]
  if (!first || first.bestEv === undefined) return null
  const lost = decisions.reduce((s, d) => s + (d.evLoss ?? 0), 0)
  return first.bestEv - lost - first.investedBefore
}

/**
 * How far hero's play in one hand fell short of perfect play, as two sums in bb. `max` is the
 * theoretical maximum: the EV of the best action at hero's first decision, i.e. what the exact hand
 * was worth from there with every decision played best (never below 0, since folding is worth 0).
 * `lost` is the EV given up over the hand's decisions. lost / max is the share of the possible EV
 * given up; over several hands, divide the sums. Null when the first decision has no EVs (or there
 * was none).
 */
export function evShortfall(decisions: readonly HandDecisionEv[]): { max: number; lost: number } | null {
  const first = decisions[0]
  if (!first || first.bestEv === undefined) return null
  return { max: Math.max(0, first.bestEv), lost: decisions.reduce((s, d) => s + (d.evLoss ?? 0), 0) }
}
