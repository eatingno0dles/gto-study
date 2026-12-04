import { describe, expect, it } from 'vitest'
import { handClass } from '../poker/range'
import {
  actionTotals,
  childKey,
  foldUntil,
  outcomeOf,
  rangeAt,
  rangeCombos,
  spotKey,
  stepsOf,
  validateSolution,
} from './data'
import { buildFixture } from './fixture'

const s = buildFixture()

describe('preflop data helpers', () => {
  it('builds a valid fixture', () => {
    expect(validateSolution(s)).toEqual([])
    expect(Object.keys(s.nodes).length).toBeGreaterThan(20)
    for (const [key, node] of Object.entries(s.nodes)) {
      for (const row of node.strategy) {
        expect(row.length).toBe(node.actions.length)
        expect(row.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6)
      }
      if (key) expect(s.nodes[key.split('/').slice(0, -1).join('/')]).toBeDefined()
    }
  })

  it('finds standard spots by folding uninvolved players', () => {
    expect(spotKey(s, 'open', 'UTG')).toBe('')
    expect(spotKey(s, 'open', 'BTN')).toBe('F/F/F')
    expect(spotKey(s, 'vsOpen', 'BB', 'BTN')).toBe('F/F/F/R2.5/F')
    expect(s.nodes[spotKey(s, 'vsOpen', 'BB', 'BTN')!].actor).toBe('BB')
    const vs3 = spotKey(s, 'vs3bet', 'CO', 'BTN')!
    expect(s.nodes[vs3].actor).toBe('CO')
    expect(vs3).toBe('F/F/R2.5/R7.5/F/F')
    expect(spotKey(s, 'vsOpen', 'UTG', 'BTN')).toBeNull()
    expect(foldUntil(s, '', 'SB')).toBe('F/F/F/F')
  })

  it('tracks each player’s range along a line', () => {
    const key = spotKey(s, 'vsOpen', 'BB', 'BTN')!
    const btn = rangeAt(s, key, 'BTN')
    const bb = rangeAt(s, key, 'BB')
    // The BTN range is its opening range; the BB has not acted yet.
    expect(rangeCombos(btn) / 1326).toBeGreaterThan(0.4)
    expect(rangeCombos(btn) / 1326).toBeLessThan(0.5)
    expect(rangeCombos(bb)).toBeCloseTo(1326)
    expect(btn[handClass('AA').index]).toBe(1)
    expect(btn[handClass('72o').index]).toBe(0)
  })

  it('summarises action frequencies over the range', () => {
    const t = actionTotals(s, spotKey(s, 'open', 'UTG')!)
    expect(t.combos).toBeCloseTo(1326)
    expect(t.freq[1]).toBeGreaterThan(0.12)
    expect(t.freq[1]).toBeLessThan(0.18)
    expect(t.freq[0] + t.freq[1]).toBeCloseTo(1)
  })

  it('describes what an action leads to', () => {
    const key = spotKey(s, 'vsOpen', 'BB', 'BTN')!
    expect(outcomeOf(s, key, 'C').kind).toBe('flop')
    const flop = outcomeOf(s, key, 'C')
    if (flop.kind === 'flop') {
      expect(flop.flop.oop).toBe('BB')
      expect(flop.flop.ip).toBe('BTN')
      expect(flop.flop.potBb).toBeCloseTo(5.5)
    }
    expect(outcomeOf(s, key, 'F').kind).toBe('end')
    expect(stepsOf(s, childKey(key, 'C')).map((x) => `${x.node.actor}:${x.action.id}`)).toEqual([
      'UTG:F',
      'HJ:F',
      'CO:F',
      'BTN:R2.5',
      'SB:F',
      'BB:C',
    ])
  })
})
