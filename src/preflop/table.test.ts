/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { tableState, type PreflopSolution } from './data'
import { buildFixture } from './fixture'

const load = (id: string) =>
  JSON.parse(readFileSync(resolve(process.cwd(), `public/data/preflop/${id}.json`), 'utf8')) as PreflopSolution

describe('table view', () => {
  for (const [name, sol] of [
    ['fixture', buildFixture()],
    ['no-rake solution', load('6max-100bb-nl')],
    ['raked solution', load('6max-100bb-rake')],
  ] as const) {
    it(`${name}: the chips in front of the players add up to the pot at every node`, () => {
      for (const [key, node] of Object.entries(sol.nodes)) {
        const t = tableState(sol, key)
        expect(t.potBb, key).toBeCloseTo(node.potBb, 6)
        const me = t.seats.find((x) => x.player === node.actor)!
        const top = Math.max(...t.seats.map((x) => x.investedBb))
        expect(top - me.investedBb, `${key} to call`).toBeCloseTo(node.toCallBb, 6)
        expect(me.folded).toBe(false)
        for (const st of t.seats) expect(st.stackBb).toBeGreaterThanOrEqual(-1e-9)
      }
    })
  }

  it('marks folds and the opener', () => {
    const sol = load('6max-100bb-nl')
    const t = tableState(sol, 'F/F/F/R2.5')
    expect(t.seats.filter((x) => x.folded).map((x) => x.player)).toEqual(['UTG', 'HJ', 'CO'])
    const btn = t.seats.find((x) => x.player === 'BTN')!
    expect(btn.investedBb).toBe(2.5)
    expect(btn.stackBb).toBe(97.5)
    expect(btn.last?.action.kind).toBe('raise')
    expect(t.potBb).toBe(4)
  })
})
