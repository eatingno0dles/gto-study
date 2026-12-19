import { describe, expect, it } from 'vitest'
import { parseCards } from '../poker/cards'
import { HAND_CLASSES } from '../poker/range'
import type { PfDecision, PfFile } from './format'
import { classEv, classOf, initialState } from './game'

// Flop AsKh7d. OOP holds QsQh, QdQc (both "QQ") and 2c2d ("22"); IP is irrelevant here.
const [As, Kh, d7] = parseCards('AsKh7d')
const [Qs, Qh, Qd, Qc, c2, d2, Ac, Kc] = parseCards('QsQhQdQc2c2dAcKc')
const pair = (a: number, b: number) => [Math.min(a, b), Math.max(a, b)]

function file(actionEv?: Float32Array): PfFile {
  // Check / bet. QsQh: always check; QdQc: half and half; 2c2d: always bet. Strategy is /255.
  const root: PfDecision = {
    tag: 0,
    player: 0,
    actions: [
      { kind: 'check', amount: 0 },
      { kind: 'bet', amount: 18 },
    ],
    strategy: Uint8Array.from([255, 128, 0, 0, 127, 255]),
    actionEv,
    children: [{ tag: 3 }, { tag: 3 }],
  }
  return {
    version: 1,
    flop: [As, Kh, d7],
    pot: 55,
    stack: 975,
    hands: [Uint8Array.from([...pair(Qs, Qh), ...pair(Qd, Qc), ...pair(c2, d2)]), Uint8Array.from(pair(Ac, Kc))],
    root,
  }
}

const QQ = classOf(Qs, Qh)
const twos = classOf(c2, d2)
const weights = HAND_CLASSES.map(() => 1)

describe('classEv', () => {
  it('is null without EVs', () => {
    const f = file()
    expect(classEv(f, initialState(f), weights)).toBeNull()
  })

  it('averages each combo’s strategy-weighted EV over the class', () => {
    // Action-major: check EVs for the three hands, then bet EVs.
    const f = file(Float32Array.from([20, 30, 1, 99, 40, 5]))
    const ev = classEv(f, initialState(f), weights)!
    const mixed = (128 / 255) * 30 + (127 / 255) * 40
    expect(ev[QQ]).toBeCloseTo((20 + mixed) / 2, 4)
    // 22 never checks, so its unused check EV does not count.
    expect(ev[twos]).toBeCloseTo(5, 5)
    expect(Number.isNaN(ev[classOf(Ac, Kc)])).toBe(true)
  })

  it('weights combos by range and skips hands with no EV', () => {
    const f = file(Float32Array.from([20, 30, NaN, 99, 40, NaN]))
    const st = initialState(f)
    st.reach[0][1] = 0
    const ev = classEv(f, st, weights)!
    expect(ev[QQ]).toBeCloseTo(20, 5)
    expect(Number.isNaN(ev[twos])).toBe(true)
  })
})
