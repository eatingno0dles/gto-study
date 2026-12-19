import { decompress } from 'fzstd'
import { cardStr } from '../poker/cards'
import type { PfDecision, PfFile, PfNode } from './format'
import { LIBRARY_BASE, bustQuery, evKey, loadFlop, type PfFlopRecord } from './load'

// EV sidecar of the postflop library (engine/postflop/FORMAT.md, "EV sidecar"): for every flop and
// turn decision, the EV of each action for each hand of the acting player. The chunks are put on
// the decoded tree's decision nodes as `actionEv`, the same field river re-solves fill in, so
// flop, turn and river nodes read alike: chips, action-major (`actionEv[a * n + h]`), folding 0,
// NaN for hands that collide with the board or meet no opponent range at the node.

/** The marker for "no EV" in a chunk. */
export const EV_MISSING = -32768

export interface EvChunk {
  /** 0 = flop chunk, 1 = turn chunk. */
  kind: 0 | 1
  /** The turn card of a turn chunk, null for the flop chunk. */
  card: number | null
  /** Chips per integer step. */
  unit: number
  /** Number of decision nodes. */
  count: number
  /** Every node's k × n table back to back, as stored (EV_MISSING for no EV). */
  values: Int16Array
}

/** Whether the index lists an EV sidecar for this flop. */
export const hasEv = (rec: Pick<PfFlopRecord, 'evBytes'>) => rec.evBytes !== undefined

/** Decodes one decompressed chunk. The values are stored as byte planes: all low bytes, then all high bytes. */
export function decodeEvChunk(buf: Uint8Array): EvChunk {
  if (buf.length < 16 || String.fromCharCode(buf[0], buf[1], buf[2], buf[3]) !== 'GTOE') throw new Error('Not an EV chunk')
  if (buf[4] !== 1) throw new Error(`Unsupported EV chunk version ${buf[4]}`)
  if ((buf.length - 16) % 2) throw new Error('The EV chunk has an odd length')
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const kind = buf[5]
  if (kind > 1) throw new Error(`Bad EV chunk kind ${kind}`)
  const m = (buf.length - 16) / 2
  const values = new Int16Array(m)
  for (let i = 0; i < m; i++) values[i] = buf[16 + i] | (buf[16 + m + i] << 8)
  return {
    kind: kind as 0 | 1,
    card: kind === 1 ? buf[6] : null,
    unit: view.getFloat32(8, true),
    count: view.getUint32(12, true),
    values,
  }
}

/** Flop decisions (not under any turn deal), in the file's depth-first order. */
export function flopDecisions(f: PfFile): PfDecision[] {
  const out: PfDecision[] = []
  const walk = (n: PfNode) => {
    if (n.tag !== 0) return
    out.push(n)
    n.children.forEach(walk)
  }
  walk(f.root)
  return out
}

/** Turn decisions under `card`'s child of every turn deal, in the file's depth-first order. */
export function turnDecisions(f: PfFile, card: number): PfDecision[] {
  const out: PfDecision[] = []
  const under = (n: PfNode) => {
    if (n.tag !== 0) return
    out.push(n)
    n.children.forEach(under)
  }
  const walk = (n: PfNode) => {
    if (n.tag === 0) n.children.forEach(walk)
    else if (n.tag === 1) {
      const i = n.cards.indexOf(card)
      if (i >= 0) under(n.children[i])
    }
  }
  walk(f.root)
  return out
}

function attach(f: PfFile, nodes: PfDecision[], chunk: EvChunk) {
  if (chunk.count !== nodes.length) throw new Error(`The EV chunk has ${chunk.count} nodes, the tree ${nodes.length}`)
  const total = nodes.reduce((s, nd) => s + nd.actions.length * (f.hands[nd.player].length / 2), 0)
  if (chunk.values.length !== total) throw new Error('The EV chunk does not match the tree')
  let o = 0
  for (const node of nodes) {
    const size = node.actions.length * (f.hands[node.player].length / 2)
    const ev = new Float32Array(size)
    for (let i = 0; i < size; i++) {
      const v = chunk.values[o + i]
      ev[i] = v === EV_MISSING ? NaN : v * chunk.unit
    }
    o += size
    node.actionEv = ev
  }
}

/** Puts the flop chunk's EVs (decompressed bytes of ev/<flop>/flop.zst) on the file's flop decisions. */
export function attachFlopEv(f: PfFile, bytes: Uint8Array): void {
  const chunk = decodeEvChunk(bytes)
  if (chunk.kind !== 0) throw new Error('Not a flop EV chunk')
  attach(f, flopDecisions(f), chunk)
}

/** Puts a turn chunk's EVs (decompressed bytes of ev/<flop>/<card>.zst) on the decisions under that turn card. */
export function attachTurnEv(f: PfFile, bytes: Uint8Array, card: number): void {
  const chunk = decodeEvChunk(bytes)
  if (chunk.kind !== 1 || chunk.card !== card) throw new Error(`Not the EV chunk of turn card ${cardStr(card)}`)
  attach(f, turnDecisions(f, card), chunk)
}

// Per decoded file (the flop cache can drop and reload a file), the chunks already attached.
const attached = new WeakMap<PfFile, Map<string, Promise<void>>>()

async function fetchChunk(url: string): Promise<Uint8Array> {
  let r: Response
  try {
    r = await fetch(url)
  } catch {
    throw new Error('unreachable')
  }
  if (r.status === 404) throw new Error('missing')
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return decompress(new Uint8Array(await r.arrayBuffer()))
}

function loadChunk(spot: string, flop: string, name: string, put: (f: PfFile, bytes: Uint8Array) => void): Promise<PfFile> {
  return loadFlop(spot, `${flop}.bin.zst`).then(async (f) => {
    let done = attached.get(f)
    if (!done) attached.set(f, (done = new Map()))
    let p = done.get(name)
    if (!p) {
      // The EV sidecar's total size from the index busts the week-long cache when the flop is re-solved.
      p = fetchChunk(`${LIBRARY_BASE}/${spot}/ev/${flop}/${name}.zst${bustQuery(evKey(spot, flop))}`).then((bytes) => put(f, bytes))
      // A failed load is not remembered, so a retry fetches again.
      p.catch(() => done.delete(name))
      done.set(name, p)
    }
    await p
    return f
  })
}

/**
 * Loads the flop (through the same cache as loadFlop) and puts the flop-street EVs on it. Check
 * hasEv(record) first: flops solved before the sidecar existed have none (the promise rejects
 * with 'missing'). Resolves to the decoded file.
 */
export const loadFlopEv = (spot: string, flop: string): Promise<PfFile> => loadChunk(spot, flop, 'flop', attachFlopEv)

/** Like loadFlopEv, for the turn decisions under one turn card. */
export const loadTurnEv = (spot: string, flop: string, card: number): Promise<PfFile> =>
  loadChunk(spot, flop, cardStr(card), (f, bytes) => attachTurnEv(f, bytes, card))
