import { handCards, handCount, type PfAction, type PfDecision, type PfFile } from './format'
import { advance, classOf, gridView, initialState, prob, type PfState } from './game'
import { readHand } from './trainer'

// A compact summary of the solved flop library for the study course (module 8): per flop, how
// each player's range plays the first decisions, split by hand type, plus range and nut advantage.
// Built by summary.test.ts (UPDATE_PF_SUMMARY=1) into src/study/data/postflop-summary.json.

export type HandType = 'strong' | 'top' | 'pair' | 'draw' | 'air'
export const HAND_TYPES: HandType[] = ['strong', 'top', 'pair', 'draw', 'air']
export const HAND_TYPE_LABEL: Record<HandType, string> = {
  strong: 'Two pair or better',
  top: 'Overpair or top pair',
  pair: 'Weaker pairs',
  draw: 'Draws (flush or open-ended)',
  air: 'Nothing much',
}

export interface NodeSummary {
  /** "check", "bet 33", "raise 99" (bets as % of the pot, raises to % of the pot). */
  actions: string[]
  /** Share of the range taking each action. */
  freq: number[]
  /** Per hand type: share of the range in that type, and how that type plays. */
  byType: Record<HandType, { share: number; freq: number[] }>
}

export interface FlopSummary {
  flop: string
  stratum: string
  share: number
  /** Range-average equity at the flop, [OOP, IP]. */
  equity: [number, number]
  /** Share of each range with two pair or better on the flop (the "nuts" share), [OOP, IP]. */
  strong: [number, number]
  /** Share with top pair or better, [OOP, IP]. */
  topPlus: [number, number]
  /** OOP's first decision (hand types left out to keep the course bundle small). */
  oop: Pick<NodeSummary, 'actions' | 'freq'>
  /** IP after OOP checks. */
  ipVsCheck: NodeSummary
  /** OOP facing IP's smallest bet after checking (hand types left out). */
  oopVsBet: Pick<NodeSummary, 'actions' | 'freq'> | null
}

export interface SpotSummaryPf {
  id: string
  label: string
  oop: string
  ip: string
  potBb: number
  flops: FlopSummary[]
}

export interface PostflopSummary {
  generatedAt: string
  spots: SpotSummaryPf[]
}

export function handType(hole: readonly number[], board: readonly number[]): HandType {
  const r = readHand(hole, board)
  // Only hands hero makes with its own cards count; a pair or trips on the board alone does not.
  const ownOnly = r.made.startsWith('no pair') || r.made.includes('(the board is paired)')
  if (r.category >= 2 && !ownOnly) return 'strong'
  if (r.made.startsWith('top pair') || r.made.startsWith('an overpair')) return 'top'
  if (!r.made.startsWith('no pair')) return 'pair'
  if (r.draws.some((d) => (d.includes('flush draw') && !d.includes('backdoor')) || d.includes('open-ended'))) return 'draw'
  return 'air'
}

const r3 = (x: number) => Math.round(x * 1000) / 1000

function actionName(a: PfAction, st: PfState, p: 0 | 1): string {
  const potNow = st.pot + st.invested[0] + st.invested[1]
  if (a.kind === 'bet') return `bet ${Math.round((100 * (a.amount - st.invested[p])) / potNow)}`
  if (a.kind === 'raise') return `raise ${Math.round((100 * a.amount) / potNow)}`
  return a.kind
}

function summarise(f: PfFile, st: PfState & { node: PfDecision }, weights: readonly number[]): NodeSummary {
  const node = st.node
  const p = node.player
  const n = handCount(f, p)
  const k = node.actions.length
  const g = gridView(f, st, weights)!
  const byType = Object.fromEntries(HAND_TYPES.map((t) => [t, { w: 0, freq: new Float64Array(k) }])) as Record<
    HandType,
    { w: number; freq: Float64Array }
  >
  let total = 0
  const board = new Set(st.board)
  for (let h = 0; h < n; h++) {
    const cards = handCards(f, p, h)
    if (board.has(cards[0]) || board.has(cards[1])) continue
    const w = weights[classOf(cards[0], cards[1])] * st.reach[p][h]
    if (w <= 0) continue
    const t = byType[handType(cards, st.board)]
    t.w += w
    total += w
    for (let a = 0; a < k; a++) t.freq[a] += w * prob(node, n, a, h)
  }
  return {
    actions: node.actions.map((a) => actionName(a, st, p)),
    freq: g.totals.map(r3),
    byType: Object.fromEntries(
      HAND_TYPES.map((t) => [t, { share: r3(byType[t].w / total), freq: Array.from(byType[t].freq, (x) => r3(byType[t].w ? x / byType[t].w : 0)) }]),
    ) as NodeSummary['byType'],
  }
}

function shares(f: PfFile, weights: readonly [readonly number[], readonly number[]]): { strong: [number, number]; topPlus: [number, number] } {
  const out = { strong: [0, 0] as [number, number], topPlus: [0, 0] as [number, number] }
  for (const p of [0, 1] as const) {
    let total = 0
    let strong = 0
    let top = 0
    for (let h = 0; h < handCount(f, p); h++) {
      const cards = handCards(f, p, h)
      const w = weights[p][classOf(cards[0], cards[1])]
      if (w <= 0) continue
      const t = handType(cards, f.flop)
      total += w
      if (t === 'strong') strong += w
      if (t === 'strong' || t === 'top') top += w
    }
    out.strong[p] = r3(strong / total)
    out.topPlus[p] = r3(top / total)
  }
  return out
}

const actionsOnly = (n: NodeSummary) => ({ actions: n.actions, freq: n.freq })

export function summariseFlop(
  f: PfFile,
  weights: readonly [readonly number[], readonly number[]],
  meta: { flop: string; stratum: string; share: number; equity: [number, number] },
): FlopSummary {
  const root = initialState(f) as PfState & { node: PfDecision }
  if (root.node.tag !== 0) throw new Error('root is not a decision')
  const check = root.node.actions.findIndex((a) => a.kind === 'check')
  const afterCheck = advance(f, root, { action: check }) as PfState & { node: PfDecision }
  const bets = afterCheck.node.actions.map((a, i) => ({ a, i })).filter((x) => x.a.kind === 'bet')
  const small = bets.sort((x, y) => x.a.amount - y.a.amount)[0]
  const vsBet = small ? (advance(f, afterCheck, { action: small.i }) as PfState & { node: PfDecision }) : null
  return {
    flop: meta.flop,
    stratum: meta.stratum,
    share: meta.share,
    equity: [r3(meta.equity[0]), r3(meta.equity[1])],
    ...shares(f, weights),
    oop: actionsOnly(summarise(f, root, weights[0])),
    ipVsCheck: summarise(f, afterCheck, weights[1]),
    oopVsBet: vsBet && vsBet.node.tag === 0 ? actionsOnly(summarise(f, vsBet, weights[0])) : null,
  }
}

// ---------- Turns (module 10) ----------

export type TurnClass = 'pair' | 'flush' | 'straight' | 'over' | 'blank'
export const TURN_CLASSES: TurnClass[] = ['over', 'flush', 'straight', 'pair', 'blank']
export const TURN_CLASS_LABEL: Record<TurnClass, string> = {
  over: 'Overcard to the flop',
  flush: 'Third card of a suit (flush possible)',
  straight: 'Makes a straight possible',
  pair: 'Pairs the board',
  blank: 'Low card that changes little',
}

const straightPossible = (ranks: number[]) => {
  const set = new Set(ranks.flatMap((r) => (r === 12 ? [12, -1] : [r])))
  for (let lo = -1; lo <= 8; lo++) {
    let n = 0
    for (let r = lo; r < lo + 5; r++) if (set.has(r)) n++
    if (n >= 3) return true
  }
  return false
}

/** How a turn card changes a flop, in order of what matters most. */
export function turnClass(flop: readonly number[], turn: number): TurnClass {
  const rank = (c: number) => c >> 2
  const suit = (c: number) => c & 3
  const fr = flop.map(rank)
  if (fr.includes(rank(turn))) return 'pair'
  if (flop.filter((c) => suit(c) === suit(turn)).length === 2) return 'flush'
  if (!straightPossible(fr) && straightPossible([...fr, rank(turn)])) return 'straight'
  if (rank(turn) > Math.max(...fr)) return 'over'
  return 'blank'
}

export interface TurnClassSummary {
  /** Turn cards in this class. */
  n: number
  /** OOP bets first (a lead or probe). */
  lead: number
  /** IP bets when OOP checks. */
  bet: number
  /** Two pair or better, [OOP, IP], at the start of the turn. */
  strong: [number, number]
}

export interface TurnLineSummary {
  byClass: Partial<Record<TurnClass, TurnClassSummary>>
  /** IP's hands when checked to on the turn, averaged over turn cards: share of range and how often each bets. */
  ipByType: Record<HandType, { share: number; bet: number }>
}

export interface TurnFlopSummary {
  flop: string
  share: number
  /** OOP checks, IP bets the smallest size, OOP calls. */
  cbetCalled: TurnLineSummary
  /** OOP checks, IP checks. */
  checked: TurnLineSummary
}

export interface TurnSummary {
  generatedAt: string
  spot: string
  label: string
  oop: string
  ip: string
  flops: TurnFlopSummary[]
}

function turnLine(f: PfFile, st: PfState, weights: readonly [readonly number[], readonly number[]]): TurnLineSummary {
  if (st.node.tag !== 1) throw new Error('expected a turn deal')
  const acc: Partial<Record<TurnClass, { n: number; lead: number; bet: number; s0: number; s1: number }>> = {}
  const types = Object.fromEntries(HAND_TYPES.map((t) => [t, { share: 0, bet: 0, w: 0 }])) as Record<HandType, { share: number; bet: number; w: number }>
  let cards = 0
  for (const card of st.node.cards) {
    const t = advance(f, st, { card })
    if (!t || t.node.tag !== 0) continue
    const oop = summarise(f, t as PfState & { node: PfDecision }, weights[0])
    const ci = t.node.actions.findIndex((a) => a.kind === 'check')
    const after = advance(f, t, { action: ci })
    if (!after || after.node.tag !== 0) continue
    const ip = summarise(f, after as PfState & { node: PfDecision }, weights[1])
    const cls = turnClass(f.flop, card)
    const a = (acc[cls] ??= { n: 0, lead: 0, bet: 0, s0: 0, s1: 0 })
    a.n++
    a.lead += 1 - oop.freq[oop.actions.indexOf('check')]
    const ipCheck = ip.actions.indexOf('check')
    a.bet += 1 - ip.freq[ipCheck]
    a.s0 += oop.byType.strong.share
    a.s1 += ip.byType.strong.share
    cards++
    for (const ty of HAND_TYPES) {
      const x = ip.byType[ty]
      types[ty].share += x.share
      types[ty].bet += x.share * (1 - x.freq[ipCheck])
      types[ty].w += x.share
    }
  }
  return {
    byClass: Object.fromEntries(
      Object.entries(acc).map(([k, a]) => [k, { n: a.n, lead: r3(a.lead / a.n), bet: r3(a.bet / a.n), strong: [r3(a.s0 / a.n), r3(a.s1 / a.n)] }]),
    ),
    ipByType: Object.fromEntries(
      HAND_TYPES.map((ty) => [ty, { share: r3(types[ty].share / cards), bet: r3(types[ty].w ? types[ty].bet / types[ty].w : 0) }]),
    ) as TurnLineSummary['ipByType'],
  }
}

export function summariseTurns(f: PfFile, weights: readonly [readonly number[], readonly number[]], meta: { flop: string; share: number }): TurnFlopSummary {
  const root = initialState(f)
  if (root.node.tag !== 0) throw new Error('root is not a decision')
  const check = root.node.actions.findIndex((a) => a.kind === 'check')
  const afterCheck = advance(f, root, { action: check })!
  if (afterCheck.node.tag !== 0) throw new Error('expected IP decision')
  const ipCheck = afterCheck.node.actions.findIndex((a) => a.kind === 'check')
  const bets = afterCheck.node.actions.map((a, i) => ({ a, i })).filter((x) => x.a.kind === 'bet')
  const small = bets.sort((x, y) => x.a.amount - y.a.amount)[0]
  const facing = advance(f, afterCheck, { action: small.i })!
  if (facing.node.tag !== 0) throw new Error('expected OOP response')
  const call = facing.node.actions.findIndex((a) => a.kind === 'call')
  return {
    flop: meta.flop,
    share: meta.share,
    cbetCalled: turnLine(f, advance(f, facing, { action: call })!, weights),
    checked: turnLine(f, advance(f, afterCheck, { action: ipCheck })!, weights),
  }
}
