import { RANKS, makeCard, type Card } from './cards'

// The 169 starting-hand classes laid out on the standard 13x13 grid:
// row and column run Ace → Two; above the diagonal is suited, below is offsuit.

export const GRID = 13
export const TOTAL_COMBOS = 1326

export type HandKind = 'pair' | 'suited' | 'offsuit'

export interface HandClass {
  /** 0..168, row * 13 + col */
  index: number
  row: number
  col: number
  /** Higher rank (0 = deuce … 12 = ace) */
  hi: number
  lo: number
  kind: HandKind
  /** e.g. "AKs", "77", "T9o" */
  name: string
}

export const HAND_CLASSES: HandClass[] = (() => {
  const out: HandClass[] = []
  for (let row = 0; row < GRID; row++) {
    for (let col = 0; col < GRID; col++) {
      const a = 12 - row
      const b = 12 - col
      const hi = Math.max(a, b)
      const lo = Math.min(a, b)
      const kind: HandKind = row === col ? 'pair' : row < col ? 'suited' : 'offsuit'
      const name = RANKS[hi] + RANKS[lo] + (kind === 'pair' ? '' : kind === 'suited' ? 's' : 'o')
      out.push({ index: row * GRID + col, row, col, hi, lo, kind, name })
    }
  }
  return out
})()

const CLASS_BY_NAME = new Map(HAND_CLASSES.map((h) => [h.name, h]))

export function handClass(name: string): HandClass {
  const h = CLASS_BY_NAME.get(name)
  if (!h) throw new Error(`Unknown hand class: "${name}"`)
  return h
}

export function classIndex(hi: number, lo: number, kind: HandKind): number {
  const rowOf = (r: number) => 12 - r
  if (kind === 'pair') return rowOf(hi) * GRID + rowOf(hi)
  return kind === 'suited' ? rowOf(hi) * GRID + rowOf(lo) : rowOf(lo) * GRID + rowOf(hi)
}

export const combosInClass = (kind: HandKind): number => (kind === 'pair' ? 6 : kind === 'suited' ? 4 : 12)

/** Every specific two-card combo in a hand class, skipping any that use a dead card. */
export function classCombos(h: HandClass, dead: readonly Card[] = []): [Card, Card][] {
  const gone = new Set(dead)
  const out: [Card, Card][] = []
  for (let s1 = 0; s1 < 4; s1++) {
    for (let s2 = 0; s2 < 4; s2++) {
      if (h.kind === 'pair' && s1 >= s2) continue
      if (h.kind === 'suited' && s1 !== s2) continue
      if (h.kind === 'offsuit' && s1 === s2) continue
      const c1 = makeCard(h.hi, s1)
      const c2 = makeCard(h.lo, s2)
      if (!gone.has(c1) && !gone.has(c2)) out.push([c1, c2])
    }
  }
  return out
}

/** A range: one weight in [0, 1] per hand class, indexed like HAND_CLASSES. */
export type Range = Float32Array

export const emptyRange = (): Range => new Float32Array(169)

export function fullRange(): Range {
  return new Float32Array(169).fill(1)
}

/** Weighted number of combos in a range, after removing dead cards. */
export function countCombos(range: Range, dead: readonly Card[] = []): number {
  let total = 0
  for (const h of HAND_CLASSES) {
    const w = range[h.index]
    if (w <= 0) continue
    total += w * (dead.length ? classCombos(h, dead).length : combosInClass(h.kind))
  }
  return total
}

export const rangeFraction = (range: Range): number => countCombos(range) / TOTAL_COMBOS

export interface WeightedCombo {
  cards: [Card, Card]
  weight: number
}

export function rangeCombos(range: Range, dead: readonly Card[] = []): WeightedCombo[] {
  const out: WeightedCombo[] = []
  for (const h of HAND_CLASSES) {
    const w = range[h.index]
    if (w <= 0) continue
    for (const cards of classCombos(h, dead)) out.push({ cards, weight: w })
  }
  return out
}

function rankIndex(ch: string): number {
  const r = RANKS.indexOf(ch.toUpperCase())
  if (r < 0) throw new Error(`Invalid rank: "${ch}"`)
  return r
}

interface Token {
  hi: number
  lo: number
  kind: HandKind | 'any'
}

function parseToken(tok: string): Token {
  if (tok.length < 2 || tok.length > 3) throw new Error(`Invalid hand: "${tok}"`)
  const a = rankIndex(tok[0])
  const b = rankIndex(tok[1])
  const hi = Math.max(a, b)
  const lo = Math.min(a, b)
  const suffix = tok[2]?.toLowerCase()
  if (hi === lo) {
    if (suffix) throw new Error(`A pair takes no suffix: "${tok}"`)
    return { hi, lo, kind: 'pair' }
  }
  if (suffix === 's') return { hi, lo, kind: 'suited' }
  if (suffix === 'o') return { hi, lo, kind: 'offsuit' }
  if (suffix) throw new Error(`Invalid suffix in "${tok}"`)
  return { hi, lo, kind: 'any' }
}

function setToken(range: Range, t: Token, weight: number) {
  if (t.kind === 'any') {
    range[classIndex(t.hi, t.lo, 'suited')] = weight
    range[classIndex(t.hi, t.lo, 'offsuit')] = weight
  } else {
    range[classIndex(t.hi, t.lo, t.kind)] = weight
  }
}

/**
 * Parses standard range notation: "TT+, AQs+, AKo, 76s-54s, 99-66, A5s:0.5".
 * `+` extends upward (pairs to aces; non-pairs raise the kicker up to one below the top card),
 * `X-Y` spans between two hands, and `:w` sets a weight between 0 and 1.
 */
export function parseRange(text: string): Range {
  const range = emptyRange()
  for (const raw of text.split(',')) {
    const part = raw.trim()
    if (!part) continue
    const [body, weightText] = part.split(':')
    const weight = weightText === undefined ? 1 : Number(weightText)
    if (!Number.isFinite(weight) || weight < 0 || weight > 1) throw new Error(`Invalid weight in "${part}"`)

    if (body.includes('-')) {
      const [left, right] = body.split('-').map((s) => parseToken(s.trim()))
      if (left.kind !== right.kind) throw new Error(`Mismatched span: "${body}"`)
      if (left.kind === 'pair') {
        for (let r = Math.min(left.hi, right.hi); r <= Math.max(left.hi, right.hi); r++) {
          setToken(range, { hi: r, lo: r, kind: 'pair' }, weight)
        }
      } else if (left.hi === right.hi) {
        // Same top card, kicker span: A5s-A2s
        for (let k = Math.min(left.lo, right.lo); k <= Math.max(left.lo, right.lo); k++) {
          setToken(range, { hi: left.hi, lo: k, kind: left.kind }, weight)
        }
      } else if (left.hi - left.lo === right.hi - right.lo) {
        // Same gap, sliding span: 76s-54s
        const gap = left.hi - left.lo
        for (let h = Math.min(left.hi, right.hi); h <= Math.max(left.hi, right.hi); h++) {
          setToken(range, { hi: h, lo: h - gap, kind: left.kind }, weight)
        }
      } else {
        throw new Error(`Unsupported span: "${body}"`)
      }
    } else if (body.endsWith('+')) {
      const t = parseToken(body.slice(0, -1))
      if (t.kind === 'pair') {
        for (let r = t.hi; r <= 12; r++) setToken(range, { hi: r, lo: r, kind: 'pair' }, weight)
      } else {
        for (let k = t.lo; k < t.hi; k++) setToken(range, { hi: t.hi, lo: k, kind: t.kind }, weight)
      }
    } else {
      setToken(range, parseToken(body), weight)
    }
  }
  return range
}

/** Lists a range as individual hand classes (no span compression), strongest grid position first. */
export function rangeToString(range: Range): string {
  const parts: string[] = []
  for (const h of HAND_CLASSES) {
    const w = range[h.index]
    // Weights that would print as 0 are left out.
    if (w < 0.005) continue
    parts.push(w >= 0.999 ? h.name : `${h.name}:${Number(w.toFixed(2))}`)
  }
  return parts.join(',')
}
