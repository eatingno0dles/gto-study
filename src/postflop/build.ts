import { cardStr, parseCards } from '../poker/cards'
import { HAND_CLASSES, combosInClass } from '../poker/range'
import type { PfFile, PfNode, RiverInfo } from './format'
import { classOf, followLine, type PfState } from './game'
import { checkSizes, comboIndex, decodeRiverTree, type RiverInputs, type RiverSettings } from './river'

// The spot builder: any two ranges, pot, stack, board and bet sizes. Turns and rivers are solved
// in the browser; the result is wrapped in a stand-in library file (flop = the first three board
// cards, with the preset turn and river as the only cards dealt) so the browser's views work on it.

export interface BuiltSpot {
  /** Out of position first. */
  players: [string, string]
  /** 169 class weights (0 to 1) per player, in HAND_CLASSES order. */
  ranges: [number[], number[]]
  potBb: number
  stackBb: number
  /** Three to five cards. */
  board: number[]
  sizes: BuiltSizes
}

export interface BuiltSizes {
  flopBet: string
  flopRaise: string
  turnBet: string
  turnRaise: string
  riverBet: string
  riverRaise: string
}

export const DEFAULT_SIZES: BuiltSizes = {
  flopBet: '33%, 75%',
  flopRaise: '3x',
  turnBet: '50%, 100%',
  turnRaise: '3x',
  riverBet: '75%',
  riverRaise: '3x',
}

/** Seats in the order they act after the flop: the first of two players is out of position. */
export const POSTFLOP_ORDER = ['SB', 'BB', 'UTG', 'HJ', 'CO', 'BTN'] as const

export const CHIPS = 10
export const MAX_STACK_BB = 500

/** Which size lists a board of this length uses. */
export function sizeKeys(boardLength: number): (keyof BuiltSizes)[] {
  if (boardLength >= 5) return ['riverBet', 'riverRaise']
  if (boardLength === 4) return ['turnBet', 'turnRaise', 'riverBet', 'riverRaise']
  return ['flopBet', 'flopRaise', 'turnBet', 'turnRaise', 'riverBet', 'riverRaise']
}

/** Weighted combos in a class range, leaving out hands that use a board card. */
export function rangeCombos(weights: readonly number[], board: readonly number[] = []): number {
  if (!board.length) return HAND_CLASSES.reduce((a, h) => a + weights[h.index] * combosInClass(h.kind), 0)
  return Array.from(classInputs(weights, board)).reduce((a, b) => a + b, 0)
}

/** 1326 combo weights for the solver from class weights; combos that use a board card are 0. */
export function classInputs(weights: readonly number[], board: readonly number[]): Float32Array {
  const dead = new Set(board)
  const out = new Float32Array(1326)
  for (let a = 0; a < 52; a++)
    for (let b = a + 1; b < 52; b++) {
      if (dead.has(a) || dead.has(b)) continue
      const w = weights[classOf(a, b)]
      if (w > 0) out[comboIndex(a, b)] = Math.min(1, w)
    }
  return out
}

export function builtInputs(s: BuiltSpot): RiverInputs {
  return {
    oop: classInputs(s.ranges[0], s.board),
    ip: classInputs(s.ranges[1], s.board),
    board: Uint8Array.from(s.board),
    pot: Math.round(s.potBb * CHIPS),
    stack: Math.round(s.stackBb * CHIPS),
  }
}

/** Solver settings for a turn (4 cards) or river (5 cards) spot. River solves later in the tree use the same river sizes. */
export function builtSettings(s: BuiltSpot): RiverSettings {
  const turn = s.board.length === 4
  return {
    turnBet: turn ? s.sizes.turnBet : undefined,
    turnRaise: turn ? s.sizes.turnRaise : undefined,
    bet: s.sizes.riverBet,
    raise: s.sizes.riverRaise,
    addAllinThreshold: 1.5,
    forceAllinThreshold: 0.15,
    mergingThreshold: 0.1,
    targetPctPot: turn ? 0.5 : 0.3,
    maxIterations: turn ? 400 : 600,
  }
}

/** Problems that stop a spot from being solved, in the order a person would fix them. */
export function builtProblems(s: BuiltSpot): string[] {
  const out: string[] = []
  const [a, b] = s.players.map((p) => POSTFLOP_ORDER.indexOf(p as (typeof POSTFLOP_ORDER)[number]))
  if (a < 0 || b < 0 || a >= b)
    out.push(`Pick two seats where the first acts first after the flop (the order is ${POSTFLOP_ORDER.join(', ')}).`)
  if (s.board.length < 3 || s.board.length > 5 || new Set(s.board).size !== s.board.length)
    out.push('The board needs three to five different cards.')
  if (!(s.potBb > 0)) out.push('The pot must be more than 0.')
  if (!(s.stackBb > 0) || s.stackBb > MAX_STACK_BB) out.push(`The stack must be between 0 and ${MAX_STACK_BB}bb.`)
  s.ranges.forEach((r, p) => {
    if (rangeCombos(r, s.board) < 1) out.push(`${s.players[p]}’s range is empty.`)
  })
  for (const k of sizeKeys(s.board.length)) {
    const e = checkSizes(s.sizes[k], k.endsWith('Raise'))
    if (e) out.push(e)
  }
  return out
}

export interface BuiltTree {
  file: PfFile
  /** The state at the start of the solved street (after the preset turn and river cards). */
  start: PfState
  /** Steps before this are the preset cards. */
  minSteps: number
}

/**
 * Wraps a solved turn or river tree (RiverSolver.tree()) in a stand-in library file: the flop is
 * the first three board cards and the preset turn (and river) are the only cards dealt.
 */
export function builtTree(s: BuiltSpot, tree: Uint8Array, hands: readonly [Uint16Array, Uint16Array], info: RiverInfo): BuiltTree {
  const pairs = (list: Uint16Array) => {
    const out = new Uint8Array(list.length * 2)
    list.forEach((packed, i) => {
      const a = packed & 0xff
      const b = packed >> 8
      out[2 * i] = Math.min(a, b)
      out[2 * i + 1] = Math.max(a, b)
    })
    return out
  }
  const file: PfFile = {
    version: 1,
    flop: [s.board[0], s.board[1], s.board[2]],
    pot: Math.round(s.potBb * CHIPS),
    stack: Math.round(s.stackBb * CHIPS),
    hands: [pairs(hands[0]), pairs(hands[1])],
    root: { tag: 3 },
  }
  const solved = decodeRiverTree(tree, hands, file)
  const below: PfNode =
    s.board.length === 5 ? { tag: 2, rivers: new Map([[s.board[4], { root: solved, info }]]) } : solved
  file.root = { tag: 1, cards: [s.board[3]], children: [below] }
  const tokens = s.board.slice(3).map(cardStr)
  return { file, start: followLine(file, tokens), minSteps: tokens.length }
}

// ---------- Links: #/solver/build?... ----------

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

/** A range as 169 characters, each a weight in 63rds. */
export function encodeRange(weights: readonly number[]): string {
  return weights.map((w) => B64[Math.max(0, Math.min(63, Math.round(w * 63)))]).join('')
}

export function decodeRange(text: string): number[] | null {
  if (text.length !== 169) return null
  const out: number[] = []
  for (const ch of text) {
    const v = B64.indexOf(ch)
    if (v < 0) return null
    out.push(v / 63)
  }
  return out
}

export function encodeSpot(s: BuiltSpot): string {
  const q = new URLSearchParams()
  q.set('p', s.players.join(','))
  q.set('pot', String(s.potBb))
  q.set('st', String(s.stackBb))
  q.set('b', s.board.map(cardStr).join(''))
  for (const k of sizeKeys(s.board.length)) q.set(k, s.sizes[k])
  q.set('r0', encodeRange(s.ranges[0]))
  q.set('r1', encodeRange(s.ranges[1]))
  return q.toString()
}

export function decodeSpot(query: string): BuiltSpot | null {
  const q = new URLSearchParams(query)
  const players = (q.get('p') ?? '').split(',')
  const r0 = decodeRange(q.get('r0') ?? '')
  const r1 = decodeRange(q.get('r1') ?? '')
  let board: number[]
  try {
    board = parseCards(q.get('b') ?? '')
  } catch {
    return null
  }
  const potBb = Number(q.get('pot'))
  const stackBb = Number(q.get('st'))
  if (players.length !== 2 || !players[0] || !players[1] || !r0 || !r1 || !Number.isFinite(potBb) || !Number.isFinite(stackBb)) return null
  const sizes = { ...DEFAULT_SIZES }
  for (const k of Object.keys(DEFAULT_SIZES) as (keyof BuiltSizes)[]) {
    const v = q.get(k)
    if (v !== null) sizes[k] = v
  }
  return { players: [players[0].slice(0, 6), players[1].slice(0, 6)], ranges: [r0, r1], potBb, stackBb, board, sizes }
}
