/// <reference types="node" />
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parseCards } from '../poker/cards'
import type { PfDecision, PfFile, PfNode } from './format'
import { decompress } from 'fzstd'
import { decodeFile } from './format'
import { followLine } from './game'
import { LIBRARY_BASE } from './load'
import { comboIndex, decodeRiverTree, subgameInputs } from './river'

// Runs the real WebAssembly river solver (built by `npm run wasm`). CI always builds it first;
// locally the test is skipped with a note when the build is missing.

const PKG = resolve(process.cwd(), 'engine/river-wasm/pkg')
const have = existsSync(resolve(PKG, 'river_wasm_bg.wasm'))
if (!have && process.env.CI) throw new Error('engine/river-wasm/pkg is missing: run `npm run wasm` before the tests')

/** A file whose hand lists hold every combo, so any river hand maps into it. */
function allCombosFile(): PfFile {
  const list = new Uint8Array(1326 * 2)
  let i = 0
  for (let a = 0; a < 52; a++)
    for (let b = a + 1; b < 52; b++) {
      list[i++] = a
      list[i++] = b
    }
  return { version: 1, flop: [0, 1, 2], pot: 0, stack: 0, hands: [list, list.slice()], root: { tag: 3 } }
}

const decisions = (n: PfNode): PfDecision[] => (n.tag === 0 ? [n, ...n.children.flatMap(decisions)] : [])

describe.skipIf(!have)('river solver (WebAssembly)', () => {
  it('solves a river to the target and returns a full, consistent tree', async () => {
    // Imported by path at run time, so typechecking does not need the generated files.
    const mod = await import(/* @vite-ignore */ pathToFileURL(resolve(PKG, 'river_wasm.js')).href)
    await mod.default({ module_or_path: readFileSync(resolve(PKG, 'river_wasm_bg.wasm')) })
    const oop = mod.range_to_weights('AA,KK,QQ,JJ,TT,AK,AQ,KQ,QJ,JT,T9s,98s') as Float32Array
    const ip = mod.range_to_weights('AA,KK,QQ,AK,AQ,AJ,KQ,KJ,QJ,JT,T9,98,87s') as Float32Array
    const board = Uint8Array.from(parseCards('Qs8h3d5c2s'))
    const target = 0.3
    const s = new mod.RiverSolver(oop, ip, board, 100, 300, '', '', '75%', '3x', 1.5, 0.15, 0.1, target)
    while (!s.converged && s.iterations < 1000) s.step(10)
    expect(s.converged).toBe(true)
    expect(s.exploitabilityPctPot).toBeLessThanOrEqual(target)
    const tree = s.tree() as Uint8Array
    const hands: [Uint16Array, Uint16Array] = [s.hands(0), s.hands(1)]
    s.free()

    const f = allCombosFile()
    const root = decodeRiverTree(tree, hands, f)
    expect(root.tag).toBe(0)
    const all = decisions(root)
    expect(all.length).toBeGreaterThan(3)
    expect((root as PfDecision).actions.map((a) => a.kind)).toContain('check')
    for (const node of all) {
      const n = f.hands[node.player].length / 2
      const k = node.actions.length
      const inRange = new Set(Array.from(hands[node.player], (p) => comboIndex(p & 0xff, p >> 8)))
      for (let h = 0; h < n; h++) {
        let sum = 0
        for (let a = 0; a < k; a++) sum += node.strategy[a * n + h]
        if (inRange.has(h)) {
          // Each in-range hand's row sums to 255 within rounding.
          expect(Math.abs(sum - 255)).toBeLessThanOrEqual(Math.ceil(k / 2))
          expect(node.equity![h]).toBeGreaterThanOrEqual(0)
          expect(node.equity![h]).toBeLessThanOrEqual(1)
          const fold = node.actions.findIndex((a) => a.kind === 'fold')
          if (fold >= 0) expect(node.actionEv![fold * n + h]).toBe(0)
        } else {
          expect(sum).toBe(0)
          expect(Number.isNaN(node.equity![h])).toBe(true)
        }
      }
    }
  })

  it('solves a turn from real ranges, stopping at river deals', async () => {
    const real = await fetch(`${LIBRARY_BASE}/srp-btn-bb/Ks4h2d.bin.zst`)
      .then(async (r) => (r.ok ? decodeFile(decompress(new Uint8Array(await r.arrayBuffer()))) : null))
      .catch(() => null)
    if (!real) return
    const mod = await import(/* @vite-ignore */ pathToFileURL(resolve(PKG, 'river_wasm.js')).href)
    await mod.default({ module_or_path: readFileSync(resolve(PKG, 'river_wasm_bg.wasm')) })
    // BB and BTN check the flop; the turn is the 9c. Ranges are roughly uniform preflop classes.
    const w = Array(169).fill(0.5)
    const st = followLine(real, ['x', 'x', '9c'])
    const inp = subgameInputs(real, st, [w, w])
    const t0 = performance.now()
    const s = new mod.RiverSolver(inp.oop, inp.ip, inp.board, inp.pot, inp.stack, '50%, 100%', '3x', '75%', '3x', 1.5, 0.15, 0.1, 0.5)
    while (!s.converged && s.iterations < 300) s.step(10)
    const ms = performance.now() - t0
    console.log(`turn solve: ${s.iterations} iterations, ${s.exploitabilityPctPot.toFixed(2)}% pot, ${Math.round(ms)} ms, ${(s.memoryBytes / 1e6).toFixed(0)} MB`)
    expect(s.exploitabilityPctPot).toBeLessThan(1)
    const tree = s.tree() as Uint8Array
    const hands: [Uint16Array, Uint16Array] = [s.hands(0), s.hands(1)]
    s.free()
    const root = decodeRiverTree(tree, hands, real) as PfDecision
    expect(root.tag).toBe(0)
    expect(root.actions.filter((a) => a.kind === 'bet').length).toBe(2)
    const deals = (n: PfNode): number => (n.tag === 2 ? 1 : n.tag === 0 ? n.children.reduce((a, c) => a + deals(c), 0) : 0)
    expect(deals(root)).toBeGreaterThan(0)
  }, 300000)
})
