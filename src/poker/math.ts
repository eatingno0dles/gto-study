// Core betting arithmetic. P = pot before the bet, B = the bet, s = B / P.

/** Equity a caller needs to break even: call / (pot + bet + call). */
export const requiredEquity = (pot: number, bet: number): number => bet / (pot + 2 * bet)

/** EV of calling `bet` into `pot` (pot excludes the bet) with the given equity. */
export const evCall = (pot: number, bet: number, equity: number): number =>
  equity * (pot + bet) - (1 - equity) * bet

/** EV of a zero-equity bluff of `bet` into `pot` when villain folds `foldFreq` of the time. */
export const evBluff = (pot: number, bet: number, foldFreq: number): number =>
  foldFreq * pot - (1 - foldFreq) * bet

/** Alpha: how often a zero-equity bet must work. risk / (risk + reward). */
export const alpha = (pot: number, bet: number): number => bet / (pot + bet)

/** Minimum defence frequency: the share of a range that must continue to stop any bluff profiting. */
export const mdf = (pot: number, bet: number): number => pot / (pot + bet)

/**
 * Alpha for a raise. `pot` is the pot before villain's bet, `bet` is villain's bet,
 * `raiseTo` is the total the raiser puts in. The raiser risks raiseTo to win pot + bet.
 */
export const alphaRaise = (pot: number, bet: number, raiseTo: number): number => raiseTo / (raiseTo + pot + bet)

/** Share of a balanced river betting range that is bluffs: B / (P + 2B). Equals the caller's required equity. */
export const bluffShare = (pot: number, bet: number): number => bet / (pot + 2 * bet)

/** Bluff combos per value combo on the river: B / (P + B). */
export const bluffsPerValue = (pot: number, bet: number): number => bet / (pot + bet)

/**
 * 95% Wilson interval for a frequency seen `k` times in `n` chances: the range of true frequencies
 * the sample is consistent with. Reads (n = 0) give the whole 0–1 range.
 */
export function wilson(k: number, n: number, z = 1.96): [number, number] {
  if (n <= 0) return [0, 1]
  const p = k / n
  const d = 1 + (z * z) / n
  const centre = (p + (z * z) / (2 * n)) / d
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d
  return [Math.max(0, centre - half), Math.min(1, centre + half)]
}

/** Stack-to-pot ratio. */
export const spr = (stack: number, pot: number): number => stack / pot

/**
 * Geometric bet size: the single pot fraction that, bet on each of `streets` streets,
 * puts exactly `stack` in by the last one.
 */
export const geometricFraction = (pot: number, stack: number, streets: number): number =>
  (Math.pow((pot + 2 * stack) / pot, 1 / streets) - 1) / 2

/** The bets made on each street when betting `fraction` of the pot every street. */
export function betLadder(pot: number, fraction: number, streets: number): { bet: number; potAfter: number }[] {
  const out: { bet: number; potAfter: number }[] = []
  let p = pot
  for (let i = 0; i < streets; i++) {
    const bet = p * fraction
    p += 2 * bet
    out.push({ bet, potAfter: p })
  }
  return out
}

/**
 * Value share of a betting range `streetsLeft` streets from the end in the multi-street
 * polar toy model (same pot fraction each street): product of (1 - bluffShare).
 */
export const valueShareMultiStreet = (fraction: number, streetsLeft: number): number =>
  Math.pow(1 - fraction / (1 + 2 * fraction), streetsLeft)

/**
 * Implied odds: extra chips hero must win on later streets, on the times the draw hits,
 * for a call to break even. `equity` is the chance of hitting.
 */
export const impliedOddsNeeded = (pot: number, bet: number, equity: number): number =>
  Math.max(0, ((1 - equity) * bet) / equity - (pot + bet))

/** Chips won by a hand: raw equity x equity realisation x pot. */
export const realisedValue = (equity: number, eqr: number, pot: number): number => equity * eqr * pot

export const pct = (x: number, digits = 1): string => `${(x * 100).toFixed(digits)}%`
export const round = (x: number, digits = 2): number => {
  const m = Math.pow(10, digits)
  return Math.round(x * m) / m
}
