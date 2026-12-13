import { describe, expect, it } from 'vitest'
import { icm, icmRequiredEquity } from './icm'

describe('ICM', () => {
  it('pays chip share when only first place pays', () => {
    expect(icm([30, 70], [1])).toEqual([0.3, 0.7])
  })

  it('matches a worked three-player example and hands out every prize', () => {
    const e = icm([50, 30, 20], [0.5, 0.3, 0.2])
    // 1st 50%; 2nd 0.3×50/70 + 0.2×50/80; 3rd the rest.
    const second = 0.3 * (50 / 70) + 0.2 * (50 / 80)
    expect(e[0]).toBeCloseTo(0.5 * 0.5 + 0.3 * second + 0.2 * (1 - 0.5 - second), 10)
    expect(e.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10)
    // Equal stacks share equally.
    icm([10, 10, 10, 10], [50, 30, 20]).forEach((x) => expect(x).toBeCloseTo(25, 10))
  })

  it('values the chips you could lose more than the chips you could win', () => {
    const pay = [50, 30, 20]
    const req = icmRequiredEquity(0, { win: [40, 0, 30, 30], lose: [0, 40, 30, 30], fold: [20, 20, 30, 30] }, pay)
    // Chip EV would need 50%: a coin flip for the whole stack.
    expect(req).toBeGreaterThan(0.55)
    // Busted players get nothing once the paid places are taken.
    expect(icm([0, 40, 30, 30], pay)[0]).toBe(0)
  })
})
