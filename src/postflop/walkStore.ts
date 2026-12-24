import { useSyncExternalStore } from 'react'
import type { Detail, QKind, WStreet } from './walk'

// "Work it out" progress, kept in the browser (localStorage) like the rest of the site's progress:
// every estimate (kind, street, true and given value, date) and every decision (EV lost, pot), capped
// in size, plus the detail setting and what the fatigue rules remember.

export interface EstimateRec {
  k: QKind
  s: WStreet
  /** True value and the estimate (shares 0–1; −1/0/1 for more/same/less). */
  t: number
  g: number
  /** Epoch ms */
  d: number
}

export interface DecisionRec {
  s: WStreet
  /** EV given up against the best action, bb (null on flops without EVs). */
  l: number | null
  /** Pot at the decision, bb. */
  p: number
  d: number
}

/** When the truth is shown: after each step, or only once the hand is over (mistakes then carry forward). */
export type FeedbackMode = 'step' | 'end'
/** How range questions are answered: painting the hands on the grid, or typing a percentage. */
export type RangeInput = 'paint' | 'type'

export interface WalkProgress {
  v: 1
  est: EstimateRec[]
  dec: DecisionRec[]
  detail: Detail
  feedback: FeedbackMode
  rangeInput: RangeInput
  /** Price questions answered close in a row. */
  priceStreak: number
  /** Preflop range questions answered close (walk.ts Question.learnKey). */
  learned: string[]
}

const KEY = 'gto-study/work-it-out/v1'
const MAX_EST = 1000
const MAX_DEC = 500

const defaults = (): WalkProgress => ({ v: 1, est: [], dec: [], detail: 'key', feedback: 'step', rangeInput: 'paint', priceStreak: 0, learned: [] })

function load(): WalkProgress {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return defaults()
    const p = JSON.parse(raw) as WalkProgress
    if (p.v !== 1) return defaults()
    const out = { ...defaults(), ...p }
    // Saved before these settings existed, or edited by hand: fall back to the defaults.
    if (out.feedback !== 'step' && out.feedback !== 'end') out.feedback = 'step'
    if (out.rangeInput !== 'paint' && out.rangeInput !== 'type') out.rangeInput = 'paint'
    return out
  } catch {
    return defaults()
  }
}

let state: WalkProgress = typeof localStorage === 'undefined' ? defaults() : load()
const listeners = new Set<() => void>()

function commit(next: WalkProgress) {
  state = next
  try {
    localStorage.setItem(KEY, JSON.stringify(state))
  } catch {
    // Private windows or full storage: progress lasts for the session only.
  }
  listeners.forEach((l) => l())
}

const subscribe = (cb: () => void) => {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export const useWalkProgress = () => useSyncExternalStore(subscribe, () => state, () => state)
export const walkProgress = () => state

export function recordEstimate(r: Omit<EstimateRec, 'd'>, close: boolean, learnKey?: string) {
  const est = [...state.est, { ...r, d: Date.now() }].slice(-MAX_EST)
  let { priceStreak, learned } = state
  if (r.k === 'price') priceStreak = close ? priceStreak + 1 : 0
  if (learnKey && close && !learned.includes(learnKey)) learned = [...learned, learnKey].slice(-200)
  commit({ ...state, est, priceStreak, learned })
}

export function recordDecision(r: Omit<DecisionRec, 'd'>, againstPrice: boolean) {
  commit({ ...state, dec: [...state.dec, { ...r, d: Date.now() }].slice(-MAX_DEC), priceStreak: againstPrice ? 0 : state.priceStreak })
}

export function setDetail(detail: Detail) {
  commit({ ...state, detail })
}

export function setFeedback(feedback: FeedbackMode) {
  commit({ ...state, feedback })
}

export function setRangeInput(rangeInput: RangeInput) {
  commit({ ...state, rangeInput })
}

export function resetWalkProgress() {
  commit({ ...defaults(), detail: state.detail, feedback: state.feedback, rangeInput: state.rangeInput })
}

// ---------- Calibration ----------

export interface ErrStats {
  n: number
  /** Average signed error, in points (estimate − truth); positive = overestimate. */
  bias: number
  /** Average size of the miss, in points. */
  miss: number
}

export interface KindCalibration {
  kind: QKind
  all: ErrStats
  /** The last 20 estimates, and the ones before them (null when there are none). */
  recent: ErrStats
  earlier: ErrStats | null
}

const RECENT = 20

function errStats(list: EstimateRec[]): ErrStats {
  const n = list.length
  if (!n) return { n: 0, bias: 0, miss: 0 }
  let bias = 0
  let miss = 0
  for (const e of list) {
    const d = (e.g - e.t) * 100
    bias += d
    miss += Math.abs(d)
  }
  return { n, bias: bias / n, miss: miss / n }
}

/** Per question kind (share-type estimates only): bias and average miss, last 20 against the ones before. */
export function calibration(est: EstimateRec[]): KindCalibration[] {
  const kinds = [...new Set(est.filter((e) => e.k !== 'realize').map((e) => e.k))]
  return kinds.map((kind) => {
    const list = est.filter((e) => e.k === kind)
    const recent = list.slice(-RECENT)
    const earlier = list.slice(0, -RECENT)
    return { kind, all: errStats(list), recent: errStats(recent), earlier: earlier.length ? errStats(earlier) : null }
  })
}

/** "More / less than equity" answers: share right, last 20 against before. */
export function realizeStats(est: EstimateRec[]): { n: number; recent: number; earlier: number | null } | null {
  const list = est.filter((e) => e.k === 'realize')
  if (!list.length) return null
  const right = (xs: EstimateRec[]) => xs.filter((e) => e.g === e.t).length / xs.length
  const recent = list.slice(-RECENT)
  const earlier = list.slice(0, -RECENT)
  return { n: list.length, recent: right(recent), earlier: earlier.length ? right(earlier) : null }
}

export interface LossStats {
  n: number
  /** Average EV lost per decision, bb, and as a share of the pot. */
  bb: number
  potShare: number
}

function lossStats(list: DecisionRec[]): LossStats {
  const xs = list.filter((x) => x.l !== null)
  if (!xs.length) return { n: 0, bb: 0, potShare: 0 }
  return {
    n: xs.length,
    bb: xs.reduce((s, x) => s + x.l!, 0) / xs.length,
    potShare: xs.reduce((s, x) => s + x.l! / Math.max(1, x.p), 0) / xs.length,
  }
}

/** EV lost per decision with EVs: all, the last 20, and the ones before. */
export function evLost(dec: DecisionRec[]): { all: LossStats; recent: LossStats; earlier: LossStats | null } {
  const xs = dec.filter((x) => x.l !== null)
  const earlier = xs.slice(0, -RECENT)
  return { all: lossStats(xs), recent: lossStats(xs.slice(-RECENT)), earlier: earlier.length ? lossStats(earlier) : null }
}
