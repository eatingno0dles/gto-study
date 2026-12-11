// Decoder for the postflop library files (engine/postflop/FORMAT.md, version 1).
// The tree is indexed once; strategy tables are views into the decompressed buffer, never copies.

export type PfKind = 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'allin'
export const PF_KINDS: readonly PfKind[] = ['fold', 'check', 'call', 'bet', 'raise', 'allin']

export interface PfAction {
  kind: PfKind
  /** For bet, raise and all-in: the acting player's total on this street after the action, in chips. 0 otherwise. */
  amount: number
}

export interface PfDecision {
  tag: 0
  /** 0 = out of position, 1 = in position. */
  player: 0 | 1
  actions: PfAction[]
  /** Action-major, value / 255: probability of action a with hand h is strategy[a * n + h] / 255. */
  strategy: Uint8Array
  /** River nodes solved in the browser also carry, per hand of the actor: EV of each action in chips
   * (action-major like `strategy`; folding is 0) and equity. NaN for hands not in the river ranges. */
  actionEv?: Float32Array
  equity?: Float32Array
  children: PfNode[]
}
export interface PfTurnDeal {
  tag: 1
  cards: number[]
  children: PfNode[]
}
export interface RiverInfo {
  iterations: number
  exploitabilityPctPot: number
  converged: boolean
  ms: number
}
export interface PfRiverDeal {
  tag: 2
  /** Rivers solved in the browser, by card, grafted onto the stored tree (kept in memory only). */
  rivers?: Map<number, { root: PfNode; info: RiverInfo | null }>
}
export interface PfTerminal {
  tag: 3
}
export type PfNode = PfDecision | PfTurnDeal | PfRiverDeal | PfTerminal

export interface PfFile {
  version: number
  flop: [number, number, number]
  /** Pot and effective stack at the start of the flop, in chips. */
  pot: number
  stack: number
  /** Each player's private hands: [lower card, higher card]. A hand's index is its column in every strategy table. */
  hands: [Uint8Array, Uint8Array]
  root: PfNode
}

export const CHIPS_PER_BB = 10

export function decodeFile(buf: Uint8Array): PfFile {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  let o = 0
  const need = (n: number) => {
    if (o + n > buf.length) throw new Error('The file ends early')
  }
  const u8 = () => {
    need(1)
    return buf[o++]
  }
  const u16 = () => {
    need(2)
    const v = view.getUint16(o, true)
    o += 2
    return v
  }
  const u32 = () => {
    need(4)
    const v = view.getUint32(o, true)
    o += 4
    return v
  }
  const magic = String.fromCharCode(buf[0], buf[1], buf[2], buf[3])
  if (magic !== 'GTOF') throw new Error('Not a postflop library file')
  o = 4
  const version = u8()
  if (version !== 1) throw new Error(`Unsupported file version ${version}`)
  const flop: [number, number, number] = [u8(), u8(), u8()]
  const pot = u32()
  const stack = u32()
  const handList = () => {
    const n = u16()
    need(2 * n)
    const list = buf.subarray(o, o + 2 * n)
    o += 2 * n
    return list
  }
  const hands: [Uint8Array, Uint8Array] = [handList(), handList()]

  // Iterative depth-first parse, so deep trees cannot overflow the call stack.
  const readNode = (): { node: PfNode; pending: number } => {
    const tag = u8()
    if (tag === 3) return { node: { tag: 3 }, pending: 0 }
    if (tag === 2) return { node: { tag: 2 }, pending: 0 }
    if (tag === 1) {
      const m = u8()
      const cards: number[] = []
      for (let i = 0; i < m; i++) cards.push(u8())
      return { node: { tag: 1, cards, children: [] }, pending: m }
    }
    if (tag !== 0) throw new Error(`Bad node tag ${tag} at byte ${o - 1}`)
    const player = u8()
    if (player > 1) throw new Error(`Bad player ${player}`)
    const k = u8()
    const actions: PfAction[] = []
    for (let i = 0; i < k; i++) {
      const kind = u8()
      if (kind > 5) throw new Error(`Bad action kind ${kind}`)
      actions.push({ kind: PF_KINDS[kind], amount: u32() })
    }
    const n = hands[player].length / 2
    need(k * n)
    const strategy = buf.subarray(o, o + k * n)
    o += k * n
    return { node: { tag: 0, player: player as 0 | 1, actions, strategy, children: [] }, pending: k }
  }

  const first = readNode()
  const stackOf: { node: PfDecision | PfTurnDeal; left: number }[] = []
  if (first.pending) stackOf.push({ node: first.node as PfDecision | PfTurnDeal, left: first.pending })
  while (stackOf.length) {
    const top = stackOf[stackOf.length - 1]
    if (top.left === 0) {
      stackOf.pop()
      continue
    }
    top.left--
    const next = readNode()
    top.node.children.push(next.node)
    if (next.pending) stackOf.push({ node: next.node as PfDecision | PfTurnDeal, left: next.pending })
  }
  if (o !== buf.length) throw new Error(`${buf.length - o} unexpected bytes at the end of the file`)
  return { version, flop, pot, stack, hands, root: first.node }
}

/** Number of hands in a player's list. */
export const handCount = (f: PfFile, player: 0 | 1) => f.hands[player].length / 2
export const handCards = (f: PfFile, player: 0 | 1, h: number): [number, number] => [
  f.hands[player][2 * h],
  f.hands[player][2 * h + 1],
]
