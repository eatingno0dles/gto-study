/// <reference types="node" />
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { decompress } from 'fzstd'
import { describe, expect, it } from 'vitest'
import { parseCards } from '../poker/cards'
import { attachFlopEv, attachTurnEv, decodeEvChunk, EV_MISSING, flopDecisions, hasEv, turnDecisions } from './ev'
import { decodeFile, type PfDecision, type PfFile } from './format'

// A tiny synthetic library file (FORMAT.md): flop AsKh7d, pot 55, stack 975; OOP holds QhQs and
// 2c2d, IP holds KcAc. Root OOP: check / bet 18. After check, IP checks; turn deal 3c, 4d, each
// followed by an OOP check and an IP check, then a river deal. After the bet, IP folds or calls;
// the call leads to a turn deal (3c) and straight to a river deal.
const [As, Kh, Sd7] = parseCards('AsKh7d')
const [Qs, Qh, c2, d2, Ac, Kc, c3, d4] = parseCards('QsQh2c2dAcKc3c4d')

function bytes(build: (u8: (v: number) => void, u32: (v: number) => void) => void): Uint8Array {
  const out: number[] = []
  const u8 = (v: number) => out.push(v & 255)
  const u32 = (v: number) => out.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255)
  build(u8, u32)
  return Uint8Array.from(out)
}

function syntheticFile(): PfFile {
  return decodeFile(
    bytes((u8, u32) => {
      for (const ch of 'GTOF') u8(ch.charCodeAt(0))
      u8(1)
      ;[As, Kh, Sd7].forEach(u8)
      u32(55)
      u32(975)
      const lists = [
        [
          [Math.min(Qs, Qh), Math.max(Qs, Qh)],
          [c2, d2],
        ],
        [[Math.min(Ac, Kc), Math.max(Ac, Kc)]],
      ]
      for (const list of lists) {
        u8(list.length)
        u8(0)
        for (const [a, b] of list) {
          u8(a)
          u8(b)
        }
      }
      const decision = (player: number, actions: [number, number][], strategy: number[]) => {
        u8(0)
        u8(player)
        u8(actions.length)
        for (const [kind, amount] of actions) {
          u8(kind)
          u32(amount)
        }
        strategy.forEach(u8)
      }
      decision(0, [[1, 0], [3, 18]], [255, 0, 0, 255])
      decision(1, [[1, 0]], [255])
      u8(1)
      u8(2)
      u8(c3)
      u8(d4)
      for (let i = 0; i < 2; i++) {
        decision(0, [[1, 0]], [255, 255])
        decision(1, [[1, 0]], [255])
        u8(2)
      }
      decision(1, [[0, 0], [2, 0]], [102, 153])
      u8(3)
      u8(1)
      u8(1)
      u8(c3)
      u8(2)
    }),
  )
}

/** Encodes a chunk as the solver writes it: header, then the values' low bytes, then their high bytes. */
function chunk(kind: number, card: number, unit: number, count: number, values: number[]): Uint8Array {
  const head = bytes((u8, u32) => {
    for (const ch of 'GTOE') u8(ch.charCodeAt(0))
    u8(1)
    u8(kind)
    u8(card)
    u8(0)
    const f = new DataView(new ArrayBuffer(4))
    f.setFloat32(0, unit, true)
    for (let i = 0; i < 4; i++) u8(f.getUint8(i))
    u32(count)
  })
  const v = Int16Array.from(values)
  const b = new Uint8Array(v.buffer)
  const out = new Uint8Array(16 + 2 * v.length)
  out.set(head)
  for (let i = 0; i < v.length; i++) {
    out[16 + i] = b[2 * i]
    out[16 + v.length + i] = b[2 * i + 1]
  }
  return out
}

describe('EV sidecar decoder', () => {
  it('splits the tree into the flop chunk and one chunk per turn card, in file order', () => {
    const f = syntheticFile()
    const flop = flopDecisions(f)
    expect(flop.map((n) => [n.player, n.actions.length])).toEqual([
      [0, 2],
      [1, 1],
      [1, 2],
    ])
    expect(turnDecisions(f, c3).map((n) => n.player)).toEqual([0, 1])
    expect(turnDecisions(f, d4).map((n) => n.player)).toEqual([0, 1])
    expect(turnDecisions(f, Qs)).toEqual([])
  })

  it('puts EVs in chips on the nodes, NaN for the missing marker, and joins the byte planes', () => {
    const f = syntheticFile()
    // root: check [QQ, 22], bet [QQ, 22]; IP after check: check [AK]; IP after bet: fold, call.
    attachFlopEv(f, chunk(0, 255, 0.1, 3, [1234, -5, -300, EV_MISSING, 70, 0, -1800]))
    const [root, ipCheck, ipBet] = flopDecisions(f)
    expect(Array.from(root.actionEv!)).toEqual([123.4, -0.5, -30, NaN].map(Math.fround))
    expect(Array.from(ipCheck.actionEv!)).toEqual([Math.fround(7)])
    expect(Array.from(ipBet.actionEv!)).toEqual([0, Math.fround(-180)])

    attachTurnEv(f, chunk(1, c3, 0.5, 2, [-2, 3, 400]), c3)
    const [oop3c, ip3c] = turnDecisions(f, c3)
    expect(Array.from(oop3c.actionEv!)).toEqual([-1, 1.5])
    expect(Array.from(ip3c.actionEv!)).toEqual([200])
    expect(turnDecisions(f, d4)[0].actionEv).toBeUndefined()
  })

  it('rejects chunks that do not fit the tree or the card', () => {
    const f = syntheticFile()
    expect(() => attachFlopEv(f, chunk(0, 255, 0.1, 2, [1, 2, 3, 4, 5]))).toThrow()
    expect(() => attachFlopEv(f, chunk(0, 255, 0.1, 3, [1, 2, 3]))).toThrow()
    expect(() => attachTurnEv(f, chunk(1, d4, 0.1, 2, [1, 2, 3]), c3)).toThrow()
    expect(() => attachFlopEv(f, chunk(1, c3, 0.1, 3, [1, 2, 3, 4, 5, 6, 7]))).toThrow()
    expect(() => decodeEvChunk(new Uint8Array(20))).toThrow()
  })

  it('knows which index entries have a sidecar', () => {
    expect(hasEv({ evBytes: 123 })).toBe(true)
    expect(hasEv({})).toBe(false)
  })
})

// A real solve, if one is lying around (engine/postflop/README.md, "Locally"; not committed).
const DIR = 'engine/out/postflop/3bp-sb-btn'
const FLOP = 'AsKh7d'
const fixture = existsSync(`${DIR}/${FLOP}.bin.zst`) && existsSync(`${DIR}/ev/${FLOP}/flop.zst`)

describe.skipIf(!fixture)('EV sidecar of a solved flop', () => {
  const read = (p: string) => decompress(new Uint8Array(readFileSync(p)))
  const load = () => {
    const f = decodeFile(read(`${DIR}/${FLOP}.bin.zst`))
    attachFlopEv(f, read(`${DIR}/ev/${FLOP}/flop.zst`))
    return f
  }

  const check = (f: PfFile, nodes: PfDecision[], board: number[]) => {
    for (const node of nodes) {
      const n = f.hands[node.player].length / 2
      const ev = node.actionEv!
      expect(ev.length).toBe(node.actions.length * n)
      for (let h = 0; h < n; h++) {
        const blocked = board.includes(f.hands[node.player][2 * h]) || board.includes(f.hands[node.player][2 * h + 1])
        node.actions.forEach((a, i) => {
          const x = ev[i * n + h]
          if (blocked) expect(x).toBeNaN()
          else if (a.kind === 'fold' && !Number.isNaN(x)) expect(x).toBe(0)
        })
      }
    }
  }

  it('fills every flop decision; folds are 0 and blocked hands NaN', () => {
    const f = load()
    check(f, flopDecisions(f), [...f.flop])
  })

  it('fills the turn decisions of every card', () => {
    const f = load()
    const cards = readdirSync(`${DIR}/ev/${FLOP}`).filter((x) => x !== 'flop.zst')
    expect(cards.length).toBe(49)
    for (const name of cards) {
      const card = parseCards(name.slice(0, 2))[0]
      attachTurnEv(f, read(`${DIR}/ev/${FLOP}/${name}`), card)
      check(f, turnDecisions(f, card), [...f.flop, card])
    }
  })

  it('gives mixed root hands near-equal EVs for the actions they mix', () => {
    const f = load()
    const root = flopDecisions(f)[0]
    const n = f.hands[0].length / 2
    // Not exactly equal: the solve stops at 0.3% of the pot exploitability, averaged over hands.
    const gaps: number[] = []
    for (let h = 0; h < n; h++) {
      const used = root.actions.map((_, a) => a).filter((a) => root.strategy[a * n + h] >= 64)
      for (const a of used.slice(1)) gaps.push(Math.abs(root.actionEv![a * n + h] - root.actionEv![used[0] * n + h]))
    }
    expect(gaps.length).toBeGreaterThan(0)
    expect(Math.max(...gaps)).toBeLessThan(0.02 * f.pot)
    expect(gaps.reduce((s, x) => s + x, 0) / gaps.length).toBeLessThan(0.003 * f.pot)
  })
})
