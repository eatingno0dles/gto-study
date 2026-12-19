import { remainingDeck } from '../poker/cards'
import { evaluate } from '../poker/evaluator'

// Exact all-in equity of one hand against each of the opponent's hands, over every turn and river
// still to come (no sampling). Equity against a weighted range is then a weighted average of these,
// so one pass per board serves every range question on that street (the whole range, the hands
// that call a bet, …). On the flop this is about a million hand evaluations: run it off the main
// thread (comboEquityClient.ts).

/**
 * For each opponent hand (`hands`: the file's list of [card, card] pairs), hero's equity against
 * it: wins plus half the ties, over every way the board can be completed. NaN for hands that
 * collide with hero's cards or the board, and for hands left out by `include` (0 = skip).
 */
export function comboEquities(
  hole: readonly number[],
  board: readonly number[],
  hands: ArrayLike<number>,
  include?: ArrayLike<number>,
): Float64Array {
  const n = hands.length / 2
  const out = new Float64Array(n).fill(NaN)
  const dead = new Set([...hole, ...board])
  const idx: number[] = []
  for (let j = 0; j < n; j++) {
    if (include && !include[j]) continue
    if (dead.has(hands[2 * j]) || dead.has(hands[2 * j + 1])) continue
    idx.push(j)
  }
  if (!idx.length) return out
  const need = 5 - board.length
  const deck = remainingDeck([...dead])
  const won = new Float64Array(n)
  const count = new Float64Array(n)
  const H = [...hole, ...board, 0, 0].slice(0, 7)
  const V = [0, 0, ...board, 0, 0].slice(0, 7)
  const base = 2 + board.length
  const runout = (c1: number, c2: number) => {
    if (need >= 1) H[base] = V[base] = c1
    if (need >= 2) H[base + 1] = V[base + 1] = c2
    const hs = evaluate(H)
    for (const j of idx) {
      const a = hands[2 * j]
      const b = hands[2 * j + 1]
      if ((need >= 1 && (a === c1 || b === c1)) || (need >= 2 && (a === c2 || b === c2))) continue
      V[0] = a
      V[1] = b
      const vs = evaluate(V)
      won[j] += hs > vs ? 1 : hs === vs ? 0.5 : 0
      count[j]++
    }
  }
  if (need === 0) runout(-1, -1)
  else if (need === 1) for (const c of deck) runout(c, -1)
  else
    for (let i = 0; i < deck.length; i++)
      for (let k = i + 1; k < deck.length; k++) runout(deck[i], deck[k])
  for (const j of idx) out[j] = count[j] ? won[j] / count[j] : NaN
  return out
}

/** Weighted average of per-hand equities (hands with no weight or no equity are skipped). */
export function equityAgainst(eq: ArrayLike<number>, weights: ArrayLike<number>): number {
  let num = 0
  let den = 0
  for (let j = 0; j < weights.length; j++) {
    const w = weights[j]
    if (w <= 0 || Number.isNaN(eq[j])) continue
    num += w * eq[j]
    den += w
  }
  return den > 0 ? num / den : 0
}
