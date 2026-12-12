import { rankOf, suitOf } from '../poker/cards'
import type { PfDecision, PfFile } from './format'
import { advance, initialState, type PfState } from './game'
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

// ---------- Lines used by the river studies (tests only) ----------

/** A blank card: low, of a suit that makes no flush draw worse, not on the board. */
export function blank(cards: number[], board: number[]): number {
  const suitCount = (s: number) => board.filter((c) => suitOf(c) === s).length
  const ok = cards.filter((c) => !board.includes(c) && !board.some((b) => rankOf(b) === rankOf(c)) && rankOf(c) <= 4)
  ok.sort((a, b) => suitCount(suitOf(a)) - suitCount(suitOf(b)) || rankOf(a) - rankOf(b))
  return ok[0] ?? cards.find((c) => !board.includes(c))!
}

function act(f: PfFile, st: PfState, pick: (kind: string, amount: number) => boolean): PfState {
  if (st.node.tag !== 0) throw new Error('not a decision')
  const i = st.node.actions.findIndex((a) => pick(a.kind, a.amount))
  if (i < 0) throw new Error('action missing')
  return advance(f, st, { action: i })!
}
function deal(f: PfFile, st: PfState): PfState {
  if (st.node.tag !== 1) throw new Error('not a deal')
  return advance(f, st, { card: blank(st.node.cards, st.board) })!
}

export function lineTo(f: PfFile, line: 'barrel' | 'checked'): PfState {
  let st = initialState(f)
  const check = (k: string) => k === 'check'
  const call = (k: string) => k === 'call'
  const smallestBet = (s: PfState) => {
    const n = s.node as PfDecision
    const m = Math.min(...n.actions.filter((a) => a.kind === 'bet').map((a) => a.amount))
    return (k: string, a: number) => k === 'bet' && a === m
  }
  st = act(f, st, check)
  st = line === 'barrel' ? act(f, act(f, st, smallestBet(st)), call) : act(f, st, check)
  st = deal(f, st)
  st = act(f, st, check)
  st = line === 'barrel' ? act(f, act(f, st, smallestBet(st)), call) : act(f, st, check)
  return st
}
