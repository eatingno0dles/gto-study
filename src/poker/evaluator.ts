import { RANK_NAMES, RANK_PLURALS, type Card } from './cards'

// Hand strength as one comparable integer: category in the high bits, then up to five
// tie-break ranks at 4 bits each. A higher number always beats a lower one.

export const CATEGORY_NAMES = [
  'High card',
  'Pair',
  'Two pair',
  'Three of a kind',
  'Straight',
  'Flush',
  'Full house',
  'Four of a kind',
  'Straight flush',
] as const

const rankCount = new Uint8Array(13)
const suitMask = new Uint16Array(4)
const suitCount = new Uint8Array(4)

const pack = (cat: number, a = 0, b = 0, c = 0, d = 0, e = 0): number =>
  (cat << 20) | (a << 16) | (b << 12) | (c << 8) | (d << 4) | e

/** Highest card of a straight within a 13-bit rank mask, or -1. The wheel (A-5) returns 3. */
function straightHigh(mask: number): number {
  for (let high = 12; high >= 4; high--) {
    if (((mask >> (high - 4)) & 0x1f) === 0x1f) return high
  }
  return (mask & 0x100f) === 0x100f ? 3 : -1
}

/** Evaluates the best five-card hand from 5 to 7 cards. */
export function evaluate(cards: readonly Card[]): number {
  rankCount.fill(0)
  suitMask.fill(0)
  suitCount.fill(0)
  let mask = 0
  for (let i = 0; i < cards.length; i++) {
    const r = cards[i] >> 2
    const s = cards[i] & 3
    rankCount[r]++
    suitMask[s] |= 1 << r
    suitCount[s]++
    mask |= 1 << r
  }

  // With at most 7 cards a flush cannot coexist with quads or a full house,
  // so a flush suit can be resolved immediately.
  for (let s = 0; s < 4; s++) {
    if (suitCount[s] >= 5) {
      const sf = straightHigh(suitMask[s])
      if (sf >= 0) return pack(8, sf)
      const top: number[] = []
      for (let r = 12; r >= 0 && top.length < 5; r--) if (suitMask[s] & (1 << r)) top.push(r)
      return pack(5, top[0], top[1], top[2], top[3], top[4])
    }
  }

  let quad = -1
  let trips1 = -1
  let trips2 = -1
  let pair1 = -1
  let pair2 = -1
  let pair3 = -1
  const singles: number[] = []
  for (let r = 12; r >= 0; r--) {
    const n = rankCount[r]
    if (n === 4) quad = r
    else if (n === 3) {
      if (trips1 < 0) trips1 = r
      else if (trips2 < 0) trips2 = r
    } else if (n === 2) {
      if (pair1 < 0) pair1 = r
      else if (pair2 < 0) pair2 = r
      else if (pair3 < 0) pair3 = r
    } else if (n === 1) singles.push(r)
  }

  if (quad >= 0) {
    let kicker = -1
    for (let r = 12; r >= 0; r--) {
      if (r !== quad && rankCount[r] > 0) {
        kicker = r
        break
      }
    }
    return pack(7, quad, kicker)
  }
  if (trips1 >= 0 && (trips2 >= 0 || pair1 >= 0)) return pack(6, trips1, Math.max(trips2, pair1))

  const st = straightHigh(mask)
  if (st >= 0) return pack(4, st)

  if (trips1 >= 0) return pack(3, trips1, singles[0], singles[1])
  if (pair2 >= 0) {
    const kicker = Math.max(pair3, singles.length ? singles[0] : -1)
    return pack(2, pair1, pair2, kicker)
  }
  if (pair1 >= 0) return pack(1, pair1, singles[0], singles[1], singles[2])
  return pack(0, singles[0], singles[1], singles[2], singles[3], singles[4])
}

export const categoryOf = (score: number): number => score >> 20
export const categoryName = (score: number): string => CATEGORY_NAMES[categoryOf(score)]

/** A readable description such as "Two pair, Aces and Sevens". */
export function describeHand(score: number): string {
  const cat = categoryOf(score)
  const a = (score >> 16) & 15
  const b = (score >> 12) & 15
  switch (cat) {
    case 8:
      return a === 12 ? 'Royal flush' : `Straight flush, ${RANK_NAMES[a]}-high`
    case 7:
      return `Four of a kind, ${RANK_PLURALS[a]}`
    case 6:
      return `Full house, ${RANK_PLURALS[a]} full of ${RANK_PLURALS[b]}`
    case 5:
      return `Flush, ${RANK_NAMES[a]}-high`
    case 4:
      return `Straight, ${RANK_NAMES[a]}-high`
    case 3:
      return `Three of a kind, ${RANK_PLURALS[a]}`
    case 2:
      return `Two pair, ${RANK_PLURALS[a]} and ${RANK_PLURALS[b]}`
    case 1:
      return `Pair of ${RANK_PLURALS[a]}`
    default:
      return `${RANK_NAMES[a]}-high`
  }
}
