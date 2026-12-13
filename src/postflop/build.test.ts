/// <reference types="node" />
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parseCards } from '../poker/cards'
import { parseRange } from '../poker/range'
import {
  DEFAULT_SIZES,
  builtInputs,
  builtProblems,
  builtSettings,
  builtTree,
  classInputs,
  decodeRange,
  decodeSpot,
  encodeRange,
  encodeSpot,
  rangeCombos,
  type BuiltSpot,
} from './build'
import { builtFlopBody } from './CustomSolve'
import { advance, gridView } from './game'

const all = Array(169).fill(1)
const spot = (over: Partial<BuiltSpot> = {}): BuiltSpot => ({
  players: ['BB', 'BTN'],
  ranges: [Array.from(parseRange('22+,A2s+,K9s+,QTs+,JTs,ATo+,KJo+')), Array.from(parseRange('55+,A8s+,KTs+,QJs,AJo+,KQo'))],
  potBb: 5.5,
  stackBb: 97.5,
  board: parseCards('Ks7h2d5c'),
  sizes: { ...DEFAULT_SIZES, turnBet: '66%', riverBet: '75%' },
  ...over,
})

describe('built spots', () => {
  it('turns class weights into combo weights without board cards', () => {
    const board = parseCards('Ks7h2d5c')
    const w = classInputs(all, board)
    expect(w.reduce((a, b) => a + b, 0)).toBe((48 * 47) / 2)
    expect(rangeCombos(all)).toBe(1326)
    expect(rangeCombos(all, board)).toBe(1128)
    // AKs on a board with the king of spades: three combos left.
    const aks = Array(169).fill(0)
    aks[Array.from(parseRange('AKs')).findIndex((x) => x > 0)] = 1
    expect(rangeCombos(aks, board)).toBe(3)
  })

  it('round-trips through a link', () => {
    const s = spot()
    const back = decodeSpot(encodeSpot(s))!
    expect(back.players).toEqual(s.players)
    expect(back.board).toEqual(s.board)
    expect(back.potBb).toBe(5.5)
    expect(back.sizes.turnBet).toBe('66%')
    back.ranges.forEach((r, p) => r.forEach((w, i) => expect(Math.abs(w - s.ranges[p][i])).toBeLessThan(1 / 120)))
    expect(decodeRange(encodeRange([0.5, ...Array(168).fill(0)]))![0]).toBeCloseTo(0.5, 1)
    expect(decodeSpot('p=BB&b=zz')).toBeNull()
  })

  it('lists what stops a solve', () => {
    expect(builtProblems(spot())).toEqual([])
    expect(builtProblems(spot({ players: ['BTN', 'BB'] }))[0]).toMatch(/first acts first/)
    expect(builtProblems(spot({ players: ['SB', 'BTN'] }))).toEqual([])
    expect(builtProblems(spot({ board: parseCards('KsKs7h') }))[0]).toMatch(/three to five different/)
    expect(builtProblems(spot({ ranges: [Array(169).fill(0), all] }))[0]).toMatch(/BB’s range is empty/)
    expect(builtProblems(spot({ sizes: { ...DEFAULT_SIZES, turnBet: 'big' } }))[0]).toMatch(/not a size/)
    // Flop sizes only matter for a flop.
    expect(builtProblems(spot({ sizes: { ...DEFAULT_SIZES, flopBet: 'big' } }))).toEqual([])
    expect(builtProblems(spot({ board: parseCards('Ks7h2d'), sizes: { ...DEFAULT_SIZES, flopBet: 'big' } }))[0]).toMatch(/not a size/)
  })

  it('sends a flop request with ranges the solver can read', () => {
    const body = builtFlopBody(spot({ board: parseCards('Ks7h2d') }))
    expect(body.flop).toBe('Ks7h2d')
    expect(body.custom.pot).toBe(55)
    expect(body.custom.stack).toBe(975)
    expect(body.custom.oop.split(',')).toContain('AKo')
    expect(body.custom.ip).toMatch(/^([2-9TJQKA]{2}[so]?(:[01](\.\d+)?)?)(,[2-9TJQKA]{2}[so]?(:[01](\.\d+)?)?)*$/)
  })
})

const PKG = resolve(process.cwd(), 'engine/river-wasm/pkg')
describe.skipIf(!existsSync(resolve(PKG, 'river_wasm_bg.wasm')))('solving a built spot with the browser solver', () => {
  const solve = async (s: BuiltSpot) => {
    const mod = await import(/* @vite-ignore */ pathToFileURL(resolve(PKG, 'river_wasm.js')).href)
    await mod.default({ module_or_path: readFileSync(resolve(PKG, 'river_wasm_bg.wasm')) })
    const inp = builtInputs(s)
    const set = builtSettings(s)
    const r = new mod.RiverSolver(inp.oop, inp.ip, inp.board, inp.pot, inp.stack, set.turnBet ?? '', set.turnRaise ?? '', set.bet, set.raise, set.addAllinThreshold, set.forceAllinThreshold, set.mergingThreshold, set.targetPctPot)
    while (!r.converged && r.iterations < set.maxIterations) r.step(10)
    const info = { iterations: r.iterations, exploitabilityPctPot: r.exploitabilityPctPot, converged: r.converged, ms: 0 }
    const out = builtTree(s, r.tree(), [r.hands(0), r.hands(1)], info)
    r.free()
    return out
  }

  it('opens a river spot at the first river decision', async () => {
    const s = spot({ board: parseCards('Ks7h2d5c9s') })
    const t = await solve(s)
    expect(t.minSteps).toBe(2)
    expect(t.start.street).toBe('river')
    expect(t.start.pot).toBe(55)
    expect(t.start.node.tag).toBe(0)
    if (t.start.node.tag !== 0) return
    expect(t.start.node.player).toBe(0)
    const g = gridView(t.file, t.start, s.ranges[0])!
    expect(g.totals.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 4)
    expect(g.combos).toBeGreaterThan(100)
  }, 60_000)

  it('opens a turn spot whose checked-through line reaches a river deal', async () => {
    const s = spot()
    const t = await solve(s)
    expect(t.minSteps).toBe(1)
    expect(t.start.street).toBe('turn')
    let st = t.start
    for (let i = 0; i < 2; i++) {
      if (st.node.tag !== 0) throw new Error('expected a decision')
      const node = st.node
      st = advance(t.file, st, { action: node.actions.findIndex((a) => a.kind === 'check') })!
    }
    expect(st.node.tag).toBe(2)
  }, 120_000)

  it('refuses a tree too big for a browser', async () => {
    const mod = await import(/* @vite-ignore */ pathToFileURL(resolve(PKG, 'river_wasm.js')).href)
    const s = spot({ ranges: [all, all], stackBb: 400, sizes: { ...DEFAULT_SIZES, turnBet: '25%, 50%, 100%', turnRaise: '2x, 3x, a', riverBet: '25%, 50%, 100%', riverRaise: '2x, 3x, a' } })
    const inp = builtInputs(s)
    const set = builtSettings(s)
    expect(() => new mod.RiverSolver(inp.oop, inp.ip, inp.board, inp.pot, inp.stack, set.turnBet, set.turnRaise, set.bet, set.raise, 1.5, 0.15, 0.1, 0.5)).toThrow(/too-big/)
  })
})
