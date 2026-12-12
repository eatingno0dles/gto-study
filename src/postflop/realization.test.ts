/// <reference types="node" />
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { decompress } from 'fzstd'
import { describe, expect, it } from 'vitest'
import { cardStr } from '../poker/cards'
import { decodeFile, handCount, type PfDecision, type PfFile } from './format'
import { followLine, prob, type PfState } from './game'
import { LIBRARY_BASE, PF_SPOTS, type PfIndex } from './load'
import type { HandRealization, RealizationSummary, TurnRealizationCase } from './realization'
import { comboIndex, decodeRiverTree, subgameInputs } from './river'
import { lineTo } from './sizing'
import { HAND_TYPES, handType, type HandType } from './summary'

// Equity realization for module 12. Rebuild with
//   UPDATE_REALIZATION=1 npx vitest run src/postflop/realization.test.ts   (needs `npm run wasm` first)

const OUT = resolve(process.cwd(), 'src/study/data/realization-summary.json')
const PKG = resolve(process.cwd(), 'engine/river-wasm/pkg')
const TURN_FLOPS = ['AsKh7d', 'Ks7h4d', 'Qs9h4d', 'Js7h5d', 'Ts6h3d', '9s8h3d', 'As8s2h', 'KsTh6h']
const r4 = (x: number) => Math.round(x * 10000) / 10000

/** The start of the turn on a line: replay its steps up to and including the turn card. */
function turnStart(f: PfFile, line: 'barrel' | 'checked'): PfState {
  const st = lineTo(f, line)
  const at = st.steps.findIndex((s) => s.kind === 'card')
  if (at < 0) throw new Error('no turn card on the line')
  return followLine(f, st.steps.slice(0, at + 1).map((x) => x.token))
}

function accumulate(items: { type: HandType; eq: number; ev: number; w: number }[]) {
  const byType = Object.fromEntries(HAND_TYPES.map((t) => [t, { w: 0, eq: 0, ev: 0 }])) as Record<HandType, { w: number; eq: number; ev: number }>
  const buckets = Array.from({ length: 10 }, () => ({ w: 0, eq: 0, ev: 0 }))
  let tot = 0
  for (const x of items) {
    const t = byType[x.type]
    t.w += x.w
    t.eq += x.w * x.eq
    t.ev += x.w * x.ev
    const b = buckets[Math.max(0, Math.min(9, Math.floor(x.eq * 10)))]
    b.w += x.w
    b.eq += x.w * x.eq
    b.ev += x.w * x.ev
    tot += x.w
  }
  const fin = (g: { w: number; eq: number; ev: number }): HandRealization => ({
    share: r4(g.w / tot),
    eq: r4(g.w ? g.eq / g.w : 0),
    ev: r4(g.w ? g.ev / g.w : 0),
  })
  return {
    byType: Object.fromEntries(HAND_TYPES.map((t) => [t, fin(byType[t])])) as Record<HandType, HandRealization>,
    byBucket: buckets.map(fin),
  }
}

describe.skipIf(!process.env.UPDATE_REALIZATION || !existsSync(resolve(PKG, 'river_wasm_bg.wasm')))('rebuild the realization summary', () => {
  it(
    'reads every library index and solves turns for per-hand realization',
    async () => {
      const out: RealizationSummary = { generatedAt: new Date().toISOString().slice(0, 10), spots: [], turns: [] }
      for (const sp of PF_SPOTS) {
        const index = (await (await fetch(`${LIBRARY_BASE}/${sp.id}/index.json`)).json()) as PfIndex
        const recs = index.flops as unknown as { flop: string; share: number; ev: [number, number]; equity: [number, number] }[]
        const pot = index.settings.pot
        out.spots.push({
          id: sp.id,
          label: index.spot.label,
          oop: index.spot.oop,
          ip: index.spot.ip,
          flops: recs.map((f) => ({
            flop: f.flop,
            share: f.share,
            eq: [r4(f.equity[0]), r4(f.equity[1])],
            ev: [r4(f.ev[0] / pot), r4(f.ev[1] / pot)],
          })),
        })
      }

      const mod = await import(/* @vite-ignore */ pathToFileURL(resolve(PKG, 'river_wasm.js')).href)
      await mod.default({ module_or_path: readFileSync(resolve(PKG, 'river_wasm_bg.wasm')) })
      const pre = JSON.parse(readFileSync(resolve(process.cwd(), 'public/data/preflop/6max-100bb-nl.json'), 'utf8'))
      const entry = pre.flops.find((x: { line: string }) => x.line === 'F/F/F/R2.5/F/C')
      const weights: [number[], number[]] = [entry.ranges.BB, entry.ranges.BTN]
      for (const flop of TURN_FLOPS) {
        const f = decodeFile(decompress(new Uint8Array(await (await fetch(`${LIBRARY_BASE}/srp-btn-bb/${flop}.bin.zst`)).arrayBuffer())))
        for (const line of ['barrel', 'checked'] as const) {
          const st = turnStart(f, line)
          const inp = subgameInputs(f, st, weights)
          const s = new mod.RiverSolver(inp.oop, inp.ip, inp.board, inp.pot, inp.stack, '66%', '3x', '75%', '3x', 1.5, 0.15, 0.1, 0.5)
          while (!s.converged && s.iterations < 400) s.step(10)
          const expl = s.exploitabilityPctPot as number
          const tree = s.tree() as Uint8Array
          const hands: [Uint16Array, Uint16Array] = [s.hands(0), s.hands(1)]
          s.free()
          const root = decodeRiverTree(tree, hands, f) as PfDecision
          const ci = root.actions.findIndex((a) => a.kind === 'check')
          const ipNode = root.children[ci] as PfDecision
          const board = Array.from(inp.board)
          const collect = (node: PfDecision, p: 0 | 1, w: Float32Array) => {
            const n = handCount(f, p)
            const k = node.actions.length
            const items: { type: HandType; eq: number; ev: number; w: number }[] = []
            for (let h = 0; h < n; h++) {
              const c = [f.hands[p][2 * h], f.hands[p][2 * h + 1]]
              const wt = w[comboIndex(c[0], c[1])]
              if (wt <= 0 || Number.isNaN(node.equity![h])) continue
              let ev = 0
              for (let a = 0; a < k; a++) ev += prob(node, n, a, h) * node.actionEv![a * n + h]
              items.push({ type: handType(c, board), eq: node.equity![h], ev: ev / inp.pot, w: wt })
            }
            return accumulate(items)
          }
          const bb = collect(root, 0, inp.oop)
          const btn = collect(ipNode, 1, inp.ip)
          const c: TurnRealizationCase = {
            line,
            flop,
            turn: cardStr(st.board[3]),
            potBb: inp.pot / 10,
            byType: [bb.byType, btn.byType],
            byBucket: [bb.byBucket, btn.byBucket],
            exploitabilityPctPot: Math.round(expl * 1000) / 1000,
          }
          out.turns.push(c)
          console.log(line, flop, c.turn, 'expl', c.exploitabilityPctPot, 'BB', HAND_TYPES.map((t) => `${t} ${(bb.byType[t].ev / bb.byType[t].eq).toFixed(2)}`).join(' '), '| BTN', HAND_TYPES.map((t) => `${t} ${(btn.byType[t].ev / btn.byType[t].eq).toFixed(2)}`).join(' '))
        }
      }
      writeFileSync(OUT, JSON.stringify(out) + '\n')
    },
    3_600_000,
  )
})

describe.skipIf(!!process.env.UPDATE_REALIZATION)('realization summary file', () => {
  it('covers every spot and the turn solves', () => {
    const s = JSON.parse(readFileSync(OUT, 'utf8')) as RealizationSummary
    expect(s.spots.map((x) => x.id)).toEqual(PF_SPOTS.map((x) => x.id))
    for (const sp of s.spots) for (const f of sp.flops) expect(f.ev[0] + f.ev[1]).toBeCloseTo(1, 2)
    expect(s.turns.length).toBe(TURN_FLOPS.length * 2)
    for (const t of s.turns) expect(t.exploitabilityPctPot).toBeLessThan(1)
  })
})
