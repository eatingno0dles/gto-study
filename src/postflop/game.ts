import { RANKS, cardStr, parseCard, rankOf, suitOf } from '../poker/cards'
import { HAND_CLASSES, classIndex, combosInClass } from '../poker/range'
import { CHIPS_PER_BB, handCards, handCount, type PfAction, type PfDecision, type PfFile, type PfNode, type RiverInfo } from './format'

// Walking a solved flop: the line of play, pot and stacks, each player's reach, and the
// strategy aggregated to the 13×13 grid.

export type Street = 'flop' | 'turn' | 'river'

export type PfStep =
  | { kind: 'action'; player: 0 | 1; action: PfAction; index: number; token: string; label: string }
  | { kind: 'card'; card: number; token: string }

export interface PfState {
  node: PfNode
  steps: PfStep[]
  board: number[]
  street: Street
  /** Pot at the start of the current street, chips. */
  pot: number
  /** Chips each player has put in on the current street. */
  invested: [number, number]
  /** Chips each player has left behind. */
  stacks: [number, number]
  /** Product of each player's own action probabilities along the line, per hand. */
  reach: [Float64Array, Float64Array]
  /** Set on the river: how the browser's river solve went (null when no solve was needed). */
  river?: RiverInfo | null
}

const bbStr = (chips: number) => `${Number((chips / CHIPS_PER_BB).toFixed(2))}bb`
export const fmtChips = bbStr

export function actionToken(a: PfAction): string {
  switch (a.kind) {
    case 'fold':
      return 'f'
    case 'check':
      return 'x'
    case 'call':
      return 'c'
    case 'bet':
      return `b${a.amount}`
    case 'raise':
      return `r${a.amount}`
    case 'allin':
      return `a${a.amount}`
  }
}

/** "Bet 1.8bb (33%)", "Raise to 6bb", "Call 1.8bb", "All-in 97.5bb". */
export function actionLabel(a: PfAction, st: Pick<PfState, 'pot' | 'invested'>, player: 0 | 1): string {
  const potNow = st.pot + st.invested[0] + st.invested[1]
  switch (a.kind) {
    case 'fold':
      return 'Fold'
    case 'check':
      return 'Check'
    case 'call':
      return `Call ${bbStr(st.invested[1 - player] - st.invested[player])}`
    case 'bet':
      return `Bet ${bbStr(a.amount)} (${Math.round((100 * (a.amount - st.invested[player])) / potNow)}%)`
    case 'raise':
      return `Raise to ${bbStr(a.amount)}`
    case 'allin':
      return `All-in ${bbStr(a.amount)}`
  }
}

/** Probability of action a with hand h, renormalised so a hand's row sums to exactly 1. */
export function prob(node: PfDecision, n: number, a: number, h: number): number {
  const k = node.actions.length
  let sum = 0
  for (let i = 0; i < k; i++) sum += node.strategy[i * n + h]
  return sum > 0 ? node.strategy[a * n + h] / sum : 0
}

export function initialState(f: PfFile): PfState {
  return {
    node: f.root,
    steps: [],
    board: [...f.flop],
    street: 'flop',
    pot: f.pot,
    invested: [0, 0],
    stacks: [f.stack, f.stack],
    reach: [new Float64Array(handCount(f, 0)).fill(1), new Float64Array(handCount(f, 1)).fill(1)],
  }
}

/** Applies one step: an action index at a decision, or a card at a turn deal. Returns null if not possible. */
export function advance(f: PfFile, st: PfState, choice: { action: number } | { card: number }): PfState | null {
  const node = st.node
  if (node.tag === 0 && 'action' in choice) {
    const a = node.actions[choice.action]
    if (!a) return null
    const p = node.player
    const n = handCount(f, p)
    const reach: [Float64Array, Float64Array] = [st.reach[0], st.reach[1]]
    const mine = new Float64Array(n)
    for (let h = 0; h < n; h++) mine[h] = st.reach[p][h] * prob(node, n, choice.action, h)
    reach[p] = mine
    const invested: [number, number] = [st.invested[0], st.invested[1]]
    const stacks: [number, number] = [st.stacks[0], st.stacks[1]]
    const before = invested[p]
    if (a.kind === 'call') invested[p] = invested[1 - p]
    else if (a.kind === 'bet' || a.kind === 'raise' || a.kind === 'allin') invested[p] = a.amount
    stacks[p] -= invested[p] - before
    const step: PfStep = {
      kind: 'action',
      player: p,
      action: a,
      index: choice.action,
      token: actionToken(a),
      label: actionLabel(a, st, p),
    }
    return { ...st, node: node.children[choice.action], steps: [...st.steps, step], invested, stacks, reach }
  }
  if (node.tag === 2 && 'card' in choice) {
    const solved = node.rivers?.get(choice.card)
    if (!solved || st.board.includes(choice.card)) return null
    return {
      ...st,
      node: solved.root,
      steps: [...st.steps, { kind: 'card', card: choice.card, token: cardStr(choice.card) }],
      board: [...st.board, choice.card],
      street: 'river',
      pot: st.pot + st.invested[0] + st.invested[1],
      invested: [0, 0],
      river: solved.info,
    }
  }
  if (node.tag === 1 && 'card' in choice) {
    const i = node.cards.indexOf(choice.card)
    if (i < 0) return null
    return {
      ...st,
      node: node.children[i],
      steps: [...st.steps, { kind: 'card', card: choice.card, token: cardStr(choice.card) }],
      board: [...st.board, choice.card],
      street: 'turn',
      pot: st.pot + st.invested[0] + st.invested[1],
      invested: [0, 0],
    }
  }
  return null
}

/** Follows a line written as tokens ("x-b18-c-Td"). Stops at the first token that does not apply. */
export function followLine(f: PfFile, tokens: readonly string[]): PfState {
  let st = initialState(f)
  for (const t of tokens) {
    let next: PfState | null = null
    if (st.node.tag === 0) {
      const i = st.node.actions.findIndex((a) => actionToken(a) === t)
      if (i >= 0) next = advance(f, st, { action: i })
    } else if (st.node.tag === 1 || st.node.tag === 2) {
      try {
        next = advance(f, st, { card: parseCard(t) })
      } catch {
        next = null
      }
    }
    if (!next) break
    st = next
  }
  return st
}

export const lineTokens = (st: PfState) => st.steps.map((s) => s.token)

// ---------- Hands and the grid ----------

export function classOf(c1: number, c2: number): number {
  const r1 = rankOf(c1)
  const r2 = rankOf(c2)
  const kind = r1 === r2 ? 'pair' : suitOf(c1) === suitOf(c2) ? 'suited' : 'offsuit'
  return classIndex(Math.max(r1, r2), Math.min(r1, r2), kind)
}

export const COMBOS = HAND_CLASSES.map((h) => combosInClass(h.kind))

export interface GridView {
  /** 169 rows of action frequencies over the hands of each class in range. */
  strategy: number[][]
  /** 169 values: share of each class's combos in the actor's range here (0 to 1). */
  reach: number[]
  /** Share of the whole range taking each action. */
  totals: number[]
  /** Weighted combos in the actor's range here. */
  combos: number
}

/**
 * The actor's strategy at a decision, aggregated to hand classes and weighted by the range:
 * preflop class weight × the actor's own action probabilities so far. Hands that use a board
 * card are left out.
 */
export function gridView(f: PfFile, st: PfState, weights: readonly number[]): GridView | null {
  const node = st.node
  if (node.tag !== 0) return null
  const p = node.player
  const n = handCount(f, p)
  const k = node.actions.length
  const board = new Set(st.board)
  const tot = new Float64Array(169)
  const mix = Array.from({ length: 169 }, () => new Float64Array(k))
  const totals = new Float64Array(k)
  let combos = 0
  for (let h = 0; h < n; h++) {
    const [c1, c2] = handCards(f, p, h)
    if (board.has(c1) || board.has(c2)) continue
    const cls = classOf(c1, c2)
    const w = weights[cls] * st.reach[p][h]
    if (w <= 0) continue
    tot[cls] += w
    combos += w
    for (let a = 0; a < k; a++) {
      const x = w * prob(node, n, a, h)
      mix[cls][a] += x
      totals[a] += x
    }
  }
  return {
    strategy: mix.map((row, c) => Array.from(row, (x) => (tot[c] > 0 ? x / tot[c] : 0))),
    reach: Array.from(tot, (t, c) => Math.min(1, t / COMBOS[c])),
    totals: Array.from(totals, (t) => (combos > 0 ? t / combos : 0)),
    combos,
  }
}

export interface ComboDetail {
  cards: [number, number]
  blocked: boolean
  /** Weight in the range here (preflop weight × reach). */
  weight: number
  mix: number[]
  /** Nodes with EVs (river solves; flop and turn once the library's EVs are loaded): EV of each
   * action in chips (folding is 0). Equity is on river nodes only. */
  ev?: number[]
  equity?: number
}

/** Every combo of one hand class for the actor, with its weight and strategy. */
export function comboDetail(f: PfFile, st: PfState, weights: readonly number[], cls: number): ComboDetail[] {
  const node = st.node
  if (node.tag !== 0) return []
  const p = node.player
  const n = handCount(f, p)
  const board = new Set(st.board)
  const out: ComboDetail[] = []
  for (let h = 0; h < n; h++) {
    const cards = handCards(f, p, h)
    if (classOf(cards[0], cards[1]) !== cls) continue
    const blocked = board.has(cards[0]) || board.has(cards[1])
    out.push({
      // Higher card first for display.
      cards: cards[0] > cards[1] ? cards : [cards[1], cards[0]],
      blocked,
      weight: blocked ? 0 : weights[cls] * st.reach[p][h],
      mix: node.actions.map((_, a) => (blocked ? 0 : prob(node, n, a, h))),
      ev: node.actionEv && !blocked ? node.actions.map((_, a) => node.actionEv![a * n + h]) : undefined,
      equity: node.equity && !blocked ? node.equity[h] : undefined,
    })
  }
  return out
}

/**
 * Each hand class's EV for the actor at this decision, in chips: every combo's EV under its own
 * strategy (the action EVs weighted by how often it takes each action), averaged over the class
 * by range weight. NaN for classes out of range or without EVs; null when the node has none.
 */
export function classEv(f: PfFile, st: PfState, weights: readonly number[]): number[] | null {
  const node = st.node
  if (node.tag !== 0 || !node.actionEv) return null
  const p = node.player
  const n = handCount(f, p)
  const k = node.actions.length
  const board = new Set(st.board)
  const sum = new Float64Array(169)
  const tot = new Float64Array(169)
  for (let h = 0; h < n; h++) {
    const [c1, c2] = handCards(f, p, h)
    if (board.has(c1) || board.has(c2)) continue
    const cls = classOf(c1, c2)
    const w = weights[cls] * st.reach[p][h]
    if (w <= 0) continue
    let ev = 0
    let ok = true
    for (let a = 0; a < k; a++) {
      const x = prob(node, n, a, h)
      if (x <= 0) continue
      const v = node.actionEv[a * n + h]
      if (Number.isNaN(v)) ok = false
      else ev += x * v
    }
    if (!ok) continue
    sum[cls] += w * ev
    tot[cls] += w
  }
  return Array.from(sum, (s, c) => (tot[c] > 0 ? s / tot[c] : NaN))
}

// ---------- Colours and order ----------

/** Check and call green, bets and raises red getting darker with size, fold blue, all-in darkest. */
export function pfColours(actions: readonly PfAction[]): string[] {
  const sizes = [...new Set(actions.filter((a) => a.kind === 'bet' || a.kind === 'raise').map((a) => a.amount))].sort(
    (x, y) => x - y,
  )
  return actions.map((a) => {
    if (a.kind === 'fold') return 'var(--act-fold)'
    if (a.kind === 'check' || a.kind === 'call') return 'var(--act-call)'
    if (a.kind === 'allin') return 'var(--act-allin)'
    const i = sizes.indexOf(a.amount)
    const t = sizes.length > 1 ? i / (sizes.length - 1) : 0
    return `color-mix(in srgb, var(--act-raise) ${Math.round(100 - t * 35)}%, #5a0f12)`
  })
}

/** Draw order inside a cell: all-in, then bets and raises from largest to smallest, check or call, fold. */
export function pfOrder(actions: readonly PfAction[]): number[] {
  const rank = (a: PfAction) =>
    a.kind === 'allin' ? 0 : a.kind === 'bet' || a.kind === 'raise' ? 1 + 1 / (1 + a.amount) : a.kind === 'fold' ? 4 : 3
  return actions.map((_, i) => i).sort((x, y) => rank(actions[x]) - rank(actions[y]))
}

// ---------- Flop names ----------

const DISPLAY_SUITS = 'shd'

/**
 * The name of a flop's suit-isomorphism class, matching engine/postflop/flops.py: the smallest
 * relabelling over all suit permutations, sorted by rank (high first) then suit, with suits then
 * renamed s, h, d in order of first appearance.
 */
export function flopClassName(cards: readonly number[]): string {
  const perms: number[][] = []
  const permute = (rest: number[], acc: number[]) => {
    if (!rest.length) perms.push(acc)
    rest.forEach((x, i) => permute([...rest.slice(0, i), ...rest.slice(i + 1)], [...acc, x]))
  }
  permute([0, 1, 2, 3], [])
  let best: [number, number][] | null = null
  for (const perm of perms) {
    const rel = cards
      .map((c) => [rankOf(c), perm[suitOf(c)]] as [number, number])
      .sort((x, y) => y[0] - x[0] || x[1] - y[1])
    if (!best || less(rel, best)) best = rel
  }
  const names = new Map<number, string>()
  return best!
    .map(([r, s]) => {
      if (!names.has(s)) names.set(s, DISPLAY_SUITS[names.size])
      return RANKS[r] + names.get(s)
    })
    .join('')
}

function less(a: [number, number][], b: [number, number][]): boolean {
  for (let i = 0; i < a.length; i++) {
    // Python compares (rank, suit) tuples; ranks are sorted descending, so compare rank first.
    if (a[i][0] !== b[i][0]) return a[i][0] < b[i][0]
    if (a[i][1] !== b[i][1]) return a[i][1] < b[i][1]
  }
  return false
}

/** One player's range at this point, aggregated to hand classes (share of each class's combos). */
export function playerRange(
  f: PfFile,
  st: PfState,
  weights: readonly number[],
  p: 0 | 1,
): { reach: number[]; combos: number } {
  const n = handCount(f, p)
  const board = new Set(st.board)
  const tot = new Float64Array(169)
  let combos = 0
  for (let h = 0; h < n; h++) {
    const [c1, c2] = handCards(f, p, h)
    if (board.has(c1) || board.has(c2)) continue
    const cls = classOf(c1, c2)
    const w = weights[cls] * st.reach[p][h]
    if (w <= 0) continue
    tot[cls] += w
    combos += w
  }
  return { reach: Array.from(tot, (t, c) => Math.min(1, t / COMBOS[c])), combos }
}

/** Each player's actions on the current street so far, in order. */
export function streetActions(st: PfState): Extract<PfStep, { kind: 'action' }>[] {
  let start = 0
  st.steps.forEach((s, i) => {
    if (s.kind === 'card') start = i + 1
  })
  return st.steps.slice(start).filter((s): s is Extract<PfStep, { kind: 'action' }> => s.kind === 'action')
}
