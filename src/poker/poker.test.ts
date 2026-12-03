import { describe, expect, it } from 'vitest'
import { mulberry32, parseCards } from './cards'
import { handVsHand, handVsRange, hitProbability, outsVersus } from './equity'
import { categoryOf, describeHand, evaluate } from './evaluator'
import {
  alpha,
  alphaRaise,
  betLadder,
  bluffShare,
  bluffsPerValue,
  evBluff,
  evCall,
  geometricFraction,
  impliedOddsNeeded,
  mdf,
  realisedValue,
  requiredEquity,
  valueShareMultiStreet,
} from './math'
import { HAND_CLASSES, countCombos, parseRange, rangeCombos, rangeToString } from './range'
import {
  akqEV,
  akqEquilibrium,
  bestCallResponse,
  clairvoyanceEV,
  clairvoyanceEquilibrium,
  clairvoyanceExploitability,
  rpsExploitability,
} from './toygames'

const ev = (s: string) => evaluate(parseCards(s))

describe('evaluator', () => {
  it('ranks every category in order', () => {
    const hands = [
      'AsKd9c7h3s2d4c', // ace high
      'AsAd9c7h3s2dJc', // pair
      'AsAd9c9h3s2dJc', // two pair
      'AsAdAc7h3s2dJc', // trips
      '5s6d7c8h9s2dJc', // straight
      'AsKs9s7s3s2dJc', // flush
      'AsAdAc7h7s2dJc', // full house
      'AsAdAcAh3s2dJc', // quads
      '5s6s7s8s9s2dJc', // straight flush
    ].map(ev)
    hands.forEach((h, i) => expect(categoryOf(h)).toBe(i))
    for (let i = 1; i < hands.length; i++) expect(hands[i]).toBeGreaterThan(hands[i - 1])
  })

  it('handles the wheel and the broadway straight', () => {
    const wheel = ev('As2d3c4h5sKdQc')
    const six = ev('2d3c4h5s6dKdQc')
    expect(categoryOf(wheel)).toBe(4)
    expect(six).toBeGreaterThan(wheel)
    expect(describeHand(wheel)).toBe('Straight, Five-high')
    expect(describeHand(ev('AsKsQsJsTs2d3c'))).toBe('Royal flush')
  })

  it('breaks ties with kickers and picks the best five of seven', () => {
    expect(ev('AsAdKc7h3s2d4c')).toBeGreaterThan(ev('AsAdQc7h3s2d4c'))
    // Three pairs: the best two pair plus the highest remaining card
    expect(describeHand(ev('AsAdKcKh7s7dQc'))).toBe('Two pair, Aces and Kings')
    expect(ev('AsAdKcKh7s7dQc')).toBe(ev('AsAdKcKh2s3dQc'))
    // Two sets make a full house
    expect(describeHand(ev('AsAdAcKhKsKd2c'))).toBe('Full house, Aces full of Kings')
    // Board plays: identical boards tie
    expect(ev('2c3dAsKsQsJsTs')).toBe(ev('4c5dAsKsQsJsTs'))
  })
})

describe('equity', () => {
  it('matches known hand-versus-hand numbers', () => {
    // Overpair against a set on a dry flop: two outs plus runner-runner
    const overpair = handVsHand(parseCards('AsAd'), parseCards('KsKd'), parseCards('Kc7h2s'))
    expect(overpair.equity).toBeLessThan(0.12)
    // AA vs KK before the flop is about 82%
    const pre = handVsHand(parseCards('AsAd'), parseCards('KsKd'), [], { samples: 40000, rng: mulberry32(7) })
    expect(pre.equity).toBeGreaterThan(0.8)
    expect(pre.equity).toBeLessThan(0.84)
    // Flush draw + overcards vs top pair on the flop: roughly a coin flip
    const draw = handVsHand(parseCards('AhKh'), parseCards('QsJd'), parseCards('Qh7h2c'))
    expect(draw.equity).toBeGreaterThan(0.5)
    expect(draw.equity).toBeLessThan(0.58)
  })

  it('counts outs', () => {
    // Nut flush draw vs a set: 9 hearts remain, but the 2h pairs the board and fills villain up
    const outs = outsVersus(parseCards('AhKh'), parseCards('QsQd'), parseCards('Qh7h2c'))
    expect(outs.length).toBe(8)
    // Open-ended straight draw vs top pair, no overcards: 8 outs
    expect(outsVersus(parseCards('9c8c'), parseCards('AsKd'), parseCards('Ah7d6s')).length).toBe(8)
  })

  it('computes hit probabilities', () => {
    expect(hitProbability(9, 47, 1)).toBeCloseTo(0.1915, 3)
    expect(hitProbability(9, 46, 1)).toBeCloseTo(0.1957, 3)
    expect(hitProbability(9, 47, 2)).toBeCloseTo(0.3497, 3)
    expect(hitProbability(8, 47, 2)).toBeCloseTo(0.3145, 3)
    expect(hitProbability(4, 47, 2)).toBeCloseTo(0.1647, 3)
  })

  it('computes equity against a range on the flop', () => {
    const range = rangeCombos(parseRange('QQ+,AKs'))
    const r = handVsRange(parseCards('7s7d'), range, parseCards('7c8h2s'))
    expect(r.equity).toBeGreaterThan(0.85)
  })
})

describe('ranges', () => {
  it('has 169 classes and 1326 combos', () => {
    expect(HAND_CLASSES.length).toBe(169)
    expect(countCombos(parseRange('22+,A2s+,K2s+,Q2s+,J2s+,T2s+,92s+,82s+,72s+,62s+,52s+,42s+,32s,A2o+,K2o+,Q2o+,J2o+,T2o+,92o+,82o+,72o+,62o+,52o+,42o+,32o'))).toBe(1326)
  })

  it('parses plus, spans and weights', () => {
    expect(countCombos(parseRange('TT+,AQs+,AKo'))).toBe(50)
    expect(countCombos(parseRange('76s-54s'))).toBe(12)
    expect(countCombos(parseRange('99-66'))).toBe(24)
    expect(countCombos(parseRange('A5s-A2s'))).toBe(16)
    expect(countCombos(parseRange('AK'))).toBe(16)
    expect(countCombos(parseRange('A5s:0.5'))).toBe(2)
    expect(rangeToString(parseRange('AA,A5s:0.5'))).toBe('AA,A5s:0.5')
    expect(() => parseRange('AKx')).toThrow()
  })

  it('removes blocked combos', () => {
    const dead = parseCards('As7d2c')
    expect(countCombos(parseRange('AK'), dead)).toBe(12)
    expect(countCombos(parseRange('AA'), dead)).toBe(3)
    expect(countCombos(parseRange('77'), dead)).toBe(3)
  })
})

describe('betting math', () => {
  it('pot odds and EV', () => {
    expect(requiredEquity(100, 50)).toBeCloseTo(0.25)
    expect(requiredEquity(100, 100)).toBeCloseTo(1 / 3)
    expect(evCall(100, 50, 0.3)).toBeCloseTo(10)
    expect(evBluff(100, 75, 0.5)).toBeCloseTo(12.5)
    expect(alpha(100, 75)).toBeCloseTo(0.4286, 4)
    expect(impliedOddsNeeded(100, 50, 4 / 46)).toBeCloseTo(375)
  })

  it('MDF, alpha and bluff ratios by size', () => {
    expect(mdf(100, 33.3333)).toBeCloseTo(0.75, 3)
    expect(mdf(100, 50)).toBeCloseTo(2 / 3)
    expect(mdf(100, 200)).toBeCloseTo(1 / 3)
    expect(bluffShare(100, 100)).toBeCloseTo(1 / 3)
    expect(bluffShare(100, 50)).toBeCloseTo(0.25)
    expect(bluffsPerValue(100, 100)).toBeCloseTo(0.5)
    expect(bluffsPerValue(10, 7) * 5).toBeCloseTo(2.06, 2)
    expect(alphaRaise(100, 60, 200)).toBeCloseTo(0.5556, 4)
  })

  it('multi-street ratios and geometric sizing', () => {
    expect(valueShareMultiStreet(1, 1)).toBeCloseTo(0.6667, 4)
    expect(valueShareMultiStreet(1, 2)).toBeCloseTo(0.4444, 4)
    expect(valueShareMultiStreet(1, 3)).toBeCloseTo(0.2963, 4)
    expect(geometricFraction(5.5, 97.5, 3)).toBeCloseTo(1.16, 2)
    expect(geometricFraction(5.5, 97.5, 2)).toBeCloseTo(2.52, 2)
    expect(geometricFraction(23, 89, 3)).toBeCloseTo(0.53, 2)
    const ladder = betLadder(5.5, geometricFraction(5.5, 97.5, 3), 3)
    expect(ladder.reduce((s, x) => s + x.bet, 0)).toBeCloseTo(97.5)
    expect(realisedValue(0.35, 0.7, 5.5)).toBeCloseTo(1.3475)
  })
})

describe('toy games', () => {
  it('solves the clairvoyance game', () => {
    const g = { pot: 100, bet: 100, valueFraction: 0.5 }
    const eq = clairvoyanceEquilibrium(g)
    expect(eq.callFreq).toBeCloseTo(0.5)
    expect(eq.bluffFreq).toBeCloseTo(0.5) // one bluff for every two value hands
    expect(eq.bettorEV).toBeCloseTo(75)
    expect(clairvoyanceEquilibrium({ pot: 100, bet: 200, valueFraction: 0.5 }).bettorEV).toBeCloseTo(83.33, 2)
    // At equilibrium neither side can be exploited
    const x = clairvoyanceExploitability(g, eq)
    expect(x.bettorLoss).toBeCloseTo(0)
    expect(x.callerLoss).toBeCloseTo(0)
    // Over-bluffing is punished by always calling
    expect(bestCallResponse(g, 1).callFreq).toBe(1)
    expect(clairvoyanceExploitability(g, { bluffFreq: 1, callFreq: 0.5 }).bettorLoss).toBeGreaterThan(0)
    // Both EVs sum to the pot
    const e = clairvoyanceEV(g, { bluffFreq: 0.3, callFreq: 0.8 })
    expect(e.bettor + e.caller).toBeCloseTo(100)
  })

  it('caps bluffs when there is not enough air', () => {
    const eq = clairvoyanceEquilibrium({ pot: 100, bet: 100, valueFraction: 0.9 })
    expect(eq.bluffFreq).toBe(1)
    expect(eq.callFreq).toBe(0)
    expect(eq.bettorEV).toBe(100)
  })

  it('solves the AKQ game', () => {
    const g = { pot: 2, bet: 1 }
    const eq = akqEquilibrium(g)
    expect(eq.bluffQ).toBeCloseTo(1 / 3)
    expect(eq.callK).toBeCloseTo(1 / 3)
    const base = akqEV(g, eq)
    // Neither player gains by deviating alone
    for (const b of [0, 0.5, 1]) expect(akqEV(g, { bluffQ: b, callK: eq.callK })).toBeLessThanOrEqual(base + 1e-9)
    for (const c of [0, 0.5, 1]) expect(akqEV(g, { bluffQ: eq.bluffQ, callK: c })).toBeGreaterThanOrEqual(base - 1e-9)
    // Never betting just splits showdowns: player 1 wins the pot half the time
    expect(akqEV(g, { bluffQ: 0, callK: 0 })).toBeCloseTo(1)
    expect(base).toBeGreaterThan(1)
    expect(akqEquilibrium({ pot: 2, bet: 3 })).toEqual({ bluffQ: 0, callK: 0 })
  })

  it('measures rock-paper-scissors exploitability', () => {
    expect(rpsExploitability([1 / 3, 1 / 3, 1 / 3]).ev).toBeCloseTo(0)
    const x = rpsExploitability([0.4, 0.3, 0.3])
    expect(x.reply).toBe('paper')
    expect(x.ev).toBeCloseTo(0.1)
  })
})
