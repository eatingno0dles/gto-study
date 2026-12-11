import type { HandType } from './summary'

// Shapes of src/study/data/sizing-summary.json: river solves with different bet-size menus
// (built by sizing.test.ts, used by module 9).

export interface MenuResult {
  menu: string
  /** Range-average EV in bb at the start of the river, [BB, BTN]. */
  ev: [number, number]
  /** BB's first action: share checking. */
  oopCheck: number
  /** BTN after BB checks: share of the range per action label ("check", "bet 75", "allin"). */
  ip: { actions: string[]; freq: number[]; byType: Record<HandType, { share: number; freq: number[] }> }
  exploitabilityPctPot: number
}
export interface RiverCase {
  line: 'barrel' | 'checked'
  flop: string
  turn: string
  river: string
  potBb: number
  stackBb: number
  menus: MenuResult[]
}
export interface SizingSummary {
  generatedAt: string
  menus: string[]
  cases: RiverCase[]
}
