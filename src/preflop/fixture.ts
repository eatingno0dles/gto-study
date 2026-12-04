import { HAND_CLASSES } from '../poker/range'
import { COMBOS, childKey, type FlopLine, type PreflopAction, type PreflopNode, type PreflopSolution } from './data'

// A SYNTHETIC preflop tree in the real file format, for tests only. The strategies come
// from a crude hand ranking and fixed thresholds; they are not solver output and must
// never be shown to users as GTO.

const PLAYERS = ['UTG', 'HJ', 'CO', 'BTN', 'SB', 'BB']

/** Rough strength score; only the ordering matters. */
function score(i: number): number {
  const h = HAND_CLASSES[i]
  if (h.kind === 'pair') return 40 + h.hi * 4.2
  const gap = h.hi - h.lo
  return h.hi * 2.4 + h.lo * 1.3 + (h.kind === 'suited' ? 4 : 0) + (gap === 1 ? 2 : gap === 2 ? 1 : 0)
}

/** Percentile of each hand: share of combos that are stronger. */
const PERCENTILE: number[] = (() => {
  const order = HAND_CLASSES.map((h) => h.index).sort((a, b) => score(b) - score(a))
  const p = new Array(169).fill(0)
  let above = 0
  for (const i of order) {
    p[i] = (above + COMBOS[i] / 2) / 1326
    above += COMBOS[i]
  }
  return p
})()

/** 1 well inside the top `top`, 0 well outside, a linear mix across a narrow band. */
function within(i: number, top: number, band = 0.02): number {
  const x = (top - PERCENTILE[i]) / band + 0.5
  return Math.max(0, Math.min(1, x))
}

interface State {
  key: string
  contrib: number[]
  folded: boolean[]
  acted: boolean[]
  bet: number
  raises: number
  actor: number
}

const RFI = [0.15, 0.19, 0.27, 0.45, 0.4]

export function buildFixture(): PreflopSolution {
  const nodes: Record<string, PreflopNode> = {}
  const flops: FlopLine[] = []
  const reachOf = new Map<string, number[][]>() // key -> per-player weights

  const nextActor = (st: State, from: number): number => {
    for (let k = 1; k <= 6; k++) {
      const p = (from + k) % 6
      if (st.folded[p]) continue
      if (!st.acted[p] || st.contrib[p] < st.bet) return p
    }
    return -1
  }

  const visit = (st: State, reach: number[][]) => {
    const p = st.actor
    const toCall = st.bet - st.contrib[p]
    const actions: PreflopAction[] = [{ id: 'F', kind: 'fold' }]
    const facing = st.raises
    // Probabilities per hand for: fold, call, raise
    const rows: number[][] = []
    let raiseTo = 0
    if (facing === 0) {
      raiseTo = p === 4 ? 3 : 2.5
      actions.push({ id: `R${raiseTo}`, kind: 'raise', toBb: raiseTo })
      for (let i = 0; i < 169; i++) {
        const r = within(i, RFI[p] ?? 0)
        rows.push([1 - r, r])
      }
    } else if (facing === 1) {
      raiseTo = st.bet * (p === 4 || p === 5 ? 4 : 3)
      actions.push({ id: 'C', kind: 'call' }, { id: `R${raiseTo}`, kind: 'raise', toBb: raiseTo })
      const callTop = p === 5 ? 0.38 : p === 3 ? 0.12 : 0.06
      for (let i = 0; i < 169; i++) {
        const r = within(i, 0.06)
        const c = Math.max(0, within(i, callTop) - r)
        rows.push([1 - r - c, c, r])
      }
    } else if (facing === 2) {
      raiseTo = Math.round(st.bet * 2.3 * 2) / 2
      actions.push({ id: 'C', kind: 'call' }, { id: `R${raiseTo}`, kind: 'raise', toBb: raiseTo })
      for (let i = 0; i < 169; i++) {
        const r = within(i, 0.025)
        const c = Math.max(0, within(i, 0.1) - r)
        rows.push([1 - r - c, c, r])
      }
    } else if (facing === 3) {
      actions.push({ id: 'A', kind: 'allin', toBb: 100 })
      for (let i = 0; i < 169; i++) {
        const a = within(i, 0.015)
        rows.push([1 - a, a])
      }
    } else {
      actions.push({ id: 'C', kind: 'call' })
      for (let i = 0; i < 169; i++) {
        const c = within(i, 0.015)
        rows.push([1 - c, c])
      }
    }
    const pot = st.contrib.reduce((a, b) => a + b, 0)
    nodes[st.key] = { actor: PLAYERS[p], potBb: pot, toCallBb: toCall, actions, strategy: rows }
    reachOf.set(st.key, reach)

    actions.forEach((a, ai) => {
      const newReach = reach.map((r, pl) => (pl === p ? r.map((w, h) => w * rows[h][ai]) : r))
      if (newReach[p].every((w) => w <= 1e-9)) return
      const next: State = {
        key: childKey(st.key, a.id),
        contrib: st.contrib.slice(),
        folded: st.folded.slice(),
        acted: st.acted.slice(),
        bet: st.bet,
        raises: st.raises,
        actor: p,
      }
      next.acted[p] = true
      if (a.kind === 'fold') next.folded[p] = true
      else if (a.kind === 'call') next.contrib[p] = st.bet
      else {
        next.contrib[p] = a.toBb!
        next.bet = a.toBb!
        next.raises++
        next.acted = next.acted.map((v, i) => (i === p ? true : next.folded[i] ? v : false))
      }
      const live = next.folded.map((f, i) => (f ? -1 : i)).filter((i) => i >= 0)
      const n = nextActor(next, p)
      if (live.length === 1) return
      if (n === -1) {
        if (live.length === 2) {
          // Postflop order: SB first, then BB, then UTG..BTN.
          const post = (i: number) => (i + 2) % 6
          const [oop, ip] = live.sort((x, y) => post(x) - post(y))
          const potBb = next.contrib.reduce((s, c) => s + c, 0)
          const rangeOf = (i: number) => newReach[i].map((w) => Number(w.toFixed(4)))
          const share = (i: number) => newReach[i].reduce((s, w, h) => s + w * COMBOS[h], 0) / 1326
          flops.push({
            line: next.key,
            oop: PLAYERS[oop],
            ip: PLAYERS[ip],
            potBb,
            stackBb: 100 - next.bet,
            reach: share(oop) * share(ip),
            ranges: { [PLAYERS[oop]]: rangeOf(oop), [PLAYERS[ip]]: rangeOf(ip) },
          })
        }
        return
      }
      next.actor = n
      visit(next, newReach)
    })
  }

  const contrib = [0, 0, 0, 0, 0.5, 1]
  visit(
    { key: '', contrib, folded: new Array(6).fill(false), acted: new Array(6).fill(false), bet: 1, raises: 0, actor: 0 },
    PLAYERS.map(() => new Array(169).fill(1)),
  )

  return {
    version: 1,
    id: 'fixture',
    title: 'Synthetic test tree (not solver output)',
    players: PLAYERS,
    stackBb: 100,
    blindsBb: [0.5, 1],
    anteBb: 0,
    rake: { pct: 0, capBb: 0 },
    solver: { name: 'fixture' },
    notes: ['Synthetic data for tests.'],
    hands: HAND_CLASSES.map((h) => h.name),
    nodes,
    flops,
  }
}
