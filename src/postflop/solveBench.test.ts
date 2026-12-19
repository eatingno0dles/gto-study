/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { decompress } from 'fzstd'
import { describe, it } from 'vitest'
import { mulberry32 } from '../poker/cards'
import { decodeFile, type PfFile } from './format'
import { advance, initialState, type PfState } from './game'
import { LIBRARY_BASE, type PfIndex } from './load'
import { decodeRiverTree, riverInputs, riverSettings, subgameInputs, type RiverInputs } from './river'
import { dealHands, deckDeal, playToHero, riversAhead, shuffledDeck } from './trainer'

// Timings of the live (in-browser) river and turn solves on real library spots. Off by default:
//   LIVE_BENCH=1 npx vitest run src/postflop/solveBench.test.ts
// LIVE_BENCH_PKG=<dir> times another build of engine/river-wasm/pkg; LIVE_BENCH_TURN=1 adds turn solves.

const PKG = process.env.LIVE_BENCH_PKG ?? resolve(process.cwd(), 'engine/river-wasm/pkg')
const SPOT = process.env.LIVE_BENCH_SPOT ?? 'srp-btn-bb'

interface Solver {
  step(n: number): number
  readonly converged: boolean
  readonly iterations: number
  readonly exploitabilityPctPot: number
  hands(p: number): Uint16Array
  tree(): Uint8Array
  free(): void
}

const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const ms = (x: number) => x.toFixed(x < 10 ? 1 : 0)

describe.skipIf(!process.env.LIVE_BENCH)('live solve timings', () => {
  it('times river (and turn) solves', async () => {
    const mod = await import(/* @vite-ignore */ pathToFileURL(resolve(PKG, 'river_wasm.js')).href)
    await mod.default({ module_or_path: readFileSync(resolve(PKG, 'river_wasm_bg.wasm')) })
    const make = (inp: RiverInputs, s: { turnBet?: string; turnRaise?: string; bet: string; raise: string }, target: number): Solver =>
      new mod.RiverSolver(inp.oop, inp.ip, inp.board, inp.pot, inp.stack, s.turnBet ?? '', s.turnRaise ?? '', s.bet, s.raise, 1.5, 0.15, 0.1, target)

    const index = (await (await fetch(`${LIBRARY_BASE}/${SPOT}/index.json`)).json()) as PfIndex
    const pre = JSON.parse(readFileSync(resolve(process.cwd(), 'public/data/preflop/6max-100bb-nl.json'), 'utf8'))
    const entry = pre.flops.find((x: { line: string }) => x.line === index.spot.line)
    const weights: [number[], number[]] = [entry.ranges[index.spot.oop], entry.ranges[index.spot.ip]]
    const settings = riverSettings(index)
    const flops = [...index.flops].sort((a, b) => b.share - a.share).slice(0, Number(process.env.LIVE_BENCH_FLOPS ?? 4))

    // River spots: the check-through line (widest ranges) and the rivers of a few trainer hands.
    const spots: { name: string; f: PfFile; st: PfState; card: number }[] = []
    for (const rec of flops) {
      const f = decodeFile(decompress(new Uint8Array(await (await fetch(`${LIBRARY_BASE}/${SPOT}/${rec.file}`)).arrayBuffer())))
      let st = initialState(f)
      const x = (s: PfState) => advance(f, s, { action: (s.node as { actions: { kind: string }[] }).actions.findIndex((a) => a.kind === 'check') })!
      st = x(x(st))
      if (st.node.tag === 1) st = advance(f, st, { card: st.node.cards[0] })!
      const turnStart = st
      st = x(x(st))
      spots.push({ name: `${rec.flop} x-x/x-x`, f, st, card: [...Array(52).keys()].find((c) => !st.board.includes(c))! })
      const rng = mulberry32(rec.flop.length * 7 + spots.length)
      for (let t = 0, got = 0; t < 40 && got < 3; t++) {
        const hands = dealHands(f, weights, (t % 2) as 0 | 1, rng)!
        await playToHero(f, initialState(f), hands, 2 as 0 | 1, rng, async (s, card) => {
          spots.push({ name: `${rec.flop} ${s.steps.map((z) => z.token).join('-')}`, f, st: s, card })
          got++
          return { root: { tag: 3 }, info: null }
        }).catch(() => null)
      }
      if (process.env.LIVE_BENCH_TURN) (spots as unknown[]).push({ name: `TURN ${rec.flop}`, f, st: turnStart, card: -1 })
    }

    // Main-thread cost of preparing a picker's worth of prefetches (inputs + cache key).
    {
      const sp = spots[0]
      const { solveKey } = await import('./solverPool')
      const t0 = performance.now()
      for (let c = 0; c < 46; c++) solveKey(riverInputs(sp.f, sp.st, weights, c), settings)
      console.log(`46 river inputs + keys: ${ms(performance.now() - t0)}ms`)
      const t1 = performance.now()
      for (let c = 0; c < 46; c++) riverInputs(sp.f, sp.st, weights, c)
      console.log(`46 river inputs: ${ms(performance.now() - t1)}ms`)
      // The trainer's look-ahead from the first flop decision (the widest case).
      const rng = mulberry32(3)
      const hands = dealHands(sp.f, weights, 0, rng)!
      const deal = deckDeal(shuffledDeck(sp.f, hands, rng))
      const t2 = performance.now()
      const ahead = riversAhead(sp.f, initialState(sp.f), hands, 0, deal)
      console.log(`rivers ahead from the flop: ${ahead.length} in ${ms(performance.now() - t2)}ms`)
    }

    const rows: string[] = []
    const acc = { total: [] as number[], iters: [] as number[], perIter: [] as number[], expl: [] as number[] }
    for (const sp of spots) {
      if (sp.card < 0) continue
      const inp = riverInputs(sp.f, sp.st, weights, sp.card)
      if (Math.min(sp.st.stacks[0], sp.st.stacks[1]) <= 0) continue
      const hands = [inp.oop, inp.ip].map((w) => w.reduce((a, b) => a + (b > 0 ? 1 : 0), 0))
      // Production loop (river.worker.ts): 10 iterations at a time to the library target.
      let t0 = performance.now()
      const s = make(inp, settings, settings.targetPctPot)
      const tBuild = performance.now() - t0
      t0 = performance.now()
      while (!s.converged && s.iterations < settings.maxIterations) s.step(10)
      const tSolve = performance.now() - t0
      t0 = performance.now()
      const tree = s.tree()
      const hs: [Uint16Array, Uint16Array] = [s.hands(0), s.hands(1)]
      const tTree = performance.now() - t0
      t0 = performance.now()
      decodeRiverTree(tree, hs, sp.f)
      const tDecode = performance.now() - t0
      const iters = s.iterations
      s.free()
      // Cost split: one exploitability check (step(0)) and one iteration.
      const p = make(inp, settings, 0)
      const e: number[] = []
      const it10: number[] = []
      for (let k = 0; k < 3; k++) {
        t0 = performance.now()
        p.step(0)
        e.push(performance.now() - t0)
        t0 = performance.now()
        p.step(10)
        it10.push(performance.now() - t0)
      }
      p.free()
      const perIter = (med(it10) - med(e)) / 10
      const total = tBuild + tSolve + tTree + tDecode
      acc.total.push(total)
      acc.iters.push(iters)
      acc.perIter.push(perIter)
      acc.expl.push(med(e))
      rows.push(
        `${sp.name.padEnd(34)} hands ${String(hands[0]).padStart(4)}/${String(hands[1]).padStart(4)} iters ${String(iters).padStart(3)} ` +
          `total ${ms(total).padStart(5)}ms = build ${ms(tBuild)} + solve ${ms(tSolve)} + tree ${ms(tTree)} + decode ${ms(tDecode)} | ` +
          `1 iter ${ms(perIter)}ms, 1 expl check ${ms(med(e))}ms, tree ${(tree.length / 1024).toFixed(0)}KB`,
      )
    }
    console.log(rows.join('\n'))
    console.log(
      `RIVER median: total ${ms(med(acc.total))}ms, max ${ms(Math.max(...acc.total))}ms, iterations ${med(acc.iters)}, ` +
        `per iteration ${ms(med(acc.perIter))}ms, per exploitability check ${ms(med(acc.expl))}ms (n=${acc.total.length})`,
    )

    // Accuracy of looser targets: exploitability after N iterations, against a 0.1% reference.
    if (process.env.LIVE_BENCH_CURVE) {
      for (const sp of spots.filter((x) => x.card >= 0).slice(0, 8)) {
        const inp = riverInputs(sp.f, sp.st, weights, sp.card)
        const s = make(inp, settings, 0)
        const curve: string[] = []
        for (let n = 0; n < 300; n += 10) {
          const ex = s.step(10)
          curve.push(`${s.iterations}:${ex.toFixed(2)}`)
          if (ex < 0.1) break
        }
        s.free()
        console.log(`${sp.name.padEnd(34)} ${curve.join(' ')}`)
      }
    }

    for (const sp of spots.filter((x) => x.card < 0)) {
      const inp = subgameInputs(sp.f, sp.st, weights)
      const set = { turnBet: '50%, 100%', turnRaise: '3x', bet: settings.bet, raise: settings.raise }
      let t0 = performance.now()
      const s = make(inp, set, 0.5)
      const tBuild = performance.now() - t0
      t0 = performance.now()
      const curve: string[] = []
      while (!s.converged && s.iterations < 400) {
        const ex = s.step(10)
        curve.push(`${s.iterations}:${ex.toFixed(2)}@${((performance.now() - t0) / 1000).toFixed(1)}s`)
      }
      const tSolve = performance.now() - t0
      t0 = performance.now()
      s.step(0)
      const tCheck = performance.now() - t0
      t0 = performance.now()
      const bytes = s.tree().length
      const tTree = performance.now() - t0
      console.log(
        `${sp.name} build ${ms(tBuild)}ms solve ${ms(tSolve)}ms (1 expl check ${ms(tCheck)}ms) tree ${ms(tTree)}ms ${(bytes / 1e6).toFixed(1)}MB iters ${s.iterations} ` +
          `32-bit memory ${((s as unknown as { memoryBytes: number }).memoryBytes / 1e6).toFixed(0)}MB\n   ${curve.join(' ')}`,
      )
      s.free()
    }
  }, 1_800_000)
})
