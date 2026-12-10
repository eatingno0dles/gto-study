import { HAND_CLASSES, combosInClass } from '../poker/range'

// Solved preflop data, as produced by engine/preflop (see engine/preflop/FORMAT.md).

export type ActionKind = 'fold' | 'call' | 'raise' | 'allin'

export interface PreflopAction {
  id: string
  kind: ActionKind
  toBb?: number
}

export interface PreflopNode {
  actor: string
  potBb: number
  toCallBb: number
  actions: PreflopAction[]
  /** 169 rows, one frequency per action. */
  strategy: number[][]
  /** The actor's EV in bb per hand class at this node. */
  ev?: number[]
  /** The actor's EV in bb for each action, per hand class. */
  actionEv?: number[][]
}

export interface FlopLine {
  line: string
  oop: string
  ip: string
  potBb: number
  stackBb: number
  reach: number
  ranges: Record<string, number[]>
}

export interface PreflopSolution {
  version: 1
  id: string
  title: string
  players: string[]
  stackBb: number
  blindsBb: [number, number]
  anteBb: number
  rake: { pct: number; capBb: number; noFlopNoDrop?: boolean }
  solver: {
    name: string
    repo?: string
    commit?: string
    settings?: Record<string, unknown>
    accuracy?: { value: number; unit: string; note?: string }
    generatedAt?: string
  }
  notes?: string[]
  hands: string[]
  nodes: Record<string, PreflopNode>
  flops?: FlopLine[]
}

/** The solutions the site knows about. Files live in public/data/preflop/<id>.json. */
export const SOLUTIONS: { id: string; label: string }[] = [
  { id: '6max-100bb-nl', label: '6-max · 100bb · no rake' },
  { id: '6max-100bb-rake', label: '6-max · 100bb · 5% rake, 3bb cap' },
]

export const COMBOS = HAND_CLASSES.map((h) => combosInClass(h.kind))

export function validateSolution(s: PreflopSolution): string[] {
  const problems: string[] = []
  if (s.version !== 1) problems.push(`Unsupported version ${String(s.version)}`)
  if (s.hands?.length !== 169) problems.push('Expected 169 hand classes')
  else {
    const bad = s.hands.findIndex((h, i) => h !== HAND_CLASSES[i].name)
    if (bad >= 0) problems.push(`Hand order differs at position ${bad}: ${s.hands[bad]}`)
  }
  if (!s.nodes || !s.nodes['']) problems.push('Missing root node')
  return problems
}

const cache = new Map<string, Promise<PreflopSolution>>()

/** Fetches a solution file (cached). Rejects with a readable message when it is missing or malformed. */
export function loadSolution(id: string): Promise<PreflopSolution> {
  let p = cache.get(id)
  if (!p) {
    p = fetch(`data/preflop/${id}.json`)
      .then((r) => {
        // Some servers answer a missing file with the site's own HTML page instead of a 404.
        const isJson = (r.headers.get('content-type') ?? '').includes('json')
        if (r.status === 404 || (r.ok && !isJson)) throw new Error('not-generated')
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        return r.json() as Promise<PreflopSolution>
      })
      .then((s) => {
        const problems = validateSolution(s)
        if (problems.length) throw new Error(problems.join('; '))
        return s
      })
    p.catch(() => cache.delete(id))
    cache.set(id, p)
  }
  return p
}

// ---------- Tree helpers ----------

export const childKey = (key: string, actionId: string) => (key ? `${key}/${actionId}` : actionId)
export const lineSteps = (key: string) => (key ? key.split('/') : [])
export const parentKey = (key: string) => key.split('/').slice(0, -1).join('/')

export interface Step {
  /** Node at which the action was taken. */
  key: string
  node: PreflopNode
  action: PreflopAction
}

/** The decisions along a line, in order. */
export function stepsOf(s: PreflopSolution, key: string): Step[] {
  const out: Step[] = []
  let cur = ''
  for (const id of lineSteps(key)) {
    const node = s.nodes[cur]
    if (!node) break
    const action = node.actions.find((a) => a.id === id)
    if (!action) break
    out.push({ key: cur, node, action })
    cur = childKey(cur, id)
  }
  return out
}

/**
 * A player's range at a point in the hand: for each hand class, the probability they
 * hold it and arrived here, i.e. the product of their own action frequencies so far.
 */
export function rangeAt(s: PreflopSolution, key: string, player: string): number[] {
  const w = new Array(169).fill(1)
  for (const step of stepsOf(s, key)) {
    if (step.node.actor !== player) continue
    const ai = step.node.actions.findIndex((a) => a.id === step.action.id)
    for (let h = 0; h < 169; h++) w[h] *= step.node.strategy[h][ai]
  }
  return w
}

/** Combos in a weighted range. */
export const rangeCombos = (weights: readonly number[]) => weights.reduce((sum, w, h) => sum + w * COMBOS[h], 0)

/** How often the actor takes each action, over their whole range at this node. */
export function actionTotals(s: PreflopSolution, key: string): { combos: number; freq: number[] } {
  const node = s.nodes[key]
  const reach = rangeAt(s, key, node.actor)
  const totals = new Array(node.actions.length).fill(0)
  let combos = 0
  for (let h = 0; h < 169; h++) {
    const c = reach[h] * COMBOS[h]
    if (c <= 0) continue
    combos += c
    node.strategy[h].forEach((f, a) => (totals[a] += c * f))
  }
  return { combos, freq: totals.map((t) => (combos > 0 ? t / combos : 0)) }
}

export type Outcome =
  | { kind: 'node'; key: string }
  | { kind: 'flop'; key: string; flop: FlopLine }
  | { kind: 'end'; key: string; text: string }

/** What happens after taking an action at a node. */
export function outcomeOf(s: PreflopSolution, key: string, actionId: string): Outcome {
  const next = childKey(key, actionId)
  if (s.nodes[next]) return { kind: 'node', key: next }
  const flop = s.flops?.find((f) => f.line === next)
  if (flop) return { kind: 'flop', key: next, flop }
  const action = s.nodes[key]?.actions.find((a) => a.id === actionId)
  if (action?.kind === 'fold') return { kind: 'end', key: next, text: 'Everyone else has folded; the last player wins the pot.' }
  if (action?.kind === 'call' && s.nodes[key].toCallBb > 0)
    return { kind: 'end', key: next, text: 'The action closes and the hand goes to the flop.' }
  return { kind: 'end', key: next, text: 'The preflop action ends here.' }
}

/** Follows folds from `key` until `player` is to act. Returns null if that never happens. */
export function foldUntil(s: PreflopSolution, key: string, player: string): string | null {
  let cur = key
  for (let guard = 0; guard < 12; guard++) {
    const node = s.nodes[cur]
    if (!node) return null
    if (node.actor === player) return cur
    if (!node.actions.some((a) => a.id === 'F')) return null
    cur = childKey(cur, 'F')
  }
  return null
}

/** The first raise (not all-in) available at a node, used to pick "the" open or re-raise size. */
export function mainRaise(node: PreflopNode): PreflopAction | undefined {
  return node.actions.find((a) => a.kind === 'raise') ?? node.actions.find((a) => a.kind === 'allin')
}

export type SpotType = 'open' | 'vsOpen' | 'vs3bet' | 'vs4bet'

/**
 * Builds the line for a standard spot, folding every player not involved.
 * open:   hero raises first in.
 * vsOpen: villain opens, hero responds.
 * vs3bet: hero opens, villain 3-bets, hero responds.
 * vs4bet: villain opens, hero 3-bets, villain 4-bets, hero responds.
 */
export function spotKey(s: PreflopSolution, type: SpotType, hero: string, villain?: string): string | null {
  const step = (key: string | null, player: string): string | null => (key === null ? null : foldUntil(s, key, player))
  const raise = (key: string | null): string | null => {
    if (key === null) return null
    const r = mainRaise(s.nodes[key])
    return r ? childKey(key, r.id) : null
  }
  switch (type) {
    case 'open':
      return step('', hero)
    case 'vsOpen':
      return villain ? step(raise(step('', villain)), hero) : null
    case 'vs3bet':
      return villain ? step(raise(step(raise(step('', hero)), villain)), hero) : null
    case 'vs4bet':
      return villain ? step(raise(step(raise(step(raise(step('', villain)), hero)), villain)), hero) : null
  }
}

// ---------- Presentation ----------

export function actionLabel(a: PreflopAction, node: Pick<PreflopNode, 'toCallBb'>): string {
  switch (a.kind) {
    case 'fold':
      return 'Fold'
    case 'call':
      return node.toCallBb > 0 ? 'Call' : 'Check'
    case 'raise':
      return `Raise ${fmtBb(a.toBb ?? 0)}`
    case 'allin':
      return 'All-in'
  }
}

/** The action as part of a sentence: "folds", "calls", "raises to 2.5bb", "goes all-in". */
export function actionVerb(a: PreflopAction, node: Pick<PreflopNode, 'toCallBb'>): string {
  switch (a.kind) {
    case 'fold':
      return 'folds'
    case 'call':
      return node.toCallBb > 0 ? 'calls' : 'checks'
    case 'raise':
      return `raises to ${fmtBb(a.toBb ?? 0)}`
    case 'allin':
      return 'goes all-in'
  }
}

export const fmtBb = (x: number) => `${Number(x.toFixed(2))}bb`

/** Fold blue, call green, raises red getting darker with size, all-in the darkest. */
export function actionColours(node: Pick<PreflopNode, 'actions'>): string[] {
  const raises = node.actions.filter((a) => a.kind === 'raise').map((a) => a.toBb ?? 0)
  const sorted = [...new Set(raises)].sort((x, y) => x - y)
  return node.actions.map((a) => {
    if (a.kind === 'fold') return 'var(--act-fold)'
    if (a.kind === 'call') return 'var(--act-call)'
    if (a.kind === 'allin') return 'var(--act-allin)'
    const i = sorted.indexOf(a.toBb ?? 0)
    const t = sorted.length > 1 ? i / (sorted.length - 1) : 0
    return `color-mix(in srgb, var(--act-raise) ${Math.round(100 - t * 35)}%, #5a0f12)`
  })
}

/** Draw order inside a grid cell: all-in, then raises from largest to smallest, call, fold. */
export function drawOrder(node: Pick<PreflopNode, 'actions'>): number[] {
  const rank = (i: number) => {
    const a = node.actions[i]
    if (a.kind === 'allin') return 0
    if (a.kind === 'raise') return 1 + 1 / (1 + (a.toBb ?? 0))
    if (a.kind === 'call') return 3
    return 4
  }
  return node.actions.map((_, i) => i).sort((x, y) => rank(x) - rank(y))
}

// ---------- Table view ----------

export interface SeatState {
  player: string
  /** Chips put in the pot so far, including the blind. */
  investedBb: number
  stackBb: number
  folded: boolean
  /** The player's most recent action on this line, if any. */
  last?: { action: PreflopAction; node: PreflopNode }
}

/** Where every player stands at a node: chips in, stack left, folded or not, and their last action. */
export function tableState(s: PreflopSolution, key: string): { seats: SeatState[]; potBb: number } {
  const [sb, bb] = s.blindsBb
  const n = s.players.length
  // Bets are tracked apart from antes: a raise "to X" means X in front of the player, antes aside.
  const bet = s.players.map((_, i) => (i === n - 2 ? sb : i === n - 1 ? bb : 0))
  const seats: SeatState[] = s.players.map((p, i) => ({
    player: p,
    investedBb: s.anteBb + bet[i],
    stackBb: s.stackBb - s.anteBb - bet[i],
    folded: false,
  }))
  let toMatch = bb
  for (const step of stepsOf(s, key)) {
    const i = s.players.indexOf(step.node.actor)
    const st = seats[i]
    const a = step.action
    const maxBet = s.stackBb - s.anteBb
    if (a.kind === 'fold') st.folded = true
    else {
      bet[i] = Math.min(maxBet, a.kind === 'call' ? toMatch : a.kind === 'allin' ? maxBet : (a.toBb ?? toMatch))
      toMatch = Math.max(toMatch, bet[i])
      st.investedBb = s.anteBb + bet[i]
      st.stackBb = s.stackBb - st.investedBb
    }
    st.last = { action: a, node: step.node }
  }
  return { seats, potBb: seats.reduce((sum, x) => sum + x.investedBb, 0) }
}
