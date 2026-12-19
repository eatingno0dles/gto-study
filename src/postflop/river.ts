import {
  PF_KINDS,
  handCards,
  handCount,
  type PfAction,
  type PfDecision,
  type PfFile,
  type PfNode,
  type PfRiverDeal,
  type RiverInfo,
} from './format'
import { cardStr, parseCard } from '../poker/cards'
import { actionToken, classOf, type PfState } from './game'
import type { PfIndex } from './load'

// River re-solves: the library stores flop and turn only, so each river is solved in the browser
// (engine/river-wasm, run in a Web Worker) and grafted onto the stored tree.

export interface RiverSettings {
  /** Turn subgames only (a 4-card board): turn bet and raise sizes. */
  turnBet?: string
  turnRaise?: string
  bet: string
  raise: string
  addAllinThreshold: number
  forceAllinThreshold: number
  mergingThreshold: number
  targetPctPot: number
  maxIterations: number
}

export interface RiverInputs {
  oop: Float32Array
  ip: Float32Array
  board: Uint8Array
  /** Chips at the start of the river. */
  pot: number
  stack: number
}

/** postflop-solver's index of a two-card combo in a 1326-element range. */
export function comboIndex(c1: number, c2: number): number {
  const a = Math.min(c1, c2)
  const b = Math.max(c1, c2)
  return (a * (101 - a)) / 2 + b - 1
}

/**
 * Each player's range at the start of the river: preflop class weight × the player's own action
 * probabilities along the stored flop and turn line. Combos that use a board card are left out.
 */
export function riverInputs(f: PfFile, st: PfState, weights: readonly [readonly number[], readonly number[]], river: number): RiverInputs {
  return subgameInputs(f, st, weights, [...st.board, river])
}

/**
 * River inputs for a hand being played (the trainer): as riverInputs(), but both players' actual
 * hands stay in the solve even if their line was rare for their range. Prefetching and solving use
 * this same function, so a prefetched solve is found again.
 */
export function handRiverInputs(
  f: PfFile,
  st: PfState,
  weights: readonly [readonly number[], readonly number[]],
  river: number,
  hands: readonly [number, number],
): RiverInputs {
  const inp = riverInputs(f, st, weights, river)
  for (const p of [0, 1] as const) {
    const [a, b] = handCards(f, p, hands[p])
    const arr = p === 0 ? inp.oop : inp.ip
    const i = comboIndex(a, b)
    arr[i] = Math.max(arr[i], 0.001)
  }
  return inp
}

/** Both ranges at the current point, for a subgame on `board` (the current board, or it plus a river). */
export function subgameInputs(
  f: PfFile,
  st: PfState,
  weights: readonly [readonly number[], readonly number[]],
  board: number[] = st.board,
): RiverInputs {
  const dead = new Set(board)
  const ranges = ([0, 1] as const).map((p) => {
    const w = new Float32Array(1326)
    const n = handCount(f, p)
    for (let h = 0; h < n; h++) {
      const [c1, c2] = handCards(f, p, h)
      if (dead.has(c1) || dead.has(c2)) continue
      const x = weights[p][classOf(c1, c2)] * st.reach[p][h]
      if (x > 1e-6) w[comboIndex(c1, c2)] = Math.min(1, x)
    }
    return w
  })
  return {
    oop: ranges[0],
    ip: ranges[1],
    board: Uint8Array.from(board),
    pot: st.pot + st.invested[0] + st.invested[1],
    stack: Math.min(st.stacks[0], st.stacks[1]),
  }
}

/**
 * Decodes the river tree written by RiverSolver.tree() (layout in engine/river-wasm/src/lib.rs)
 * into the library's node shape, re-indexed to the file's hand lists so the rest of the browser
 * (grid, hand detail, reach) works unchanged. Strategies are stored as 1/255 steps like the library.
 */
export function decodeRiverTree(buf: Uint8Array, riverHands: readonly [Uint16Array, Uint16Array], f: PfFile): PfNode {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  let o = 0
  const need = (n: number) => {
    if (o + n > buf.length) throw new Error('The river tree ends early')
  }
  // For each player: river hand index → file hand index.
  const maps = ([0, 1] as const).map((p) => {
    const at = new Map<number, number>()
    for (let h = 0; h < handCount(f, p); h++) {
      const [a, b] = handCards(f, p, h)
      at.set(comboIndex(a, b), h)
    }
    return Array.from(riverHands[p], (packed) => {
      const i = at.get(comboIndex(packed & 0xff, packed >> 8))
      if (i === undefined) throw new Error('A river hand is not in the flop file')
      return i
    })
  })

  const readNode = (): { node: PfNode; pending: number } => {
    need(1)
    const tag = buf[o++]
    if (tag === 3) return { node: { tag: 3 }, pending: 0 }
    // Turn subgames stop at each river deal; rivers are solved one at a time later.
    if (tag === 2) return { node: { tag: 2 }, pending: 0 }
    if (tag !== 0) throw new Error(`Bad node tag ${tag}`)
    need(2)
    const player = buf[o++] as 0 | 1
    const k = buf[o++]
    const actions: PfAction[] = []
    for (let i = 0; i < k; i++) {
      need(5)
      const kind = buf[o++]
      if (kind > 5) throw new Error(`Bad action kind ${kind}`)
      actions.push({ kind: PF_KINDS[kind], amount: view.getUint32(o, true) })
      o += 4
    }
    const m = maps[player].length
    const n = handCount(f, player)
    need(4 * (2 * k * m + m))
    const f32 = (count: number) => {
      const out = new Float32Array(count)
      for (let i = 0; i < count; i++) out[i] = view.getFloat32(o + 4 * i, true)
      o += 4 * count
      return out
    }
    const strat = f32(k * m)
    const ev = f32(k * m)
    const eq = f32(m)
    const strategy = new Uint8Array(k * n)
    const actionEv = new Float32Array(k * n).fill(NaN)
    const equity = new Float32Array(n).fill(NaN)
    for (let r = 0; r < m; r++) {
      const h = maps[player][r]
      equity[h] = eq[r]
      for (let a = 0; a < k; a++) {
        strategy[a * n + h] = Math.round(Math.max(0, Math.min(1, strat[a * m + r])) * 255)
        actionEv[a * n + h] = ev[a * m + r]
      }
    }
    const node: PfDecision = { tag: 0, player, actions, strategy, actionEv, equity, children: [] }
    return { node, pending: k }
  }

  const first = readNode()
  const stack: { node: PfDecision; left: number }[] = []
  if (first.pending) stack.push({ node: first.node as PfDecision, left: first.pending })
  while (stack.length) {
    const top = stack[stack.length - 1]
    if (top.left === 0) {
      stack.pop()
      continue
    }
    top.left--
    const next = readNode()
    top.node.children.push(next.node)
    if (next.pending) stack.push({ node: next.node as PfDecision, left: next.pending })
  }
  if (o !== buf.length) throw new Error('Unexpected bytes after the river tree')
  return first.node
}

/**
 * Solved rivers are cached on the river deal node of the decoded (and itself cached) flop file,
 * so a river is solved once per page load however often the line is revisited.
 */
export const solvedRiver = (node: PfRiverDeal, card: number) => node.rivers?.get(card)

export function graftRiver(node: PfRiverDeal, card: number, root: PfNode, info: RiverInfo | null) {
  node.rivers ??= new Map()
  node.rivers.set(card, { root, info })
}

/**
 * A copy of the file whose tree has `root` in place of the node reached by `line` (a line ending
 * in a turn card). Only the nodes along the line are copied; everything else is shared, so the
 * cached library file is left untouched.
 */
export function graftSubgame(f: PfFile, line: readonly string[], root: PfNode): PfFile {
  const copy = (n: PfNode): PfNode => (n.tag === 0 || n.tag === 1 ? { ...n, children: [...n.children] } : n)
  const top = copy(f.root)
  let cur = top
  line.forEach((t, i) => {
    let at = -1
    if (cur.tag === 0) at = cur.actions.findIndex((a) => actionToken(a) === t)
    else if (cur.tag === 1) at = cur.cards.indexOf(parseCard(t))
    if (at < 0 || (cur.tag !== 0 && cur.tag !== 1)) throw new Error(`The line does not fit the tree at ${t}`)
    const next = i === line.length - 1 ? root : copy(cur.children[at])
    cur.children[at] = next
    cur = next
  })
  return { ...f, root: top }
}

/** postflop-solver size lists: "33%, 75%", "3x", "a" (all-in), "e" (geometric), up to three sizes. */
export function checkSizes(text: string, raise: boolean): string | null {
  const parts = text.split(',').map((x) => x.trim()).filter(Boolean)
  if (parts.length === 0) return null
  if (parts.length > 3) return 'Use at most three sizes, so the solve stays quick.'
  const ok = raise ? /^(\d+(\.\d+)?(%|x)|a)$/i : /^(\d+(\.\d+)?%|a|e)$/i
  const bad = parts.find((p) => !ok.test(p))
  return bad ? `"${bad}" is not a size. Use ${raise ? '"3x", "100%" or "a"' : '"50%", "a" (all-in) or "e" (geometric)'}.` : null
}

/** River solves use the library's own river sizes and thresholds, so they continue the stored tree. */
export function riverSettings(index: PfIndex): RiverSettings {
  const s = index.settings
  const [bet, raise] = s.sizes.river ?? ['75%', '3x']
  return {
    bet,
    raise,
    addAllinThreshold: s.addAllinThreshold ?? 1.5,
    forceAllinThreshold: s.forceAllinThreshold ?? 0.15,
    mergingThreshold: s.mergingThreshold ?? 0.1,
    targetPctPot: s.targetPctPot ?? 0.3,
    maxIterations: 600,
  }
}

/**
 * The state after a river card whose subtree was solved separately. Unlike advance(), nothing is
 * grafted onto the (cached, shared) library file. `root` may be a terminal when nobody can bet.
 */
export function enterRiver(st: PfState, card: number, root: PfNode, info: RiverInfo | null): PfState {
  return {
    ...st,
    node: root,
    steps: [...st.steps, { kind: 'card', card, token: cardStr(card) }],
    board: [...st.board, card],
    street: 'river',
    pot: st.pot + st.invested[0] + st.invested[1],
    invested: [0, 0],
    river: info,
  }
}
