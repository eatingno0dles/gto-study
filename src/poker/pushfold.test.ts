/// <reference types="node" />
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { mulberry32 } from './cards'
import { evaluate } from './evaluator'
import { decodeEquity, decodeFreq, encodeEquity, encodeFreq, equityVsRange, solvePushFold, type PushFoldSummary } from './pushfold'
import { HAND_CLASSES, classCombos, handClass } from './range'

// Preflop all-in equities and push/fold for module 14. Rebuild with
//   UPDATE_PUSHFOLD=1 npx vitest run src/poker/pushfold.test.ts

const OUT = resolve(process.cwd(), 'src/study/data/pushfold-summary.json')
const SAMPLES = Number(process.env.PF_SAMPLES ?? 6000)
const STACKS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 25]

describe.skipIf(!process.env.UPDATE_PUSHFOLD)('rebuild the push/fold data', () => {
  it(
    'estimates every class matchup and solves each stack',
    () => {
      const rng = mulberry32(2026)
      const combos = HAND_CLASSES.map((h) => classCombos(h))
      const eq = new Float64Array(169 * 169)
      const deck = new Uint8Array(52)
      const seven = [0, 0, 0, 0, 0, 0, 0]
      const t0 = Date.now()
      for (let i = 0; i < 169; i++) {
        eq[i * 169 + i] = 0.5
        for (let j = i + 1; j < 169; j++) {
          let score = 0
          let n = 0
          while (n < SAMPLES) {
            const a = combos[i][Math.floor(rng() * combos[i].length)]
            const b = combos[j][Math.floor(rng() * combos[j].length)]
            if (a[0] === b[0] || a[0] === b[1] || a[1] === b[0] || a[1] === b[1]) continue
            // Deal five board cards from the 48 left (partial shuffle).
            let m = 0
            for (let c = 0; c < 52; c++) if (c !== a[0] && c !== a[1] && c !== b[0] && c !== b[1]) deck[m++] = c
            for (let k = 0; k < 5; k++) {
              const r = k + Math.floor(rng() * (m - k))
              const tmp = deck[k]
              deck[k] = deck[r]
              deck[r] = tmp
              seven[k] = deck[k]
            }
            seven[5] = a[0]
            seven[6] = a[1]
            const sa = evaluate(seven)
            seven[5] = b[0]
            seven[6] = b[1]
            const sb = evaluate(seven)
            score += sa > sb ? 1 : sa === sb ? 0.5 : 0
            n++
          }
          eq[i * 169 + j] = score / n
          eq[j * 169 + i] = 1 - score / n
        }
        if (i % 20 === 0) console.log('class', i, HAND_CLASSES[i].name, `${((Date.now() - t0) / 1000).toFixed(0)}s`)
      }
      const table = decodeEquity(encodeEquity(eq))
      const out: PushFoldSummary = { generatedAt: new Date().toISOString().slice(0, 10), samples: SAMPLES, equity: encodeEquity(eq), stacks: [] }
      for (const bb of STACKS) {
        const { push, call } = solvePushFold(bb, table)
        out.stacks.push({ bb, push: encodeFreq(push), call: encodeFreq(call) })
        const share = (f: Float64Array) => HAND_CLASSES.reduce((s, h) => s + f[h.index] * (h.kind === 'pair' ? 6 : h.kind === 'suited' ? 4 : 12), 0) / 1326
        console.log(bb, 'bb: push', (100 * share(push)).toFixed(1), '% call', (100 * share(call)).toFixed(1), '%')
      }
      writeFileSync(OUT, JSON.stringify(out) + '\n')
    },
    3_600_000,
  )
})

describe.skipIf(!!process.env.UPDATE_PUSHFOLD || !existsSync(OUT))('push/fold data', () => {
  const load = () => JSON.parse(readFileSync(OUT, 'utf8')) as PushFoldSummary
  const at = (a: string, b: string) => decodeEquity(load().equity)[handClass(a).index * 169 + handClass(b).index]

  it('has equities close to well-known matchups', () => {
    expect(at('AA', 'KK')).toBeCloseTo(0.82, 1)
    expect(at('AKo', 'QQ')).toBeCloseTo(0.43, 1)
    expect(at('22', 'AKo')).toBeCloseTo(0.52, 1)
    expect(at('AKs', '72o')).toBeGreaterThan(0.65)
    expect(at('KK', 'AA') + at('AA', 'KK')).toBeCloseTo(1, 3)
    const all = Array(169).fill(1)
    expect(equityVsRange(handClass('AA').index, all, decodeEquity(load().equity))).toBeCloseTo(0.85, 1)
  })

  it('shoves wider when shallower and always shoves aces', () => {
    const s = load()
    const share = (f: number[]) => HAND_CLASSES.reduce((a, h) => a + f[h.index] * (h.kind === 'pair' ? 6 : h.kind === 'suited' ? 4 : 12), 0) / 1326
    const p = s.stacks.map((x) => share(decodeFreq(x.push)))
    for (let i = 1; i < p.length; i++) expect(p[i]).toBeLessThanOrEqual(p[i - 1] + 0.02)
    for (const x of s.stacks) expect(decodeFreq(x.push)[handClass('AA').index]).toBe(1)
    // Known heads-up push/fold results: about half of hands shove at 10bb and nearly all at 2bb.
    const ten = s.stacks.find((x) => x.bb === 10)!
    expect(share(decodeFreq(ten.push))).toBeGreaterThan(0.45)
    expect(share(decodeFreq(ten.push))).toBeLessThan(0.65)
  })
})
