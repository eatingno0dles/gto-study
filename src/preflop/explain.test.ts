/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../poker/cards'
import { HAND_CLASSES, classCombos } from '../poker/range'
import { spotKey, type PreflopSolution } from './data'
import { explain } from './explain'
import { dealHand, listSpots } from './trainer'

const sol = JSON.parse(readFileSync('public/data/preflop/6max-100bb-nl.json', 'utf8')) as PreflopSolution

describe('trainer explanations', () => {
  it('explains A4s going all-in from the SB against a BTN 4-bet', () => {
    const key = spotKey(sol, 'vs4bet', 'SB', 'BTN')!
    const h = HAND_CLASSES.findIndex((c) => c.name === 'A4s')
    const e = explain(sol, key, h, classCombos(HAND_CLASSES[h])[0])
    if (process.env.SHOW) console.log(JSON.stringify(e, null, 1))
    expect(sol.nodes[key].actions[e.bestIndex].kind).toBe('allin')
    const shove = e.actions[e.bestIndex]
    expect(shove.allFold).toBeGreaterThan(0.3)
    expect(shove.equityWhenCalled).toBeGreaterThan(0.15)
    expect(shove.equityWhenCalled).toBeLessThan(0.45)
    expect(e.blockers?.after).toBeLessThan(e.blockers!.before)
    expect(e.points.length).toBeGreaterThanOrEqual(3)
  })

  it('produces an explanation for any dealt question', () => {
    const rng = mulberry32(5)
    const spots = listSpots(sol)
    for (let i = 0; i < 150; i++) {
      const spot = spots[Math.floor(rng() * spots.length)]
      const h = dealHand(sol, spot.key, rng, true)
      if (h === null) continue
      const e = explain(sol, spot.key, h, classCombos(HAND_CLASSES[h])[0])
      expect(e.points.length, spot.key).toBeGreaterThan(0)
      for (const p of e.points) expect(p).not.toMatch(/NaN|undefined/)
    }
  })
})
