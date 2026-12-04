import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../poker/cards'
import { handClass } from '../poker/range'
import { rangeAt, type PreflopNode } from './data'
import { buildFixture } from './fixture'
import { dealHand, gradeAnswer, listSpots, pickSpot, spotWeight } from './trainer'

const s = buildFixture()

describe('preflop trainer', () => {
  it('lists the standard spots', () => {
    const spots = listSpots(s)
    expect(spots.filter((x) => x.type === 'open').map((x) => x.hero)).toEqual(['UTG', 'HJ', 'CO', 'BTN', 'SB'])
    expect(spots.some((x) => x.type === 'vsOpen' && x.hero === 'BB' && x.villain === 'BTN')).toBe(true)
    expect(spots.some((x) => x.type === 'vs3bet' && x.hero === 'CO' && x.villain === 'BTN')).toBe(true)
    for (const sp of spots) expect(s.nodes[sp.key].actor).toBe(sp.hero)
  })

  it('deals hands from hero’s range and skips obvious folds', () => {
    const rng = mulberry32(3)
    const spots = listSpots(s)
    for (const sp of spots) {
      const reach = rangeAt(s, sp.key, sp.hero)
      for (let i = 0; i < 40; i++) {
        const h = dealHand(s, sp.key, rng)
        if (h === null) continue
        expect(reach[h]).toBeGreaterThan(0)
      }
    }
    // 72o under the gun is a fold surrounded by folds, so it is never dealt.
    const utg = spots.find((x) => x.type === 'open' && x.hero === 'UTG')!
    const seven2 = handClass('72o').index
    for (let i = 0; i < 300; i++) expect(dealHand(s, utg.key, rng)).not.toBe(seven2)
  })

  it('grades by frequency when no EVs are present', () => {
    const node = s.nodes['']
    const aa = handClass('AA').index
    const raise = node.actions.findIndex((a) => a.kind === 'raise')
    const fold = node.actions.findIndex((a) => a.kind === 'fold')
    expect(gradeAnswer(node, aa, raise)).toMatchObject({ grade: 'best', basis: 'frequency' })
    expect(gradeAnswer(node, aa, fold).grade).toBe('wrong')
  })

  it('grades by EV lost when per-action EVs are present', () => {
    const node: PreflopNode = {
      actor: 'BB',
      potBb: 4,
      toCallBb: 1.5,
      actions: [
        { id: 'F', kind: 'fold' },
        { id: 'C', kind: 'call' },
        { id: 'R10', kind: 'raise', toBb: 10 },
      ],
      strategy: Array.from({ length: 169 }, () => [0.1, 0.6, 0.3]),
      actionEv: Array.from({ length: 169 }, () => [0, 0.4, 0.38]),
    }
    expect(gradeAnswer(node, 0, 1).grade).toBe('best')
    // Raising loses 0.02bb: within the "correct" band even though it is the less common action.
    expect(gradeAnswer(node, 0, 2)).toMatchObject({ grade: 'correct', basis: 'ev' })
    expect(gradeAnswer(node, 0, 2).evLoss).toBeCloseTo(0.02)
    // Folding loses 0.4bb.
    expect(gradeAnswer(node, 0, 0).grade).toBe('mistake')
  })

  it('draws spots you miss more often', () => {
    expect(spotWeight({ recent: [0, 0, 0, 0] })).toBe(4)
    expect(spotWeight({ recent: [1, 1, 1, 1] })).toBe(1)
    const spots = listSpots(s).slice(0, 2)
    const rng = mulberry32(9)
    let hits = 0
    for (let i = 0; i < 2000; i++) if (pickSpot(spots, { [spots[0].key]: { recent: [0, 0, 0] } }, rng) === spots[0]) hits++
    // Weight 4 against 2 for an unseen spot: about two thirds.
    expect(hits / 2000).toBeGreaterThan(0.6)
    expect(hits / 2000).toBeLessThan(0.73)
  })
})
