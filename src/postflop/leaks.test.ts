import { describe, expect, it } from 'vitest'
import { parseCards } from '../poker/cards'
import type { PfAction, PfDecision, PfKind } from './format'
import type { PfState, PfStep, Street } from './game'
import {
  MIN_TRUST,
  decisionRecord,
  drillPreset,
  groupRows,
  leakOf,
  leakRows,
  situationLabel,
  situationOf,
  spotRoles,
  summarize,
  type PfDecisionRec,
} from './leaks'
import { evResult, evShortfall, type PfGraded } from './trainer'

/**
 * A line written street by street, OOP acting first on each street: "x b30 c | x" is check, bet
 * 30 chips, call on the flop, then a check on the turn. Returns the steps, street and this street's
 * investments, as situationOf reads them.
 */
function line(text: string): Pick<PfState, 'steps' | 'street' | 'invested'> {
  const parts = text.split('|').map((p) => p.trim().split(/\s+/).filter(Boolean))
  const steps: PfStep[] = []
  const names: Street[] = ['flop', 'turn', 'river']
  let invested: [number, number] = [0, 0]
  parts.forEach((acts, si) => {
    if (si > 0) {
      steps.push({ kind: 'card', card: si, token: 'Xx' })
      invested = [0, 0]
    }
    acts.forEach((t, i) => {
      const player = (i % 2) as 0 | 1
      const kind: PfKind = t === 'x' ? 'check' : t === 'c' ? 'call' : t === 'f' ? 'fold' : t[0] === 'b' ? 'bet' : 'raise'
      const amount = kind === 'bet' || kind === 'raise' ? Number(t.slice(1)) : 0
      if (kind === 'call') invested[player] = invested[1 - player]
      if (amount) invested[player] = amount
      steps.push({ kind: 'action', player, action: { kind, amount }, index: 0, token: t, label: t })
    })
  })
  return { steps, street: names[parts.length - 1], invested: [...invested] as [number, number] }
}
/** Who acts next on the line's current street (OOP first). */
const next = (text: string) => ((text.split('|').pop()!.trim().split(/\s+/).filter(Boolean).length % 2) as 0 | 1)
const sit = (text: string, aggressor: 0 | 1) => situationOf(line(text), next(text), aggressor)

describe('spots', () => {
  it('reads the seats and the last preflop raiser from the spot id', () => {
    expect(spotRoles('srp-btn-bb')).toEqual({ oop: 'BB', ip: 'BTN', aggressor: 1 })
    expect(spotRoles('3bp-bb-btn')).toEqual({ oop: 'BB', ip: 'BTN', aggressor: 0 })
    expect(spotRoles('4bp-co-btn')).toEqual({ oop: 'CO', ip: 'BTN', aggressor: 0 })
    expect(spotRoles('srp-sb-bb')).toEqual({ oop: 'SB', ip: 'BB', aggressor: 0 })
    expect(spotRoles('srp-btn-sb')).toEqual({ oop: 'SB', ip: 'BTN', aggressor: 1 })
    expect(spotRoles('custom/0123456789abcdef')).toBeNull()
  })
})

describe('situations', () => {
  // IP raised preflop (BTN vs BB): aggressor 1. OOP raised (BB 3-bet vs BTN): aggressor 0.
  it('names the flop decisions', () => {
    expect(sit('x', 1)).toBe('flop:cbet')
    expect(sit('', 0)).toBe('flop:cbet')
    expect(sit('x b20', 1)).toBe('flop:vsCbet')
    expect(sit('b20', 0)).toBe('flop:vsCbet')
    expect(sit('', 1)).toBe('flop:lead')
    expect(sit('x', 0)).toBe('flop:checkedTo')
    expect(sit('b20', 1)).toBe('flop:vsCallerBet')
    expect(sit('x b20', 0)).toBe('flop:vsCallerBet')
    expect(sit('x b20 r60', 1)).toBe('flop:vsRaise')
    expect(sit('b20 r60', 0)).toBe('flop:vsRaise')
    expect(situationOf(line('x'), 1, null)).toBe('flop:other')
  })
  it('names the turn and river decisions by what happened on the street before', () => {
    // BTN (IP) c-bet, called: BTN barrels; BB faces the barrel.
    expect(sit('x b20 c | x', 1)).toBe('turn:barrel')
    expect(sit('x b20 c | x b40', 1)).toBe('turn:vsBarrel')
    expect(sit('x b20 c | x b40 c | x b90', 1)).toBe('river:vsBarrel')
    // BB, having called, acts first, or BTN checks back to it after betting the flop.
    expect(sit('x b20 c |', 1)).toBe('turn:afterCall')
    // OOP raiser (aggressor 0) bets, IP calls, OOP checks the turn: IP called and is checked to.
    expect(sit('b20 c | x', 0)).toBe('turn:afterCall')
    // Checked through.
    expect(sit('x x |', 1)).toBe('turn:checked')
    expect(sit('x x | x', 1)).toBe('turn:checked')
    expect(sit('x x | b30', 1)).toBe('turn:vsBetAfterCheck')
    expect(sit('x x | x b30', 0)).toBe('turn:vsBetAfterCheck')
    expect(sit('x b20 c | x x | x b50', 1)).toBe('river:vsBetAfterCheck')
    // A raise after your barrel.
    expect(sit('x b20 c | x b40 r120', 1)).toBe('turn:vsRaise')
    // The caller leads into the player who bet the last street.
    expect(sit('x b20 c | b40', 1)).toBe('turn:other')
    // A check-raised flop that was called: the raiser of the flop (OOP) made its last bet.
    expect(sit('x b20 r60 c |', 1)).toBe('turn:barrel')
  })
  it('labels situations with their street', () => {
    expect(situationLabel('flop:cbet')).toBe('Flop: c-bet decision')
    expect(situationLabel('river:vsBarrel')).toBe('River: facing a barrel')
    expect(situationLabel('turn:other')).toBe('Other turn spots')
  })
})

describe('leaks', () => {
  it('names what went wrong from the action taken and the best one', () => {
    expect(leakOf(true, 'fold', 'call', 1, 10)).toBe('foldCont')
    expect(leakOf(true, 'fold', 'raise', 1, 10)).toBe('foldCont')
    expect(leakOf(true, 'call', 'fold', 1, 10)).toBe('contFold')
    expect(leakOf(true, 'raise', 'fold', 1, 10)).toBe('contFold')
    expect(leakOf(true, 'call', 'raise', 1, 10)).toBe('callRaise')
    expect(leakOf(true, 'allin', 'call', 1, 10)).toBe('raiseCall')
    expect(leakOf(false, 'check', 'bet', 1, 10)).toBe('checkBet')
    expect(leakOf(false, 'bet', 'check', 1, 10)).toBe('betCheck')
    expect(leakOf(false, 'bet', 'bet', 1, 10)).toBe('size')
    expect(leakOf(true, 'raise', 'raise', 1, 10)).toBe('size')
  })
  it('calls small losses fine and needs EVs', () => {
    expect(leakOf(true, 'fold', 'call', 0.05, 10)).toBe('fine')
    // The band grows with the pot: 0.2% of a 100bb pot.
    expect(leakOf(true, 'fold', 'call', 0.15, 100)).toBe('fine')
    expect(leakOf(true, 'fold', 'call', 0.25, 100)).toBe('foldCont')
    expect(leakOf(true, 'fold', 'call', null, 10)).toBeNull()
  })
})

describe('decision records', () => {
  const node = (actions: PfAction[]): PfDecision => ({ tag: 0, player: 1, actions, strategy: new Uint8Array(actions.length), children: [] })
  it('records the situation, leak, hand type, sizes and pot', () => {
    // BTN vs BB on Ks7h2d, BB checked, BTN (hero, IP) with AcKd checks where betting 33% was best.
    const l = line('x')
    const st = {
      ...l,
      node: node([
        { kind: 'check', amount: 0 },
        { kind: 'bet', amount: 18 },
      ]),
      board: parseCards('Ks7h2d'),
      pot: 55,
      stacks: [975, 975],
      reach: [new Float64Array(0), new Float64Array(0)],
    } as PfState & { node: PfDecision }
    const graded: PfGraded = { grade: 'mistake', freq: 0.1, sizeOnly: false, mix: [0.1, 0.9], basis: 'ev', evs: [1, 1.4], best: 1, evLoss: 0.4 }
    const r = decisionRecord('single', { spot: 'srp-btn-bb', st, hero: 1, heroCards: parseCards('AcKd'), action: 0, graded }, 123)
    expect(r).toEqual({ d: 123, m: 'single', sp: 'srp-btn-bb', h: 1, s: 'flop', sit: 'flop:cbet', lk: 'checkBet', fb: false, ht: 'top', a: 'check', b: 'bet', bs: 0.33, l: 0.4, p: 5.5 })
  })
})

// ---------- Aggregation ----------

let seq = 0
const rec = (over: Partial<PfDecisionRec>): PfDecisionRec => ({
  d: seq++,
  m: 'single',
  sp: 'srp-btn-bb',
  h: 0,
  s: 'flop',
  sit: 'flop:vsCbet',
  lk: 'fine',
  fb: true,
  ht: 'air',
  a: 'call',
  b: 'call',
  l: 0,
  p: 5,
  ...over,
})
const times = (n: number, over: Partial<PfDecisionRec>) => Array.from({ length: n }, () => rec(over))

describe('weak-spot aggregation', () => {
  it('summarizes EV lost per decision over decisions with EVs', () => {
    const s = summarize([rec({ l: 1, p: 10 }), rec({ l: 0, p: 10 }), rec({ l: null })])
    expect(s).toEqual({ n: 3, evN: 2, perDec: 0.5, potShare: 0.05 })
  })

  it('ranks leaks by total EV lost, with shares of the decisions where they could happen', () => {
    const recs = [
      // Facing a bet 20 times: folded 9 times when continuing was better (1bb each).
      ...times(9, { lk: 'foldCont', a: 'fold', b: 'call', l: 1, ht: 'pair' }),
      ...times(11, { fb: true }),
      // Not facing a bet 10 times: checked 8 times when betting was better (2bb each).
      ...times(8, { fb: false, sit: 'flop:cbet', a: 'check', b: 'bet', lk: 'checkBet', l: 2, ht: 'top' }),
      ...times(2, { fb: false, sit: 'flop:cbet', a: 'bet', b: 'bet', as: 0.33, bs: 0.33 }),
      // A big but rare one: too few to trust, ranked after the others.
      ...times(2, { fb: false, sit: 'flop:cbet', a: 'bet', b: 'check', lk: 'betCheck', l: 20, as: 0.75 }),
      // No EVs: left out of the leaks.
      rec({ lk: null, l: null, a: 'fold' }),
    ]
    const rows = leakRows(recs)
    expect(rows.map((r) => r.leak)).toEqual(['checkBet', 'foldCont', 'betCheck'])
    const fold = rows.find((r) => r.leak === 'foldCont')!
    expect([fold.n, fold.of, fold.lost, fold.avg, fold.few]).toEqual([9, 20, 9, 1, false])
    expect(fold.share).toBeCloseTo(9 / 20)
    expect(fold.handTypes).toEqual([{ type: 'pair', n: 9 }])
    const check = rows[0]
    expect([check.n, check.of, check.lost]).toEqual([8, 12, 16])
    expect(rows[2].few).toBe(true)
    expect(rows[2].lost).toBe(40)
  })

  it('groups by situation, ranked by EV lost per decision, too-few groups last', () => {
    const recs = [
      ...times(10, { sit: 'flop:vsCbet', l: 0.1 }),
      ...times(MIN_TRUST, { sit: 'turn:vsBarrel', s: 'turn', l: 0.5, lk: 'contFold' }),
      ...times(MIN_TRUST - 1, { sit: 'river:vsBarrel', s: 'river', l: 3, lk: 'foldCont' }),
      // Decisions without EVs count as decisions but not towards trust.
      ...times(5, { sit: 'flop:cbet', l: null, lk: null }),
    ]
    const rows = groupRows(recs, (r) => r.sit)
    expect(rows.map((r) => [r.key, r.few])).toEqual([
      ['turn:vsBarrel', false],
      ['flop:vsCbet', false],
      ['river:vsBarrel', true],
      ['flop:cbet', true],
    ])
    expect(rows[0].perDec).toBeCloseTo(0.5)
    expect(rows[0].lost).toBeCloseTo(0.5 * MIN_TRUST)
    expect(rows[0].topLeak).toBe('contFold')
    expect(rows[1].topLeak).toBeNull()
    expect(rows[3].n).toBe(5)
    expect(rows[3].evN).toBe(0)
  })

  it('aims a drill at a group: its costliest spots, seats and streets; rivers open full hands', () => {
    const recs = [...times(3, { sp: 'srp-co-bb', l: 2, h: 1, s: 'turn' }), ...times(3, { sp: 'srp-btn-bb', l: 0.1, h: 1, s: 'turn' })]
    expect(drillPreset(recs)).toEqual({ drill: 'single', spots: ['srp-co-bb', 'srp-btn-bb'], seats: ['ip'], streets: ['turn'] })
    expect(drillPreset(times(2, { s: 'river', sp: '3bp-bb-btn' }))).toEqual({ drill: 'full', spots: ['3bp-bb-btn'], seats: ['oop'], streets: ['flop'] })
  })
})

describe('EV result of a hand', () => {
  it('is the first decision’s best EV, minus EV lost along the way, minus chips already in', () => {
    // 2.5bb preflop; worth 3bb at the flop; gave up 0.5bb on the turn and 0.25bb on the river.
    expect(evResult([{ bestEv: 3, evLoss: 0, investedBefore: 2.5 }, { bestEv: 1, evLoss: 0.5, investedBefore: 6 }, { evLoss: 0.25, investedBefore: 9 }])).toBeCloseTo(-0.25)
    // A decision with no EVs adds no loss.
    expect(evResult([{ bestEv: 3, evLoss: 0.1, investedBefore: 2.5 }, { investedBefore: 6 }])).toBeCloseTo(0.4)
    // No EVs at the first decision, or no decision: unknown.
    expect(evResult([{ investedBefore: 2.5 }, { bestEv: 1, evLoss: 0, investedBefore: 5 }])).toBeNull()
    expect(evResult([])).toBeNull()
  })

  it('measures the EV given up against the best possible EV of the hand', () => {
    // Worth 3bb at the first decision with every decision played best; 0.75bb given up over the hand.
    expect(evShortfall([{ bestEv: 3, evLoss: 0, investedBefore: 2.5 }, { bestEv: 1, evLoss: 0.5, investedBefore: 6 }, { evLoss: 0.25, investedBefore: 9 }])).toEqual({ max: 3, lost: 0.75 })
    // Rounding noise below zero counts as nothing to win.
    expect(evShortfall([{ bestEv: -0.001, evLoss: 0, investedBefore: 2.5 }])!.max).toBe(0)
    expect(evShortfall([{ investedBefore: 2.5 }])).toBeNull()
    expect(evShortfall([])).toBeNull()
  })
})
