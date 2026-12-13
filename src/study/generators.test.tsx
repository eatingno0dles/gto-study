import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../poker/cards'
import { buildQuiz } from '../quiz/types'
import { MODULES } from './curriculum'

// Every gate question is generated, so each generator is exercised many times with a
// seeded generator to catch bad numbers, broken choice indices and duplicate options.

const ready = MODULES.filter((m) => m.gate)

describe('study modules', () => {
  it('has lessons and gates for modules 0 to 12', () => {
    expect(ready.map((m) => m.id)).toEqual(['m0', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9', 'm10', 'm11', 'm12', 'm13', 'm14'])
    for (const m of ready) expect(m.Lesson).toBeTypeOf('function')
  })

  for (const m of ready) {
    it(`${m.id}: every generated question is well formed`, () => {
      const rng = mulberry32(1234 + m.number)
      const unique = [...new Set(m.gate!)]
      for (const gen of unique) {
        for (let i = 0; i < 250; i++) {
          const q = gen(rng)
          expect(q.id).toMatch(new RegExp(`^${m.id}-`))
          expect(q.prompt).toBeTruthy()
          expect(q.explain).toBeTruthy()
          const a = q.answer
          if (a.kind === 'number') {
            expect(Number.isFinite(a.value), `${q.id} value`).toBe(true)
            expect(a.tolerance).toBeGreaterThanOrEqual(0)
          } else if (a.kind === 'choice') {
            expect(a.options.length).toBeGreaterThanOrEqual(2)
            expect(a.correct).toBeGreaterThanOrEqual(0)
            expect(a.correct).toBeLessThan(a.options.length)
            const texts = a.options.filter((o) => typeof o === 'string')
            expect(new Set(texts).size, `${q.id} duplicate options`).toBe(texts.length)
          } else {
            expect(typeof a.correct).toBe('boolean')
          }
        }
      }
    })

    it(`${m.id}: a gate quiz has ten questions`, () => {
      expect(buildQuiz(m.gate!, 10, mulberry32(7)).length).toBe(10)
    })
  }
})
