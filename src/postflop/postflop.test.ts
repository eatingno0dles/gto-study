/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { zstdCompressSync } from 'node:zlib'
import { decompress } from 'fzstd'
import { describe, expect, it } from 'vitest'
import { parseCards } from '../poker/cards'
import { HAND_CLASSES } from '../poker/range'
import { decodeFile } from './format'
import { classOf, comboDetail, flopClassName, followLine, gridView, lineTokens, pfOrder } from './game'

// A tiny synthetic library file written by hand from engine/postflop/FORMAT.md:
// flop AsKh7d, pot 55, stack 975. OOP holds QsQh and 2c2d; IP holds AcKc.
// OOP: check (first hand 100%) or bet 18 (second hand 100%).
//   after check, IP: check -> turn deal (2 cards: 3c, 4d), each followed by an OOP decision
//                   that only checks, leading to a river deal.
//   after bet 18, IP: fold (terminal) or call -> turn deal with one card (3c) -> river deal.

function writer() {
  const out: number[] = []
  return {
    u8: (v: number) => out.push(v & 255),
    u16: (v: number) => out.push(v & 255, (v >> 8) & 255),
    u32: (v: number) => out.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255),
    bytes: () => Uint8Array.from(out),
  }
}

const [As, Kh, Sd7] = parseCards('AsKh7d')
const [Qs, Qh, c2, d2, Ac, Kc, c3, d4] = parseCards('QsQh2c2dAcKc3c4d')

function syntheticFile(): Uint8Array {
  const w = writer()
  for (const ch of 'GTOF') w.u8(ch.charCodeAt(0))
  w.u8(1)
  w.u8(As)
  w.u8(Kh)
  w.u8(Sd7)
  w.u32(55)
  w.u32(975)
  const oop: [number, number][] = [
    [Qh, Qs].sort((a, b) => a - b) as [number, number],
    [c2, d2],
  ]
  const ip: [number, number][] = [[Ac, Kc].sort((a, b) => a - b) as [number, number]]
  for (const list of [oop, ip]) {
    w.u16(list.length)
    for (const [a, b] of list) {
      w.u8(a)
      w.u8(b)
    }
  }
  const decision = (player: number, actions: [number, number][], strategy: number[]) => {
    w.u8(0)
    w.u8(player)
    w.u8(actions.length)
    for (const [kind, amount] of actions) {
      w.u8(kind)
      w.u32(amount)
    }
    for (const v of strategy) w.u8(v)
  }
  // Root, OOP: check, bet 18. Action-major: check row then bet row, two hands.
  decision(0, [[1, 0], [3, 18]], [255, 0, 0, 255])
  // After check: IP checks.
  decision(1, [[1, 0]], [255])
  w.u8(1) // turn deal
  w.u8(2)
  w.u8(c3)
  w.u8(d4)
  for (let i = 0; i < 2; i++) {
    decision(0, [[1, 0]], [255, 255])
    decision(1, [[1, 0]], [255])
    w.u8(2) // river deal
  }
  // After bet 18: IP folds or calls, 40/60.
  decision(1, [[0, 0], [2, 0]], [102, 153])
  w.u8(3) // fold: terminal
  w.u8(1) // call: turn deal with one card
  w.u8(1)
  w.u8(c3)
  w.u8(2)
  return w.bytes()
}

describe('postflop library decoder', () => {
  const raw = syntheticFile()
  const file = decodeFile(decompress(zstdCompressSync(raw)))

  it('reads the header and hand lists', () => {
    expect(file.flop).toEqual([As, Kh, Sd7])
    expect(file.pot).toBe(55)
    expect(file.stack).toBe(975)
    expect(file.hands[0].length).toBe(4)
    expect(file.hands[1].length).toBe(2)
  })

  it('builds the tree in depth-first order', () => {
    const root = file.root
    expect(root.tag).toBe(0)
    if (root.tag !== 0) return
    expect(root.actions.map((a) => a.kind)).toEqual(['check', 'bet'])
    expect(root.children.length).toBe(2)
    const afterBet = root.children[1]
    expect(afterBet.tag === 0 && afterBet.actions.map((a) => a.kind)).toEqual(['fold', 'call'])
  })

  it('strategy tables are views, not copies', () => {
    const root = file.root
    if (root.tag !== 0) throw new Error('root')
    expect(root.strategy.buffer).toBe(file.hands[0].buffer)
  })

  it('rejects a truncated file', () => {
    expect(() => decodeFile(raw.subarray(0, raw.length - 1))).toThrow()
  })

  it('follows a line, tracking pot, stacks and reach', () => {
    const st = followLine(file, ['b18', 'c', '3c'])
    expect(lineTokens(st)).toEqual(['b18', 'c', '3c'])
    expect(st.node.tag).toBe(2)
    expect(st.street).toBe('turn')
    expect(st.pot).toBe(55 + 36)
    expect(st.stacks).toEqual([975 - 18, 975 - 18])
    // OOP bets only with the second hand; IP calls 60%.
    expect(Array.from(st.reach[0])).toEqual([0, 1])
    expect(st.reach[1][0]).toBeCloseTo(0.6, 6)
    // An invalid token stops the walk.
    expect(lineTokens(followLine(file, ['b18', 'r99']))).toEqual(['b18'])
  })

  it('aggregates to hand classes with preflop weights', () => {
    const weights = new Array(169).fill(0)
    const qq = HAND_CLASSES.findIndex((h) => h.name === 'QQ')
    const tt = HAND_CLASSES.findIndex((h) => h.name === '22')
    weights[qq] = 1
    weights[tt] = 0.5
    const g = gridView(file, followLine(file, []), weights)!
    expect(g.strategy[qq]).toEqual([1, 0])
    expect(g.strategy[tt]).toEqual([0, 1])
    expect(g.combos).toBeCloseTo(1.5, 9)
    expect(g.totals[1]).toBeCloseTo(0.5 / 1.5, 9)
    expect(g.reach[qq]).toBeCloseTo(1 / 6, 9)
    const d = comboDetail(file, followLine(file, []), weights, qq)
    expect(d.length).toBe(1)
    expect(d[0].mix).toEqual([1, 0])
  })

  it('orders actions for drawing: bets, then check or call, then fold', () => {
    expect(pfOrder([{ kind: 'fold', amount: 0 }, { kind: 'call', amount: 0 }, { kind: 'raise', amount: 60 }, { kind: 'allin', amount: 975 }])).toEqual([3, 2, 1, 0])
  })
})

describe('flop names', () => {
  const flops = JSON.parse(readFileSync('engine/postflop/flops.json', 'utf8')) as {
    selected: { flop: string }[]
    represents: Record<string, string>
  }

  it('maps hand classes correctly', () => {
    const [a, b] = parseCards('AhKh')
    expect(HAND_CLASSES[classOf(a, b)].name).toBe('AKs')
    const [c, d] = parseCards('7c7d')
    expect(HAND_CLASSES[classOf(c, d)].name).toBe('77')
    const [e, f] = parseCards('2sTd')
    expect(HAND_CLASSES[classOf(e, f)].name).toBe('T2o')
  })

  it('matches the class names in flops.json for all 22,100 flops', () => {
    const keys = new Set(Object.keys(flops.represents))
    expect(keys.size).toBe(1755)
    const seen = new Set<string>()
    for (let x = 0; x < 52; x++)
      for (let y = x + 1; y < 52; y++)
        for (let z = y + 1; z < 52; z++) {
          const name = flopClassName([x, y, z])
          expect(keys.has(name), name).toBe(true)
          seen.add(name)
        }
    expect(seen.size).toBe(1755)
    for (const s of flops.selected) expect(flops.represents[flopClassName(parseCards(s.flop))]).toBe(s.flop)
  })
})
