import { HAND_CLASSES, classCombos } from './range'

// Preflop all-in equity between hand classes, and heads-up push/fold (small blind shoves or folds,
// big blind calls or folds) solved for each stack depth. The table and the solutions are built by
// pushfold.test.ts into src/study/data/pushfold-summary.json.

export interface PushFoldSummary {
  generatedAt: string
  /** Monte Carlo boards per class matchup. */
  samples: number
  /** eq[i][j] = class i's all-in equity against class j, 169 × 169, as two base-64 characters each (value / 4095). */
  equity: string
  /** Heads-up push/fold at each stack (bb, blinds 0.5/1, no ante): how often each class shoves (SB) and calls (BB), one digit 0–9 per class in tenths. */
  stacks: { bb: number; push: string; call: string }[]
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

export function encodeEquity(eq: Float64Array | Float32Array): string {
  let out = ''
  for (const x of eq) {
    const v = Math.max(0, Math.min(4095, Math.round(x * 4095)))
    out += B64[v >> 6] + B64[v & 63]
  }
  return out
}

export function decodeEquity(text: string): Float32Array {
  const out = new Float32Array(text.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = (B64.indexOf(text[2 * i]) * 64 + B64.indexOf(text[2 * i + 1])) / 4095
  return out
}

export const encodeFreq = (f: ArrayLike<number>) => Array.from(f, (x) => String(Math.max(0, Math.min(9, Math.round(x * 9))))).join('')
export const decodeFreq = (s: string) => Array.from(s, (c) => Number(c) / 9)

let countsCache: Float32Array | null = null
/** counts[i * 169 + j] = pairs of specific combos (class i, class j) that share no card. */
export function comboPairCounts(): Float32Array {
  if (countsCache) return countsCache
  const combos = HAND_CLASSES.map((h) => classCombos(h))
  const out = new Float32Array(169 * 169)
  for (let i = 0; i < 169; i++)
    for (let j = 0; j < 169; j++) {
      let n = 0
      for (const a of combos[i]) for (const b of combos[j]) if (a[0] !== b[0] && a[0] !== b[1] && a[1] !== b[0] && a[1] !== b[1]) n++
      out[i * 169 + j] = n
    }
  countsCache = out
  return out
}

/** Class i's equity against a range (169 weights), counting card removal between the two hands. */
export function equityVsRange(i: number, range: ArrayLike<number>, eq: Float32Array, counts = comboPairCounts()): number {
  let num = 0
  let den = 0
  for (let j = 0; j < 169; j++) {
    const w = range[j] * counts[i * 169 + j]
    if (w <= 0) continue
    num += w * eq[i * 169 + j]
    den += w
  }
  return den > 0 ? num / den : 0
}

/** Share of class j's combos left given one combo of class i, averaged: counts[i][j] / combos(i). */
const comboCount = (i: number) => (HAND_CLASSES[i].kind === 'pair' ? 6 : HAND_CLASSES[i].kind === 'suited' ? 4 : 12)

/**
 * Heads-up push/fold at an effective stack of `stack` big blinds (blinds 0.5/1, no ante), by
 * fictitious play: each side best-responds to the other's average strategy. Returns each class's
 * shove frequency for the small blind and call frequency for the big blind.
 */
export function solvePushFold(stack: number, eq: Float32Array, iterations = 400): { push: Float64Array; call: Float64Array } {
  const counts = comboPairCounts()
  const push = new Float64Array(169).fill(1)
  const call = new Float64Array(169).fill(1)
  const S = stack
  for (let t = 1; t <= iterations; t++) {
    // Big blind's best response to the shoving range: call when EV(call) = eq × 2S beats EV(fold) = S − 1.
    const brCall = new Float64Array(169)
    for (let j = 0; j < 169; j++) brCall[j] = equityVsRange(j, push, eq, counts) * 2 * S > S - 1 ? 1 : 0
    // Small blind's best response: shove when EV(shove) beats EV(fold) = S − 0.5.
    const brPush = new Float64Array(169)
    for (let i = 0; i < 169; i++) {
      let callW = 0
      let tot = 0
      for (let j = 0; j < 169; j++) {
        const n = counts[i * 169 + j]
        tot += n
        callW += n * call[j]
      }
      const pCall = callW / tot
      const evCall = equityVsRange(i, call, eq, counts) * 2 * S
      const ev = (1 - pCall) * (S + 1) + pCall * evCall
      brPush[i] = ev > S - 0.5 ? 1 : 0
    }
    const a = 1 / (t + 1)
    for (let k = 0; k < 169; k++) {
      push[k] += a * (brPush[k] - push[k])
      call[k] += a * (brCall[k] - call[k])
    }
  }
  return { push, call }
}

export { comboCount }
