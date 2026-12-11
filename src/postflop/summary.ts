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
  /** OOP's first decision. */
  oop: NodeSummary
  /** IP after OOP checks. */
  ipVsCheck: NodeSummary
  /** OOP facing IP's smallest bet after checking. */
  oopVsBet: NodeSummary | null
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
  for (let h = 0; h < n; h++) {
    const cards = handCards(f, p, h)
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
    oop: summarise(f, root, weights[0]),
    ipVsCheck: summarise(f, afterCheck, weights[1]),
    oopVsBet: vsBet && vsBet.node.tag === 0 ? summarise(f, vsBet, weights[0]) : null,
  }
}
