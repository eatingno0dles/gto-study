// Card encoding: 0..51, rank = card >> 2 (0 = deuce … 12 = ace), suit = card & 3.

export type Card = number

export const RANKS = '23456789TJQKA'
export const SUITS = 'cdhs'
export const SUIT_SYMBOLS = ['♣', '♦', '♥', '♠'] as const
export const RANK_NAMES = [
  'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Jack', 'Queen', 'King', 'Ace',
] as const
export const RANK_PLURALS = [
  'Twos', 'Threes', 'Fours', 'Fives', 'Sixes', 'Sevens', 'Eights', 'Nines', 'Tens', 'Jacks', 'Queens', 'Kings', 'Aces',
] as const

export const rankOf = (c: Card): number => c >> 2
export const suitOf = (c: Card): number => c & 3
export const makeCard = (rank: number, suit: number): Card => (rank << 2) | suit

export function parseCard(s: string): Card {
  const rank = RANKS.indexOf(s[0]?.toUpperCase() ?? '')
  const suit = SUITS.indexOf(s[1]?.toLowerCase() ?? '')
  if (s.length !== 2 || rank < 0 || suit < 0) throw new Error(`Invalid card: "${s}"`)
  return makeCard(rank, suit)
}

/** Parses a run of cards such as "AsKd" or "As Kd 7c". */
export function parseCards(s: string): Card[] {
  const compact = s.replace(/[\s,]/g, '')
  if (compact.length % 2 !== 0) throw new Error(`Invalid cards: "${s}"`)
  const out: Card[] = []
  for (let i = 0; i < compact.length; i += 2) out.push(parseCard(compact.slice(i, i + 2)))
  return out
}

export const cardStr = (c: Card): string => RANKS[rankOf(c)] + SUITS[suitOf(c)]
export const cardsStr = (cards: readonly Card[]): string => cards.map(cardStr).join('')

export function fullDeck(): Card[] {
  return Array.from({ length: 52 }, (_, i) => i)
}

/** The deck with the given cards removed. */
export function remainingDeck(dead: readonly Card[]): Card[] {
  const gone = new Set(dead)
  return fullDeck().filter((c) => !gone.has(c))
}

export type Rng = () => number

/** Small deterministic generator so drills and tests can be reproduced from a seed. */
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function shuffle<T>(items: readonly T[], rng: Rng = Math.random): T[] {
  const a = items.slice()
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

/** Deals `n` distinct cards that avoid `dead`. */
export function dealCards(n: number, dead: readonly Card[] = [], rng: Rng = Math.random): Card[] {
  return shuffle(remainingDeck(dead), rng).slice(0, n)
}

export const randInt = (lo: number, hi: number, rng: Rng = Math.random): number =>
  lo + Math.floor(rng() * (hi - lo + 1))

export function pick<T>(items: readonly T[], rng: Rng = Math.random): T {
  return items[Math.floor(rng() * items.length)]
}
