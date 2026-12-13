// The Independent Chip Model (Malmuth–Harville): each player's chance of finishing first is their
// share of the chips; given who finished first, the rest of the places follow the same rule among
// the remaining players. A player's prize equity is the sum over places of P(place) × payout.

/**
 * Prize equity of each player. `payouts` lists the prizes for 1st, 2nd, … (any unit; places beyond
 * the list pay 0). Players with no chips get only what is left over (nothing, if all places pay).
 */
export function icm(stacks: readonly number[], payouts: readonly number[]): number[] {
  const n = stacks.length
  const out = new Array(n).fill(0)
  const places = Math.min(payouts.length, n)
  if (n > 16) throw new Error('ICM is limited to 16 players here')
  // memo[mask] = probability that exactly the players in `mask` took the first popcount(mask) places, in some order.
  const memo = new Map<number, number>([[0, 1]])
  const total = stacks.reduce((a, b) => a + b, 0)
  let frontier = [0]
  for (let place = 0; place < places; place++) {
    const next = new Map<number, number>()
    for (const mask of frontier) {
      const p = memo.get(mask)!
      if (p === 0) continue
      let left = total
      for (let i = 0; i < n; i++) if (mask & (1 << i)) left -= stacks[i]
      if (left <= 0) continue
      for (let i = 0; i < n; i++) {
        if (mask & (1 << i) || stacks[i] <= 0) continue
        const q = p * (stacks[i] / left)
        out[i] += q * payouts[place]
        const m = mask | (1 << i)
        next.set(m, (next.get(m) ?? 0) + q)
      }
    }
    for (const [m, q] of next) memo.set(m, q)
    frontier = [...next.keys()]
  }
  return out
}

/**
 * Equity a player needs to call an all-in when chips are worth prize money: the prize equity they
 * lose by calling and losing, divided by that plus what they gain by calling and winning.
 * `win`, `lose` and `fold` are everyone's stacks in each outcome.
 */
export function icmRequiredEquity(
  player: number,
  outcomes: { win: readonly number[]; lose: readonly number[]; fold: readonly number[] },
  payouts: readonly number[],
): number {
  const w = icm(outcomes.win, payouts)[player]
  const l = icm(outcomes.lose, payouts)[player]
  const f = icm(outcomes.fold, payouts)[player]
  // eq × w + (1 − eq) × l = f
  return w === l ? 1 : Math.max(0, Math.min(1, (f - l) / (w - l)))
}
