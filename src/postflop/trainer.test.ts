/// <reference types="node" />
import { decompress } from 'fzstd'
import { describe, expect, it } from 'vitest'
import { mulberry32, parseCards } from '../poker/cards'
import { decodeFile, handCards, handCount, type PfFile } from './format'
import { prob } from './game'
import { LIBRARY_BASE } from './load'
import { initialState, advance } from './game'
import {
  dealHands,
  deckDeal,
  equityVs,
  gradePf,
  handOutcome,
  playToDecision,
  playToHero,
  questionState,
  rangeHands,
  readHand,
  repliesTo,
  riversAhead,
  shareStronger,
  shuffledDeck,
  weightedIndex,
  type RiverSolve,
} from './trainer'

describe('reading a hand', () => {
  const read = (hole: string, board: string) => readHand(parseCards(hole), parseCards(board))

  it('names pairs relative to the board', () => {
    expect(read('KcQd', 'Ks7h2d').made).toBe('top pair (kings) with a queen kicker')
    expect(read('7c8c', 'Ks7h2d').made).toBe('second pair (sevens) with an eight kicker')
    expect(read('2c3c', 'Ks7h2d').made).toBe('bottom pair (twos) with a three kicker')
    expect(read('AhAd', 'Ks7h2d').made).toBe('an overpair (aces)')
    expect(read('9h9d', 'Ks7h2d').made).toBe('pocket nines with 1 board card above')
    expect(read('7c7d', 'Ks7h2d').made).toBe('a set of sevens')
    expect(read('AcJd', 'Ks7h2d').made).toBe('no pair, ace-high')
  })

  it('finds draws', () => {
    expect(read('AhQh', 'Kh7h2d').draws).toContain('the nut flush draw')
    expect(read('5h6h', 'Kh7h2d').draws).toEqual(['a flush draw'])
    expect(read('9c8d', 'Th7s2d').draws).toContain('an open-ended straight draw')
    expect(read('9c5d', 'Th7s2d').draws).toEqual([])
    expect(read('9c6d', 'Ts7s2d').draws).toContain('a gutshot straight draw')
    expect(read('AsQs', 'Ks7h2d').draws).toEqual(['a backdoor flush draw'])
  })
})

describe('equity', () => {
  it('is exact on the turn and close to known values on the flop', () => {
    const board = parseCards('Ks7h2d')
    const range = [{ cards: parseCards('QcQd') as [number, number], weight: 1 }]
    // AhKh vs QQ on K72: about 91% for top pair.
    const eq = equityVs(parseCards('AhKh'), range, board, mulberry32(1), 20000)
    expect(eq).toBeGreaterThan(0.88)
    expect(eq).toBeLessThan(0.94)
    const turn = equityVs(parseCards('AhKh'), range, parseCards('Ks7h2d3c'), mulberry32(1))
    // QQ needs one of two queens among 44 rivers.
    expect(turn).toBeCloseTo(42 / 44, 6)
  })

  it('counts stronger made hands by weight', () => {
    const board = parseCards('Ks7h2d')
    const score = readHand(parseCards('QcQd'), board).score
    const range = [
      { cards: parseCards('AhKh') as [number, number], weight: 3 },
      { cards: parseCards('JcJd') as [number, number], weight: 1 },
    ]
    expect(shareStronger(score, range, board)).toBeCloseTo(0.75)
  })
})

// Plays hands on a real solved flop. Needs the network; skipped when R2 cannot be reached.
const real: PfFile | null = await fetch(`${LIBRARY_BASE}/srp-btn-bb/Ks4h2d.bin.zst`)
  .then(async (r) => (r.ok ? decodeFile(decompress(new Uint8Array(await r.arrayBuffer()))) : null))
  .catch(() => null)

describe.skipIf(!real)('playing to a decision on a solved flop', () => {
  const f = real as PfFile
  // Uniform class weights are enough to exercise the walk.
  const w = Array(169).fill(1)

  it('stops at hero decisions on the chosen street, with hands that fit the board', () => {
    const rng = mulberry32(7)
    let found = 0
    for (let i = 0; i < 300; i++) {
      const hero = (i % 2) as 0 | 1
      const street = i % 3 === 0 ? 'turn' : 'flop'
      const r = playToDecision(f, [w, w], hero, street, rng, { keepPure: 0.3 })
      if (!r) continue
      found++
      expect(r.st.street).toBe(street)
      const st = questionState(f, { line: r.line, hero })
      expect(st).not.toBeNull()
      const mine = handCards(f, hero, r.hands[hero])
      const theirs = handCards(f, (1 - hero) as 0 | 1, r.hands[1 - hero])
      const cards = [...mine, ...theirs, ...r.st.board]
      expect(new Set(cards).size).toBe(cards.length)
      // Hero's own earlier actions were all ones the solution takes with this hand.
      expect(r.st.reach[hero][r.hands[hero]]).toBeGreaterThan(0)
      const node = st!.node
      const g = gradePf(node, handCount(f, hero), r.hands[hero], 0)
      expect(g.mix.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6)
    }
    expect(found).toBeGreaterThan(150)
  })

  it('gives the opponent’s reply to each action as shares that add up to 1', () => {
    const rng = mulberry32(11)
    let seen = 0
    for (let i = 0; i < 60; i++) {
      const hero = (i % 2) as 0 | 1
      const r = playToDecision(f, [w, w], hero, i % 3 === 0 ? 'turn' : 'flop', rng, { keepPure: 1 })
      if (!r) continue
      const st = questionState(f, { line: r.line, hero })!
      const replies = repliesTo(f, st, r.hands, [w, w])
      expect(replies.length).toBe(st.node.actions.length)
      st.node.actions.forEach((a, k) => {
        const rep = replies[k]
        // A fold is never answered; a bet or raise always is (unless it is an all-in nobody can call).
        if (a.kind === 'fold') expect(rep).toBeNull()
        if (!rep) return
        seen++
        expect(rep.fold + rep.check + rep.call + rep.raise).toBeCloseTo(1, 6)
        // After a check nobody folds or calls; after a bet nobody checks.
        if (a.kind === 'check') expect(rep.fold + rep.call).toBeCloseTo(0, 9)
        else expect(rep.check).toBeCloseTo(0, 9)
      })
    }
    expect(seen).toBeGreaterThan(40)
  })

  it('grades the most frequent action as best and a rare size as a size inaccuracy', () => {
    const node = f.root
    if (node.tag !== 0) throw new Error('root')
    const n = handCount(f, 0)
    for (let h = 0; h < n; h++) {
      const mix = node.actions.map((_, a) => prob(node, n, a, h))
      const best = mix.indexOf(Math.max(...mix))
      expect(gradePf(node, n, h, best).grade).toBe('best')
    }
    const range = rangeHands(f, { ...questionState(f, { line: [], hero: 0 })! }, 1, w, [])
    expect(range.length).toBeGreaterThan(100)
  })

  it('plays whole hands: the opponent acts, cards come, and every hand ends in a fold or a showdown', async () => {
    const rng = mulberry32(11)
    let decisions = 0
    const kinds = new Set<string>()
    for (let i = 0; i < 60; i++) {
      const hero = (i % 2) as 0 | 1
      const hands = dealHands(f, [w, w], hero, rng)!
      // A stand-in river solver: the hand goes straight to showdown on the river.
      let st = await playToHero(f, initialState(f), hands, hero, rng, async () => ({ root: { tag: 3 }, info: null }))
      while (st.node.tag === 0) {
        expect(st.node.player).toBe(hero)
        decisions++
        const node = st.node
        const n = handCount(f, hero)
        const a = weightedIndex(node.actions.map((_, k) => prob(node, n, k, hands[hero])), rng)
        st = await playToHero(f, advance(f, st, { action: a })!, hands, hero, rng, async () => ({ root: { tag: 3 }, info: null }))
      }
      const out = handOutcome(f, st, hands)
      kinds.add(out.kind)
      expect(out.pot).toBeGreaterThan(0)
      if (out.kind === 'showdown') expect(st.board.length).toBe(5)
      const cards = [...handCards(f, 0, hands[0]), ...handCards(f, 1, hands[1]), ...st.board]
      expect(new Set(cards).size).toBe(cards.length)
    }
    expect(decisions).toBeGreaterThan(60)
    expect(kinds.has('showdown')).toBe(true)
  })

  it('knows each river ahead when the deck is shuffled in advance', async () => {
    const rng = mulberry32(23)
    let rivers = 0
    let found = 0
    for (let i = 0; i < 40; i++) {
      const hero = (i % 2) as 0 | 1
      const hands = dealHands(f, [w, w], hero, rng)!
      const deal = deckDeal(shuffledDeck(f, hands, rng))
      const seen: string[] = []
      const solve: RiverSolve = async (s, card) => {
        seen.push(`${s.steps.map((x) => x.token).join('-')}/${card}`)
        return { root: { tag: 3 }, info: null }
      }
      let st = await playToHero(f, initialState(f), hands, hero, rng, solve, deal)
      while (st.node.tag === 0) {
        const ahead = riversAhead(f, st, hands, hero, deal, 1000).map((r) => `${r.st.steps.map((x) => x.token).join('-')}/${r.card}`)
        const node = st.node
        const n = handCount(f, hero)
        const a = weightedIndex(node.actions.map((_, k) => prob(node, n, k, hands[hero])), rng)
        const before = seen.length
        st = await playToHero(f, advance(f, st, { action: a })!, hands, hero, rng, solve, deal)
        if (seen.length > before && Math.min(st.stacks[0], st.stacks[1]) > 0) {
          rivers++
          if (ahead.includes(seen[seen.length - 1])) found++
        }
      }
      const cards = [...handCards(f, 0, hands[0]), ...handCards(f, 1, hands[1]), ...st.board]
      expect(new Set(cards).size).toBe(cards.length)
    }
    expect(rivers).toBeGreaterThan(5)
    expect(found).toBe(rivers)
  })
})
