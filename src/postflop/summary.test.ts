/// <reference types="node" />
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { decompress } from 'fzstd'
import { describe, expect, it } from 'vitest'
import { parseCards } from '../poker/cards'
import { decodeFile } from './format'
import { LIBRARY_BASE, PF_SPOTS, type PfIndex } from './load'
import { HAND_TYPES, handType, summariseFlop, type PostflopSummary } from './summary'

// The course's postflop numbers come from src/study/data/postflop-summary.json. Rebuilding it
// downloads every solved flop (about 650 MB): UPDATE_PF_SUMMARY=1 npx vitest run src/postflop/summary.test.ts

const OUT = resolve(process.cwd(), 'src/study/data/postflop-summary.json')

describe('hand types', () => {
  const t = (hole: string, board: string) => handType(parseCards(hole), parseCards(board))
  it('sorts hands into the course’s five groups', () => {
    expect(t('7c7d', 'Ks7h2d')).toBe('strong')
    expect(t('Kc2c', 'Ks7h2d')).toBe('strong')
    expect(t('AcKd', 'Ks7h2d')).toBe('top')
    expect(t('AcAd', 'Ks7h2d')).toBe('top')
    expect(t('8c7c', 'Ks7h2d')).toBe('pair')
    expect(t('AhQh', 'Kh7h2d')).toBe('draw')
    expect(t('AcQd', 'Ks7h2d')).toBe('air')
    // Trips using the board's pair are strong; the board's pair alone is not a hand of your own.
    expect(t('Ac7d', 'Ks7h7d')).toBe('strong')
    expect(t('Ac9d', 'KsKh2d')).toBe('air')
    expect(t('AcAd', '7s7h2d')).toBe('top')
    expect(t('Kc9d', 'Ks7h7d')).toBe('top')
    expect(t('Ac2d', '7s7h2d')).toBe('pair')
    expect(t('AcQd', '7s7h7d')).toBe('air')
    expect(t('8c8d', '7s7h7d')).toBe('strong')
  })
})

describe.skipIf(!!process.env.UPDATE_PF_SUMMARY)('postflop summary file', () => {
  it('covers every spot and flop with consistent frequencies', () => {
    const s = JSON.parse(readFileSync(OUT, 'utf8')) as PostflopSummary
    expect(s.spots.map((x) => x.id).sort()).toEqual(PF_SPOTS.map((x) => x.id).sort())
    for (const spot of s.spots) {
      expect(spot.flops.length).toBe(80)
      for (const f of spot.flops) {
        for (const node of [f.oop, f.ipVsCheck, f.oopVsBet]) {
          if (!node) continue
          expect(node.freq.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 2)
          const share = HAND_TYPES.reduce((a, t) => a + node.byType[t].share, 0)
          expect(share).toBeCloseTo(1, 2)
        }
      }
    }
  })
})

describe.skipIf(!process.env.UPDATE_PF_SUMMARY)('rebuild the postflop summary', () => {
  it(
    'downloads every flop and writes the summary',
    async () => {
      const pre = JSON.parse(readFileSync(resolve(process.cwd(), 'public/data/preflop/6max-100bb-nl.json'), 'utf8'))
      const out: PostflopSummary = { generatedAt: new Date().toISOString().slice(0, 10), spots: [] }
      for (const sp of PF_SPOTS) {
        const index = (await (await fetch(`${LIBRARY_BASE}/${sp.id}/index.json`)).json()) as PfIndex & {
          flops: { equity: [number, number] }[]
        }
        const entry = pre.flops.find((x: { line: string }) => x.line === index.spot.line)
        const weights: [number[], number[]] = [entry.ranges[index.spot.oop], entry.ranges[index.spot.ip]]
        const flops = []
        for (let i = 0; i < index.flops.length; i += 6) {
          const batch = index.flops.slice(i, i + 6)
          flops.push(
            ...(await Promise.all(
              batch.map(async (r) => {
                const buf = new Uint8Array(await (await fetch(`${LIBRARY_BASE}/${sp.id}/${r.file}`)).arrayBuffer())
                const f = decodeFile(decompress(buf))
                const eq = (r as unknown as { equity: [number, number] }).equity
                return summariseFlop(f, weights, { flop: r.flop, stratum: r.stratum, share: r.share, equity: eq })
              }),
            )),
          )
        }
        out.spots.push({ id: sp.id, label: index.spot.label, oop: index.spot.oop, ip: index.spot.ip, potBb: index.spot.potBb, flops })
        console.log(`${sp.id}: ${flops.length} flops`)
      }
      writeFileSync(OUT, JSON.stringify(out) + '\n')
    },
    3_600_000,
  )
})
