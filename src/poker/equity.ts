import { remainingDeck, shuffle, type Card, type Rng } from './cards'
import { evaluate } from './evaluator'
import type { WeightedCombo } from './range'

export interface EquityResult {
  /** Share of the pot hero expects to win, counting ties as half. */
  equity: number
  win: number
  tie: number
  lose: number
  /** Number of runouts (or samples) examined. */
  trials: number
}

function tally(win: number, tie: number, lose: number): EquityResult {
  const trials = win + tie + lose
  return {
    equity: trials ? (win + tie / 2) / trials : 0,
    win: trials ? win / trials : 0,
    tie: trials ? tie / trials : 0,
    lose: trials ? lose / trials : 0,
    trials,
  }
}

/**
 * Hand-versus-hand equity. Exact enumeration once a flop is out; before the flop it
 * samples `samples` random boards unless `exactPreflop` is set (1.7M boards, slow).
 */
export function handVsHand(
  hero: readonly Card[],
  villain: readonly Card[],
  board: readonly Card[] = [],
  opts: { samples?: number; exactPreflop?: boolean; rng?: Rng } = {},
): EquityResult {
  const deck = remainingDeck([...hero, ...villain, ...board])
  const need = 5 - board.length
  const h = [...hero, ...board, 0, 0, 0, 0, 0].slice(0, 7)
  const v = [...villain, ...board, 0, 0, 0, 0, 0].slice(0, 7)
  const base = 2 + board.length
  let win = 0
  let tie = 0
  let lose = 0
  const score = () => {
    const a = evaluate(h)
    const b = evaluate(v)
    if (a > b) win++
    else if (a < b) lose++
    else tie++
  }

  if (need === 0) {
    score()
  } else if (need === 1) {
    for (const c of deck) {
      h[base] = v[base] = c
      score()
    }
  } else if (need === 2) {
    for (let i = 0; i < deck.length; i++) {
      h[base] = v[base] = deck[i]
      for (let j = i + 1; j < deck.length; j++) {
        h[base + 1] = v[base + 1] = deck[j]
        score()
      }
    }
  } else if (opts.exactPreflop && need === 5) {
    const n = deck.length
    for (let a = 0; a < n; a++)
      for (let b = a + 1; b < n; b++)
        for (let c = b + 1; c < n; c++)
          for (let d = c + 1; d < n; d++)
            for (let e = d + 1; e < n; e++) {
              h[2] = v[2] = deck[a]
              h[3] = v[3] = deck[b]
              h[4] = v[4] = deck[c]
              h[5] = v[5] = deck[d]
              h[6] = v[6] = deck[e]
              score()
            }
  } else {
    const samples = opts.samples ?? 20000
    const rng = opts.rng ?? Math.random
    const d = deck.slice()
    for (let s = 0; s < samples; s++) {
      // Partial Fisher-Yates: draw `need` cards to the front.
      for (let k = 0; k < need; k++) {
        const j = k + Math.floor(rng() * (d.length - k))
        const t = d[k]
        d[k] = d[j]
        d[j] = t
        h[base + k] = v[base + k] = d[k]
      }
      score()
    }
  }
  return tally(win, tie, lose)
}

/**
 * Hero's equity against a weighted range. Exact on the turn and river; on the flop it
 * enumerates every runout for every villain combo; before the flop it samples.
 */
export function handVsRange(
  hero: readonly Card[],
  range: readonly WeightedCombo[],
  board: readonly Card[] = [],
  opts: { samples?: number; rng?: Rng } = {},
): EquityResult {
  const blocked = new Set([...hero, ...board])
  const live = range.filter((c) => !blocked.has(c.cards[0]) && !blocked.has(c.cards[1]))
  if (!live.length) return tally(0, 0, 0)

  let win = 0
  let tie = 0
  let lose = 0
  let trials = 0

  if (board.length >= 3) {
    for (const combo of live) {
      const r = handVsHand(hero, combo.cards, board)
      win += r.win * combo.weight
      tie += r.tie * combo.weight
      lose += r.lose * combo.weight
      trials += r.trials
    }
  } else {
    const samples = opts.samples ?? 20000
    const rng = opts.rng ?? Math.random
    const totalWeight = live.reduce((s, c) => s + c.weight, 0)
    const perCombo = Math.max(8, Math.round(samples / live.length))
    for (const combo of live) {
      const r = handVsHand(hero, combo.cards, board, { samples: perCombo, rng })
      const w = combo.weight / totalWeight
      win += r.win * w
      tie += r.tie * w
      lose += r.lose * w
      trials += r.trials
    }
    return { equity: win + tie / 2, win, tie, lose, trials }
  }
  const total = win + tie + lose
  return { equity: (win + tie / 2) / total, win: win / total, tie: tie / total, lose: lose / total, trials }
}

/**
 * Outs: the unseen cards that would put hero ahead on the next street when hero is
 * currently behind (or tied). Villain's hole cards count as seen.
 */
export function outsVersus(hero: readonly Card[], villain: readonly Card[], board: readonly Card[]): Card[] {
  if (board.length < 3 || board.length > 4) throw new Error('Outs are counted on the flop or turn')
  const deck = remainingDeck([...hero, ...villain, ...board])
  return deck.filter((c) => evaluate([...hero, ...board, c]) > evaluate([...villain, ...board, c]))
}

/** Chance of hitting at least one of `outs` cards, given `unseen` cards and `cardsToCome` draws. */
export function hitProbability(outs: number, unseen: number, cardsToCome: number): number {
  let miss = 1
  for (let i = 0; i < cardsToCome; i++) miss *= (unseen - outs - i) / (unseen - i)
  return 1 - miss
}

/** A random board of `n` cards avoiding `dead`. */
export function randomBoard(n: number, dead: readonly Card[], rng: Rng = Math.random): Card[] {
  return shuffle(remainingDeck(dead), rng).slice(0, n)
}
