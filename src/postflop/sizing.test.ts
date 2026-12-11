/// <reference types="node" />
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { decompress } from 'fzstd'
import { describe, expect, it } from 'vitest'
import { cardStr, rankOf, suitOf } from '../poker/cards'
import { decodeFile, handCount, type PfDecision, type PfFile } from './format'
import { advance, initialState, prob, type PfState } from './game'
import { LIBRARY_BASE } from './load'
import { comboIndex, decodeRiverTree, subgameInputs } from './river'
import type { MenuResult, SizingSummary } from './sizing'
import { HAND_TYPES, handType, type HandType } from './summary'

// River sizing experiments for module 9: real BTN vs BB ranges reach a river along two lines, and
// the river is solved with different bet-size menus. Rebuild with
//   UPDATE_SIZING=1 npx vitest run src/postflop/sizing.test.ts   (needs `npm run wasm` first)

const OUT = resolve(process.cwd(), 'src/study/data/sizing-summary.json')
const PKG = resolve(process.cwd(), 'engine/river-wasm/pkg')

const MENUS = ['33%', '75%', '150%', '33%, 75%, 150%']
const FLOPS = ['AsKh7d', 'Ks7h4d', 'Qs9h4d', 'Ts6h3d', '9s8h3d', 'As8s2h', 'KsTh6h', '7s6h3d']

/** A blank card: low, of a suit that makes no flush draw worse, not on the board. */
function blank(cards: number[], board: number[]): number {
  const suitCount = (s: number) => board.filter((c) => suitOf(c) === s).length
  const ok = cards.filter((c) => !board.includes(c) && !board.some((b) => rankOf(b) === rankOf(c)) && rankOf(c) <= 4)
  ok.sort((a, b) => suitCount(suitOf(a)) - suitCount(suitOf(b)) || rankOf(a) - rankOf(b))
  return ok[0] ?? cards.find((c) => !board.includes(c))!
}

function act(f: PfFile, st: PfState, pick: (kind: string, amount: number) => boolean): PfState {
  if (st.node.tag !== 0) throw new Error('not a decision')
  const i = st.node.actions.findIndex((a) => pick(a.kind, a.amount))
  if (i < 0) throw new Error('action missing')
  return advance(f, st, { action: i })!
}
function deal(f: PfFile, st: PfState): PfState {
  if (st.node.tag !== 1) throw new Error('not a deal')
  return advance(f, st, { card: blank(st.node.cards, st.board) })!
}

function lineTo(f: PfFile, line: 'barrel' | 'checked'): PfState {
  let st = initialState(f)
  const check = (k: string) => k === 'check'
  const call = (k: string) => k === 'call'
  const smallestBet = (s: PfState) => {
    const n = s.node as PfDecision
    const m = Math.min(...n.actions.filter((a) => a.kind === 'bet').map((a) => a.amount))
    return (k: string, a: number) => k === 'bet' && a === m
  }
  st = act(f, st, check)
  st = line === 'barrel' ? act(f, act(f, st, smallestBet(st)), call) : act(f, st, check)
  st = deal(f, st)
  st = act(f, st, check)
  st = line === 'barrel' ? act(f, act(f, st, smallestBet(st)), call) : act(f, st, check)
  return st
}

const r3 = (x: number) => Math.round(x * 1000) / 1000

describe.skipIf(!process.env.UPDATE_SIZING || !existsSync(resolve(PKG, 'river_wasm_bg.wasm')))('rebuild the sizing summary', () => {
  it(
    'solves each river with each size menu',
    async () => {
      const mod = await import(/* @vite-ignore */ pathToFileURL(resolve(PKG, 'river_wasm.js')).href)
      await mod.default({ module_or_path: readFileSync(resolve(PKG, 'river_wasm_bg.wasm')) })
      const pre = JSON.parse(readFileSync(resolve(process.cwd(), 'public/data/preflop/6max-100bb-nl.json'), 'utf8'))
      const entry = pre.flops.find((x: { line: string }) => x.line === 'F/F/F/R2.5/F/C')
      const weights: [number[], number[]] = [entry.ranges.BB, entry.ranges.BTN]
      const out: SizingSummary = { generatedAt: new Date().toISOString().slice(0, 10), menus: MENUS, cases: [] }
      for (const flop of FLOPS) {
        const f = decodeFile(decompress(new Uint8Array(await (await fetch(`${LIBRARY_BASE}/srp-btn-bb/${flop}.bin.zst`)).arrayBuffer())))
        for (const line of ['barrel', 'checked'] as const) {
          const st = lineTo(f, line)
          if (st.node.tag !== 2) throw new Error('expected a river deal')
          const riverCard = blank(
            Array.from({ length: 52 }, (_, c) => c),
            st.board,
          )
          const inp = subgameInputs(f, st, weights, [...st.board, riverCard])
          const menus: MenuResult[] = []
          for (const menu of MENUS) {
            const one = mod.solve_spot_weights(inp.oop, inp.ip, inp.board, inp.pot, inp.stack, '', '', '', '', menu, '3x', 0.2, 2000, false)
            const ev = Array.from(one.ev as Float32Array).map((x) => r3(x / 10)) as [number, number]
            const expl = one.exploitabilityPctPot as number
            one.free()
            const s = new mod.RiverSolver(inp.oop, inp.ip, inp.board, inp.pot, inp.stack, '', '', menu, '3x', 1.5, 0.15, 0.1, 0.2)
            while (!s.converged && s.iterations < 2000) s.step(20)
            const tree = s.tree() as Uint8Array
            const hands: [Uint16Array, Uint16Array] = [s.hands(0), s.hands(1)]
            s.free()
            const root = decodeRiverTree(tree, hands, f) as PfDecision
            const n0 = handCount(f, 0)
            const n1 = handCount(f, 1)
            const ci = root.actions.findIndex((a) => a.kind === 'check')
            // Range shares use the river weights the solve started from.
            const w0 = (h: number) => inp.oop[comboIndex(f.hands[0][2 * h], f.hands[0][2 * h + 1])]
            const w1 = (h: number) => inp.ip[comboIndex(f.hands[1][2 * h], f.hands[1][2 * h + 1])]
            let t0 = 0
            let c0 = 0
            for (let h = 0; h < n0; h++) {
              t0 += w0(h)
              c0 += w0(h) * prob(root, n0, ci, h)
            }
            const ipNode = root.children[ci] as PfDecision
            const board = Array.from(inp.board)
            const k = ipNode.actions.length
            const freq = new Float64Array(k)
            const types = Object.fromEntries(HAND_TYPES.map((t) => [t, { w: 0, f: new Float64Array(k) }])) as Record<HandType, { w: number; f: Float64Array }>
            let t1 = 0
            for (let h = 0; h < n1; h++) {
              const w = w1(h)
              if (w <= 0) continue
              const cards = [f.hands[1][2 * h], f.hands[1][2 * h + 1]]
              const ty = types[handType(cards, board)]
              t1 += w
              ty.w += w
              for (let a = 0; a < k; a++) {
                const x = w * prob(ipNode, n1, a, h)
                freq[a] += x
                ty.f[a] += x
              }
            }
            const potNow = inp.pot
            menus.push({
              menu,
              ev,
              oopCheck: r3(c0 / t0),
              ip: {
                actions: ipNode.actions.map((a) => (a.kind === 'bet' ? `bet ${Math.round((100 * a.amount) / potNow)}` : a.kind)),
                freq: Array.from(freq, (x) => r3(x / t1)),
                byType: Object.fromEntries(
                  HAND_TYPES.map((t) => [t, { share: r3(types[t].w / t1), freq: Array.from(types[t].f, (x) => r3(types[t].w ? x / types[t].w : 0)) }]),
                ) as MenuResult['ip']['byType'],
              },
              exploitabilityPctPot: r3(expl),
            })
          }
          out.cases.push({
            line,
            flop,
            turn: cardStr(st.board[3]),
            river: cardStr(riverCard),
            potBb: inp.pot / 10,
            stackBb: inp.stack / 10,
            menus,
          })
          console.log(line, flop, st.board.map(cardStr).join(''), cardStr(riverCard), menus.map((m) => `${m.menu}: BTN ${m.ev[1]}`).join(' | '))
        }
      }
      writeFileSync(OUT, JSON.stringify(out) + '\n')
    },
    3_600_000,
  )
})

describe.skipIf(!!process.env.UPDATE_SIZING)('sizing summary file', () => {
  it('has every case and menu, with frequencies that add up', () => {
    const s = JSON.parse(readFileSync(OUT, 'utf8')) as SizingSummary
    expect(s.cases.length).toBe(FLOPS.length * 2)
    for (const c of s.cases) {
      expect(c.menus.map((m) => m.menu)).toEqual(MENUS)
      for (const m of c.menus) {
        expect(m.ip.freq.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 2)
        expect(m.exploitabilityPctPot).toBeLessThan(0.5)
      }
    }
  })
})
