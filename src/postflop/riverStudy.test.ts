/// <reference types="node" />
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { decompress } from 'fzstd'
import { describe, expect, it } from 'vitest'
import { cardStr } from '../poker/cards'
import { decodeFile, handCount, type PfDecision, type PfFile } from './format'
import { prob } from './game'
import { LIBRARY_BASE } from './load'
import { comboIndex, decodeRiverTree, subgameInputs } from './river'
import type { BlockerSplit, Buckets, RiverStudy, RiverStudyCase } from './riverStudy'
import { blank, lineTo } from './sizing'

// River solves for module 11. Rebuild with
//   UPDATE_RIVER=1 npx vitest run src/postflop/riverStudy.test.ts   (needs `npm run wasm` first)

const OUT = resolve(process.cwd(), 'src/study/data/river-summary.json')
const PKG = resolve(process.cwd(), 'engine/river-wasm/pkg')
const FLOPS = ['AsKh7d', 'AsJh3d', 'Ks7h4d', 'KsTh9d', 'Qs9h4d', 'Js7h5d', 'Ts6h3d', '9s8h3d', 'As8s2h', 'KsTh6h', 'Qs6h3s', '7s6h3d', 'Ks9h9d', 'Js9s4s']
const r3 = (x: number) => Math.round(x * 1000) / 1000

function buckets(items: { eq: number; w: number; act: number }[]): Buckets {
  const w = Array(10).fill(0)
  const a = Array(10).fill(0)
  let tot = 0
  for (const x of items) {
    const b = Math.max(0, Math.min(9, Math.floor(x.eq * 10)))
    w[b] += x.w
    a[b] += x.w * x.act
    tot += x.w
  }
  return { share: w.map((v) => r3(v / tot)), freq: a.map((v, i) => r3(w[i] ? v / w[i] : 0)) }
}

function thirds(items: { score: number; w: number; act: number }[]): BlockerSplit {
  const sorted = [...items].sort((x, y) => x.score - y.score)
  const tot = sorted.reduce((s, x) => s + x.w, 0)
  const acc = [0, 0, 0].map(() => ({ w: 0, a: 0, s: 0 }))
  let run = 0
  for (const x of sorted) {
    const k = Math.min(2, Math.floor((3 * (run + x.w / 2)) / tot))
    acc[k].w += x.w
    acc[k].a += x.w * x.act
    acc[k].s += x.w * x.score
    run += x.w
  }
  return {
    freq: acc.map((g) => r3(g.w ? g.a / g.w : 0)) as [number, number, number],
    score: acc.map((g) => r3(g.w ? (100 * g.s) / g.w : 0)) as [number, number, number],
  }
}

/** Share of a weighted range (over its hands) that shares a card with `cards`. */
function removed(cards: readonly number[], range: { cards: [number, number]; w: number }[], total: number): number {
  let s = 0
  for (const r of range) if (cards.includes(r.cards[0]) || cards.includes(r.cards[1])) s += r.w
  return total ? s / total : 0
}

describe.skipIf(!process.env.UPDATE_RIVER || !existsSync(resolve(PKG, 'river_wasm_bg.wasm')))('rebuild the river study', () => {
  it(
    'solves each river and measures thresholds and blockers',
    async () => {
      const mod = await import(/* @vite-ignore */ pathToFileURL(resolve(PKG, 'river_wasm.js')).href)
      await mod.default({ module_or_path: readFileSync(resolve(PKG, 'river_wasm_bg.wasm')) })
      const pre = JSON.parse(readFileSync(resolve(process.cwd(), 'public/data/preflop/6max-100bb-nl.json'), 'utf8'))
      const entry = pre.flops.find((x: { line: string }) => x.line === 'F/F/F/R2.5/F/C')
      const weights: [number[], number[]] = [entry.ranges.BB, entry.ranges.BTN]
      const out: RiverStudy = { generatedAt: new Date().toISOString().slice(0, 10), cases: [] }
      for (const flop of FLOPS) {
        const f: PfFile = decodeFile(decompress(new Uint8Array(await (await fetch(`${LIBRARY_BASE}/srp-btn-bb/${flop}.bin.zst`)).arrayBuffer())))
        for (const line of ['barrel', 'checked'] as const) {
          const st = lineTo(f, line)
          const riverCard = blank(
            Array.from({ length: 52 }, (_, c) => c),
            st.board,
          )
          const board = [...st.board, riverCard]
          const inp = subgameInputs(f, st, weights, board)
          const s = new mod.RiverSolver(inp.oop, inp.ip, inp.board, inp.pot, inp.stack, '', '', '75%', '3x', 1.5, 0.15, 0.1, 0.2)
          while (!s.converged && s.iterations < 2000) s.step(20)
          const expl = s.exploitabilityPctPot as number
          const tree = s.tree() as Uint8Array
          const hands: [Uint16Array, Uint16Array] = [s.hands(0), s.hands(1)]
          s.free()
          const root = decodeRiverTree(tree, hands, f) as PfDecision
          const n0 = handCount(f, 0)
          const n1 = handCount(f, 1)
          const cards = (p: 0 | 1, h: number): [number, number] => [f.hands[p][2 * h], f.hands[p][2 * h + 1]]
          const w0 = (h: number) => inp.oop[comboIndex(...cards(0, h))]
          const w1 = (h: number) => inp.ip[comboIndex(...cards(1, h))]
          const ci = root.actions.findIndex((a) => a.kind === 'check')
          const ipNode = root.children[ci] as PfDecision
          const betIdx = ipNode.actions.findIndex((a) => a.kind === 'bet')
          const betAmount = ipNode.actions[betIdx].amount
          const bbNode = ipNode.children[betIdx] as PfDecision
          const fold = bbNode.actions.findIndex((a) => a.kind === 'fold')

          // BTN after BB checks.
          const btnItems: { h: number; eq: number; w: number; bet: number }[] = []
          for (let h = 0; h < n1; h++) {
            const w = w1(h)
            if (w <= 0 || Number.isNaN(ipNode.equity![h])) continue
            const bet = ipNode.actions.reduce((a, x, i) => a + (x.kind === 'bet' || x.kind === 'allin' ? prob(ipNode, n1, i, h) : 0), 0)
            btnItems.push({ h, eq: ipNode.equity![h], w, bet })
          }
          // BB's checking range, split by what it does facing the bet.
          const bbItems: { h: number; eq: number; w: number; cont: number; fold: number }[] = []
          for (let h = 0; h < n0; h++) {
            const w = w0(h) * prob(root, n0, ci, h)
            if (w <= 0 || Number.isNaN(bbNode.equity![h])) continue
            const fp = prob(bbNode, n0, fold, h)
            bbItems.push({ h, eq: bbNode.equity![h], w, cont: 1 - fp, fold: fp })
          }
          const bbCall = bbItems.map((x) => ({ cards: cards(0, x.h), w: x.w * x.cont }))
          const bbFoldR = bbItems.map((x) => ({ cards: cards(0, x.h), w: x.w * x.fold }))
          const callTot = bbCall.reduce((a, x) => a + x.w, 0)
          const foldTot = bbFoldR.reduce((a, x) => a + x.w, 0)
          const btnValue = btnItems.filter((x) => x.eq >= 0.5).map((x) => ({ cards: cards(1, x.h), w: x.w * x.bet }))
          const btnBluff = btnItems.filter((x) => x.eq < 0.5).map((x) => ({ cards: cards(1, x.h), w: x.w * x.bet }))
          const valueTot = btnValue.reduce((a, x) => a + x.w, 0)
          const bluffTot = btnBluff.reduce((a, x) => a + x.w, 0)

          const btnW = btnItems.reduce((a, x) => a + x.w, 0)
          const bbW = bbItems.reduce((a, x) => a + x.w, 0)
          const c: RiverStudyCase = {
            line,
            flop,
            turn: cardStr(st.board[3]),
            river: cardStr(riverCard),
            potBb: inp.pot / 10,
            bet: r3(btnItems.reduce((a, x) => a + x.w * x.bet, 0) / btnW),
            bbFold: r3(bbItems.reduce((a, x) => a + x.w * x.fold, 0) / bbW),
            betPct: Math.round((100 * betAmount) / inp.pot),
            mdf: r3(inp.pot / (inp.pot + betAmount)),
            bluffShare: r3(bluffTot / (bluffTot + valueTot)),
            btn: buckets(btnItems.map((x) => ({ eq: x.eq, w: x.w, act: x.bet }))),
            bb: buckets(bbItems.map((x) => ({ eq: x.eq, w: x.w, act: x.cont }))),
            bluffBlockers: thirds(
              btnItems
                .filter((x) => x.eq < 0.15)
                .map((x) => ({ w: x.w, act: x.bet, score: removed(cards(1, x.h), bbCall, callTot) - removed(cards(1, x.h), bbFoldR, foldTot) })),
            ),
            catchBlockers: thirds(
              bbItems
                .filter((x) => x.eq >= 0.2 && x.eq <= 0.8)
                .map((x) => ({ w: x.w, act: x.cont, score: removed(cards(0, x.h), btnValue, valueTot) - removed(cards(0, x.h), btnBluff, bluffTot) })),
            ),
            exploitabilityPctPot: r3(expl),
          }
          out.cases.push(c)
          console.log(line, flop, c.turn, c.river, 'bet', c.bet, 'fold', c.bbFold, 'mdf', c.mdf, 'bluffs', c.bluffShare, 'bluff blockers', c.bluffBlockers.freq, 'catch blockers', c.catchBlockers.freq)
        }
      }
      writeFileSync(OUT, JSON.stringify(out) + '\n')
    },
    3_600_000,
  )
})

describe.skipIf(!!process.env.UPDATE_RIVER)('river study file', () => {
  it('has both lines for every flop, with buckets that add up', () => {
    const s = JSON.parse(readFileSync(OUT, 'utf8')) as RiverStudy
    expect(s.cases.length).toBe(FLOPS.length * 2)
    for (const c of s.cases) {
      expect(c.btn.share.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 2)
      expect(c.bb.share.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 2)
      expect(c.exploitabilityPctPot).toBeLessThan(0.5)
    }
  })
})
