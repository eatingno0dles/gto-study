// Shapes of src/study/data/river-summary.json: river solves (BTN vs BB, library river sizes) and
// per-hand statistics for module 11: value thresholds, bluff choice and bluff-catching, blockers.
// Built by riverStudy.test.ts.

/** Ten equity buckets: 0–10%, 10–20%, …, 90–100%. */
export interface Buckets {
  /** Share of the range in each bucket. */
  share: number[]
  /** How often hands in each bucket take the action (bet, or call/raise). */
  freq: number[]
}

export interface BlockerSplit {
  /** Hands split into thirds by blocker score, worst to best: share of weight and action frequency. */
  freq: [number, number, number]
  /** Average blocker score in each third (percentage points of the opponent's range removed, good minus bad). */
  score: [number, number, number]
}

export interface RiverStudyCase {
  line: 'barrel' | 'checked'
  flop: string
  turn: string
  river: string
  potBb: number
  /** BTN bets after BB checks. */
  bet: number
  /** BB folds to that bet, and the minimum defence frequency for its size. */
  bbFold: number
  mdf: number
  betPct: number
  /** BTN's betting range: share that is behind BB's checking range (equity under 50%). */
  bluffShare: number
  /** BTN after BB checks, by equity against BB's checking range. */
  btn: Buckets
  /** BB facing the bet, by equity against BTN's betting range: call or raise. */
  bb: Buckets
  /** BTN hands with under 15% equity: bluff frequency by how much they block BB's calls and unblock its folds. */
  bluffBlockers: BlockerSplit
  /** BB hands with 20–80% equity facing the bet: call frequency by how much they block BTN's value and unblock its bluffs. */
  catchBlockers: BlockerSplit
  exploitabilityPctPot: number
}

export interface RiverStudy {
  generatedAt: string
  cases: RiverStudyCase[]
}
