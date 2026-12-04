import { HAND_CLASSES } from '../poker/range'
import { COMBOS, rangeAt, spotKey, type PreflopNode, type PreflopSolution, type SpotType } from './data'

// Preflop drill logic: which spots exist, which hand to deal, and how to grade an answer.

export interface Spot {
  key: string
  type: SpotType
  hero: string
  villain?: string
}

export const SPOT_LABEL: Record<SpotType, string> = {
  open: 'Open',
  vsOpen: 'vs open',
  vs3bet: 'vs 3-bet',
  vs4bet: 'vs 4-bet',
}

export function describeSpot(s: Spot): string {
  switch (s.type) {
    case 'open':
      return `${s.hero}, folded to you`
    case 'vsOpen':
      return `${s.hero} vs ${s.villain} open`
    case 'vs3bet':
      return `${s.hero} open, ${s.villain} 3-bets`
    case 'vs4bet':
      return `${s.hero} 3-bet, ${s.villain} 4-bets`
  }
}

/** Every standard spot present in the solution, with hero holding at least a few combos. */
export function listSpots(sol: PreflopSolution): Spot[] {
  const ps = sol.players
  const out: Spot[] = []
  const add = (type: SpotType, hero: string, villain?: string) => {
    const key = spotKey(sol, type, hero, villain)
    if (key === null || !sol.nodes[key]) return
    const reach = rangeAt(sol, key, hero)
    const combos = reach.reduce((s, w, h) => s + w * COMBOS[h], 0)
    if (combos >= 4) out.push({ key, type, hero, villain })
  }
  ps.forEach((p, i) => {
    if (i < ps.length - 1) add('open', p)
  })
  ps.forEach((v, i) => ps.slice(i + 1).forEach((h) => add('vsOpen', h, v)))
  ps.forEach((h, i) => ps.slice(i + 1).forEach((v) => add('vs3bet', h, v)))
  ps.forEach((v, i) => ps.slice(i + 1).forEach((h) => add('vs4bet', h, v)))
  return out
}

const maxOf = (row: readonly number[]) => Math.max(...row)

/** True when a hand is a pure fold here and every neighbour on the grid is too. */
function obviousFold(node: PreflopNode, reach: number[], h: number): boolean {
  const fold = node.actions.findIndex((a) => a.kind === 'fold')
  if (fold < 0 || node.strategy[h][fold] < 0.995) return false
  const { row, col } = HAND_CLASSES[h]
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      const r = row + dr
      const c = col + dc
      if (r < 0 || c < 0 || r > 12 || c > 12) continue
      const n = r * 13 + c
      if (reach[n] > 0.0005 && node.strategy[n][fold] < 0.9) return false
    }
  }
  return true
}

/**
 * Chooses a hand for a spot, weighted by how often hero actually holds it here.
 * Obvious folds are skipped and pure decisions are dealt less often, so most questions
 * land near the edges of the range where the real decisions are.
 */
export function dealHand(sol: PreflopSolution, key: string, rng: () => number, skipObvious = true): number | null {
  const node = sol.nodes[key]
  const reach = rangeAt(sol, key, node.actor)
  const weights = HAND_CLASSES.map((h) => {
    const w = reach[h.index] * COMBOS[h.index]
    if (w <= 0) return 0
    if (skipObvious && obviousFold(node, reach, h.index)) return 0
    return maxOf(node.strategy[h.index]) >= 0.98 ? w * 0.3 : w
  })
  const total = weights.reduce((a, b) => a + b, 0)
  if (total <= 0) return null
  let x = rng() * total
  for (let i = 0; i < 169; i++) {
    x -= weights[i]
    if (x <= 0 && weights[i] > 0) return i
  }
  return weights.findLastIndex((w) => w > 0)
}

export type Grade = 'best' | 'correct' | 'inaccuracy' | 'mistake' | 'blunder' | 'wrong'

export const GRADE_INFO: Record<Grade, { label: string; tone: 'good' | 'warn' | 'bad' }> = {
  best: { label: 'Best', tone: 'good' },
  correct: { label: 'Correct', tone: 'good' },
  inaccuracy: { label: 'Inaccuracy', tone: 'warn' },
  mistake: { label: 'Mistake', tone: 'bad' },
  blunder: { label: 'Blunder', tone: 'bad' },
  wrong: { label: 'Wrong', tone: 'bad' },
}

export interface Graded {
  grade: Grade
  /** Frequency with which the solution takes the chosen action with this hand. */
  freq: number
  /** EV given up compared with the best action, in bb, when the solution has per-action EVs. */
  evLoss?: number
  /** Which grading rule was used. */
  basis: 'ev' | 'frequency'
}

/** EV-loss bands in bb. Choices within the first band count as correct even when mixed rarely. */
export const EV_BANDS = { correct: 0.05, inaccuracy: 0.15, mistake: 0.5 }

/**
 * Grades an answer. With per-action EVs, the grade is set by EV lost, so two actions that
 * earn the same are both correct. Without them it falls back to how often the solution takes
 * the action, and says so.
 */
export function gradeAnswer(node: PreflopNode, hand: number, action: number): Graded {
  const row = node.strategy[hand]
  const freq = row[action]
  const top = maxOf(row)
  const aev = node.actionEv?.[hand]
  if (aev) {
    // Only actions the solution actually uses define "best": unused branches can carry noisy EVs.
    const used = aev.filter((_, i) => row[i] > 0.001)
    const best = used.length ? Math.max(...used) : Math.max(...aev)
    const evLoss = Math.max(0, best - aev[action])
    let grade: Grade
    if (freq >= top - 1e-6 || evLoss <= 0.005) grade = 'best'
    else if (evLoss <= EV_BANDS.correct) grade = 'correct'
    else if (evLoss <= EV_BANDS.inaccuracy) grade = 'inaccuracy'
    else if (evLoss <= EV_BANDS.mistake) grade = 'mistake'
    else grade = 'blunder'
    return { grade, freq, evLoss, basis: 'ev' }
  }
  let grade: Grade
  if (freq >= top - 1e-6) grade = 'best'
  else if (freq >= 0.2) grade = 'correct'
  else if (freq >= 0.03) grade = 'inaccuracy'
  else grade = 'wrong'
  return { grade, freq, basis: 'frequency' }
}

export const isMiss = (g: Grade) => g === 'mistake' || g === 'blunder' || g === 'wrong'

// ---------- Spot weighting from past results ----------

export interface SpotRecord {
  /** Most recent results first: 1 = good, 0 = miss. */
  recent: number[]
}

/** Spots you miss more are drawn more often (up to four times as often as a spot you never miss). */
export function spotWeight(rec: SpotRecord | undefined): number {
  if (!rec || rec.recent.length === 0) return 2
  const misses = rec.recent.filter((r) => r === 0).length / rec.recent.length
  return 1 + 3 * misses
}

export function pickSpot(spots: Spot[], records: Record<string, SpotRecord>, rng: () => number): Spot {
  const w = spots.map((s) => spotWeight(records[s.key]))
  let x = rng() * w.reduce((a, b) => a + b, 0)
  for (let i = 0; i < spots.length; i++) {
    x -= w[i]
    if (x <= 0) return spots[i]
  }
  return spots[spots.length - 1]
}
