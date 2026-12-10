import {
  actionTotals,
  rangeAt,
  spotKey,
  type PreflopAction,
  type PreflopSolution,
  type SpotType,
} from './data'

// A small extract of the solved preflop data, bundled with the study course so lessons and
// quiz questions can use real solver numbers without fetching the 4 MB solution file.
// Regenerate with `npm run preflop:summary` after the solution files change.

export interface SpotSummary {
  /** Line key in the full solution, for "open in solver" links. */
  key: string
  type: SpotType
  hero: string
  villain?: string
  actions: PreflopAction[]
  potBb: number
  toCallBb: number
  /** Percent of the hero's range at this node taking each action. */
  totals: number[]
  /** Combos in the hero's range at this node. */
  combos: number
  /** Per hand class (grid order), percent frequency of each action, rounded to whole numbers. */
  mix: number[][]
  /** Per hand class, percent of the hand still in the hero's range here (100 = all of it). */
  reach: number[]
}

export interface PotSummary {
  label: string
  key: string
  oop: string
  ip: string
  potBb: number
  stackBb: number
}

export interface PreflopSummary {
  solution: string
  accuracyBb: number | null
  rfi: SpotSummary[]
  vsOpen: SpotSummary[]
  vs3bet: SpotSummary[]
  vs4bet: SpotSummary[]
  /** When the button opens: how often each blind folds, and how often both do. */
  btnSteal: { sbFold: number; bbFold: number; bothFold: number }
  pots: PotSummary[]
  rake: {
    solution: string
    rfi: { hero: string; open: number }[]
    vsOpen: { hero: string; villain: string; totals: number[] }[]
    btnSteal: { sbFold: number; bbFold: number; bothFold: number }
  }
}

const r1 = (x: number) => Math.round(x * 10) / 10
const r3 = (x: number) => Math.round(x * 1000) / 1000

const OPENERS = ['UTG', 'HJ', 'CO', 'BTN', 'SB']
const VS_OPEN: [hero: string, villain: string][] = [
  ['BB', 'UTG'],
  ['BB', 'HJ'],
  ['BB', 'CO'],
  ['BB', 'BTN'],
  ['BB', 'SB'],
  ['SB', 'BTN'],
  ['BTN', 'CO'],
  ['BTN', 'UTG'],
  ['CO', 'HJ'],
]
const VS_3BET: [hero: string, villain: string][] = [
  ['BTN', 'BB'],
  ['BTN', 'SB'],
  ['CO', 'BTN'],
  ['UTG', 'BTN'],
  ['UTG', 'BB'],
]
const VS_4BET: [hero: string, villain: string][] = [['BB', 'BTN']]

function spot(s: PreflopSolution, type: SpotType, hero: string, villain?: string): SpotSummary {
  const key = spotKey(s, type, hero, villain)
  if (key === null || !s.nodes[key]) throw new Error(`No ${type} node for ${hero} vs ${villain ?? '-'}`)
  const node = s.nodes[key]
  if (node.actor !== hero) throw new Error(`${key}: expected ${hero} to act, found ${node.actor}`)
  const t = actionTotals(s, key)
  const reach = rangeAt(s, key, hero)
  return {
    key,
    type,
    hero,
    villain,
    actions: node.actions.map((a) => ({ ...a })),
    potBb: node.potBb,
    toCallBb: node.toCallBb,
    totals: t.freq.map((f) => r1(f * 100)),
    combos: r1(t.combos),
    mix: node.strategy.map((row) => row.map((f) => Math.round(f * 100))),
    reach: reach.map((w) => Math.round(w * 100)),
  }
}

function btnSteal(s: PreflopSolution) {
  const sb = spot(s, 'vsOpen', 'SB', 'BTN')
  // The big blind's node after the small blind folds.
  const bbKey = `${sb.key}/F`
  const bb = actionTotals(s, bbKey)
  const fi = s.nodes[bbKey].actions.findIndex((a) => a.id === 'F')
  const sbFold = sb.totals[sb.actions.findIndex((a) => a.id === 'F')] / 100
  const bbFold = bb.freq[fi]
  return { sbFold: r3(sbFold), bbFold: r3(bbFold), bothFold: r3(sbFold * bbFold) }
}

const POT_LINES: { label: string; type: SpotType; hero: string; villain: string; respond: string }[] = [
  { label: 'Single-raised pot: BTN opens, BB calls', type: 'vsOpen', hero: 'BB', villain: 'BTN', respond: 'C' },
  { label: 'Single-raised pot: SB opens, BB calls', type: 'vsOpen', hero: 'BB', villain: 'SB', respond: 'C' },
  { label: '3-bet pot: BTN opens, BB 3-bets, BTN calls', type: 'vs3bet', hero: 'BTN', villain: 'BB', respond: 'C' },
  { label: '3-bet pot: CO opens, BTN 3-bets, CO calls', type: 'vs3bet', hero: 'CO', villain: 'BTN', respond: 'C' },
  { label: '4-bet pot: CO opens, BTN 3-bets, CO 4-bets, BTN calls', type: 'vs4bet', hero: 'BTN', villain: 'CO', respond: 'C' },
]

function pots(s: PreflopSolution): PotSummary[] {
  return POT_LINES.map((p) => {
    const key = spotKey(s, p.type, p.hero, p.villain)
    const line = key === null ? null : `${key}/${p.respond}`
    const flop = s.flops?.find((f) => f.line === line)
    if (!flop) throw new Error(`No flop for ${p.label}`)
    return { label: p.label, key: flop.line, oop: flop.oop, ip: flop.ip, potBb: flop.potBb, stackBb: flop.stackBb }
  })
}

export function buildSummary(nl: PreflopSolution, rake: PreflopSolution): PreflopSummary {
  const rakeRfi = OPENERS.map((p) => spot(rake, 'open', p))
  return {
    solution: nl.id,
    accuracyBb: nl.solver.accuracy?.value ?? null,
    rfi: OPENERS.map((p) => spot(nl, 'open', p)),
    vsOpen: VS_OPEN.map(([h, v]) => spot(nl, 'vsOpen', h, v)),
    vs3bet: VS_3BET.map(([h, v]) => spot(nl, 'vs3bet', h, v)),
    vs4bet: VS_4BET.map(([h, v]) => spot(nl, 'vs4bet', h, v)),
    btnSteal: btnSteal(nl),
    pots: pots(nl),
    rake: {
      solution: rake.id,
      rfi: rakeRfi.map((x) => ({ hero: x.hero, open: r1(100 - x.totals[0]) })),
      vsOpen: VS_OPEN.filter(([h]) => h === 'BB').map(([h, v]) => ({
        hero: h,
        villain: v,
        totals: spot(rake, 'vsOpen', h, v).totals,
      })),
      btnSteal: btnSteal(rake),
    },
  }
}
