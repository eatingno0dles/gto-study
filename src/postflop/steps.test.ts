/// <reference types="node" />
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { decompress } from 'fzstd'
import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../poker/cards'
import { CHIPS_PER_BB, decodeFile, handCards, handCount, type PfFile } from './format'
import { LIBRARY_BASE } from './load'
import { comboIndex, decodeRiverTree, riverInputs } from './river'
import { buildSteps, gradeStep, playToRiver } from './steps'
import { dealHands, type RiverSolve } from './trainer'

// Plays real hands to the river, solves each river with the WebAssembly solver, and checks that the
// steps' exact answers agree with the solver's own equity and EVs. Needs the network and the WASM.

const PKG = resolve(process.cwd(), 'engine/river-wasm/pkg')
const real: PfFile | null = existsSync(resolve(PKG, 'river_wasm_bg.wasm'))
  ? await fetch(`${LIBRARY_BASE}/srp-btn-bb/Ks4h2d.bin.zst`)
      .then(async (r) => (r.ok ? decodeFile(decompress(new Uint8Array(await r.arrayBuffer()))) : null))
      .catch(() => null)
  : null

describe.skipIf(!real)('working out river decisions', () => {
  const f = real as PfFile
  const pre = JSON.parse(readFileSync(resolve(process.cwd(), 'public/data/preflop/6max-100bb-nl.json'), 'utf8'))
  const entry = pre.flops.find((x: { line: string }) => x.line === 'F/F/F/R2.5/F/C')
  const weights: [number[], number[]] = [entry.ranges.BB, entry.ranges.BTN]

  it('agrees with the solver on equity, the price and the EV of calling or betting', async () => {
    const mod = await import(/* @vite-ignore */ pathToFileURL(resolve(PKG, 'river_wasm.js')).href)
    await mod.default({ module_or_path: readFileSync(resolve(PKG, 'river_wasm_bg.wasm')) })
    const rng = mulberry32(5)
    let facing = 0
    let betting = 0
    for (let t = 0; t < 80 && (facing < 4 || betting < 4); t++) {
      const hero = (t % 2) as 0 | 1
      const hands = dealHands(f, weights, hero, rng)!
      const solve: RiverSolve = async (st, card) => {
        const inp = riverInputs(f, st, weights, card)
        for (const p of [0, 1] as const) {
          const [a, b] = handCards(f, p, hands[p])
          const arr = p === 0 ? inp.oop : inp.ip
          arr[comboIndex(a, b)] = Math.max(arr[comboIndex(a, b)], 0.001)
        }
        if (Math.min(st.stacks[0], st.stacks[1]) <= 0) return { root: { tag: 3 }, info: null }
        const s = new mod.RiverSolver(inp.oop, inp.ip, inp.board, inp.pot, inp.stack, '', '', '75%', '3x', 1.5, 0.15, 0.1, 0.2)
        while (!s.converged && s.iterations < 1000) s.step(20)
        const root = decodeRiverTree(s.tree(), [s.hands(0), s.hands(1)], f)
        s.free()
        return { root, info: null }
      }
      const st = await playToRiver(f, hands, hero, rng, solve, { facing: true })
      if (!st) continue
      const node = st.node
      const n = handCount(f, hero)
      const h = hands[hero]
      const w = buildSteps(f, st, hero, h, weights, ['BB', 'BTN'])
      const beats = w.steps[0]
      // Equity from the range read matches the solver's equity for this hand (both are against the same range).
      expect(1 - beats.answer).toBeCloseTo(node.equity![h], 1)
      if (w.facing) {
        facing++
        const callI = node.actions.findIndex((a) => a.kind === 'call')
        const ev = w.steps.find((s) => s.kind === 'evCall')!
        // The solver's EV of calling, in bb, against our working.
        expect(Math.abs(ev.answer - node.actionEv![callI * n + h] / CHIPS_PER_BB)).toBeLessThan(0.3)
        const foldI = node.actions.findIndex((a) => a.kind === 'fold')
        expect(Math.abs(node.actionEv![foldI * n + h])).toBeLessThan(0.01)
      } else if (w.betAction !== undefined) {
        betting++
        const ev = w.steps.find((s) => s.kind === 'evBet')!
        const solverEv = node.actionEv![w.betAction * n + h] / CHIPS_PER_BB
        // The simple formula treats raises as folds, so it can only be at or below the solver's EV (which plays on well).
        expect(ev.answer).toBeLessThanOrEqual(solverEv + 0.3)
      }
      expect(gradeStep(beats, beats.answer)).toBe('close')
      expect(gradeStep(beats, beats.answer + 0.15)).toBe('near')
    }
    expect(facing).toBeGreaterThan(0)
    expect(betting).toBeGreaterThan(0)
  }, 300_000)
})
