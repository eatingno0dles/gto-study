import type { HandType } from './summary'

// Shapes of src/study/data/realization-summary.json (module 12), built by realization.test.ts:
// range-level equity and EV on every library flop, and per-hand realization from turn solves.

export interface RealizationFlop {
  flop: string
  share: number
  /** Range equity and EV (share of the starting pot won), [OOP, IP]. */
  eq: [number, number]
  ev: [number, number]
}

export interface RealizationSpot {
  id: string
  label: string
  oop: string
  ip: string
  flops: RealizationFlop[]
}

export interface HandRealization {
  /** Share of the range (by weight). */
  share: number
  /** Average equity and EV as a share of the pot, so EV ÷ equity is the realization. */
  eq: number
  ev: number
}

export interface TurnRealizationCase {
  line: 'barrel' | 'checked'
  flop: string
  turn: string
  potBb: number
  /** Per player [BB, BTN]: by hand type and by equity bucket (ten buckets of 10%). */
  byType: [Record<HandType, HandRealization>, Record<HandType, HandRealization>]
  byBucket: [HandRealization[], HandRealization[]]
  exploitabilityPctPot: number
}

export interface RealizationSummary {
  generatedAt: string
  spots: RealizationSpot[]
  turns: TurnRealizationCase[]
}
