import type { Rng } from '../poker/cards'
import { evaluate } from '../poker/evaluator'
import { CHIPS_PER_BB, handCards, handCount, type PfDecision, type PfFile } from './format'
import { actionLabel, advance, classOf, initialState, prob, type PfState } from './game'
import { HAND_TYPES, handType, type HandType } from './summary'
import { playToHero, weightedIndex, type RiverSolve } from './trainer'

// "Work it out": a river decision broken into the numbers behind it. On the river every number is
// exact: the opponent's range at this point (their preflop range times their own actions), your
// equity against it, how often they fold or call a bet (their solved strategy), and the solver's
// EV for each of your actions (from the river solve in the browser).

export type StepKind = 'beats' | 'needed' | 'evCall' | 'fold' | 'eqCalled' | 'evBet'

export interface Step {
  kind: StepKind
  question: string
  /** Exact answer: a share (0–1) when unit is '%', big blinds when 'bb'. */
  answer: number
  unit: '%' | 'bb'
  /** Within this is "close"; within twice this, "near". In the answer's own unit. */
  tolerance: number
  /** How the exact answer comes out, one line per point. */
  working: string[]
}

export interface RangeRead {
  /** Weighted combos in the opponent's range here, after your cards and the board are removed. */
  total: number
  beats: number
  ties: number
  loses: number
  /** Combos by hand type, split into the ones that beat you and the ones that do not. */
  byType: Record<HandType, { beats: number; other: number }>
}

/**
 * The opponent's range at this point against your hand: their preflop class weight × the
 * probability of their own actions so far, optionally × the probability of `then` (an action
 * index at `next`, the node after yours).
 */
export function readRange(
  f: PfFile,
  st: PfState,
  hero: 0 | 1,
  heroHand: number,
  weights: readonly [readonly number[], readonly number[]],
  then?: { node: PfDecision; action: number },
): RangeRead {
  const v = (1 - hero) as 0 | 1
  const mine = handCards(f, hero, heroHand)
  const dead = new Set([...st.board, ...mine])
  const myScore = evaluate([...st.board, ...mine])
  const out: RangeRead = {
    total: 0,
    beats: 0,
    ties: 0,
    loses: 0,
    byType: Object.fromEntries(HAND_TYPES.map((t) => [t, { beats: 0, other: 0 }])) as RangeRead['byType'],
  }
  const n = handCount(f, v)
  for (let j = 0; j < n; j++) {
    const c = handCards(f, v, j)
    if (dead.has(c[0]) || dead.has(c[1])) continue
    let w = weights[v][classOf(c[0], c[1])] * st.reach[v][j]
    if (then) w *= prob(then.node, n, then.action, j)
    if (w <= 1e-9) continue
    const s = evaluate([...st.board, ...c])
    out.total += w
    const t = handType(c, st.board)
    if (s > myScore) {
      out.beats += w
      out.byType[t].beats += w
    } else {
      if (s === myScore) out.ties += w
      else out.loses += w
      out.byType[t].other += w
    }
  }
  return out
}

/** Your equity against a range read: wins plus half the ties. */
export const equityOf = (r: RangeRead) => (r.total > 0 ? (r.loses + r.ties / 2) / r.total : 0)

const bb = (chips: number) => chips / CHIPS_PER_BB
const p0 = (x: number) => `${Math.round(x * 100)}%`
const bbText = (x: number) => `${x < 0 ? '−' : ''}${Math.abs(x).toFixed(1)}bb`
const TYPE_WORDS: Record<HandType, string> = {
  strong: 'two pair or better',
  top: 'top pairs',
  pair: 'other pairs',
  draw: 'missed draws',
  air: 'no pair',
}

/** "mostly two pair or better (12 combos) and top pairs (5 combos)". */
function describeTypes(r: RangeRead, side: 'beats' | 'other'): string {
  const list = HAND_TYPES.map((t) => ({ t, w: r.byType[t][side] }))
    .filter((x) => x.w >= 0.5)
    .sort((a, b) => b.w - a.w)
    .slice(0, 3)
  if (!list.length) return 'almost nothing'
  return list.map((x) => `${TYPE_WORDS[x.t]} (${x.w.toFixed(0)} combos)`).join(', ')
}

export interface WorkedSpot {
  facing: boolean
  steps: Step[]
  /** For a betting spot: the bet the steps use. */
  betAction?: number
}

/** Builds the steps for a river decision of `hero` holding `heroHand`. */
export function buildSteps(
  f: PfFile,
  st: PfState & { node: PfDecision },
  hero: 0 | 1,
  heroHand: number,
  weights: readonly [readonly number[], readonly number[]],
  names: [string, string],
): WorkedSpot {
  const v = (1 - hero) as 0 | 1
  const them = names[v]
  const node = st.node
  const potNow = st.pot + st.invested[0] + st.invested[1]
  const toCall = st.invested[v] - st.invested[hero]
  const read = readRange(f, st, hero, heroHand, weights)
  const behind = read.total > 0 ? (read.beats + read.ties / 2) / read.total : 0
  const eq = equityOf(read)
  const steps: Step[] = []

  steps.push({
    kind: 'beats',
    question:
      toCall > 0
        ? `First, read their range. What share of ${them}’s betting range here beats your hand?`
        : `First, read their range. What share of ${them}’s range here beats your hand?`,
    answer: behind,
    unit: '%',
    tolerance: 0.1,
    working: [
      `${them} gets here with about ${read.total.toFixed(0)} combos, after removing the ones your cards and the board block.`,
      `${read.beats.toFixed(0)} beat you: ${describeTypes(read, 'beats')}.`,
      `${(read.loses + read.ties).toFixed(0)} do not: ${describeTypes(read, 'other')}${read.ties >= 0.5 ? `, including ${read.ties.toFixed(0)} that tie` : ''}.`,
      `So ${p0(behind)} of the range beats you, and your equity is ${p0(eq)}${read.ties >= 0.5 ? ' (ties count half)' : ''}.`,
    ],
  })

  if (toCall > 0) {
    const need = toCall / (potNow + toCall)
    steps.push({
      kind: 'needed',
      question: `Next, the price. You must call ${bbText(bb(toCall))} to win a pot of ${bbText(bb(potNow))}. What equity do you need to break even?`,
      answer: need,
      unit: '%',
      tolerance: 0.02,
      working: [
        `Needed equity = call ÷ (pot after you call) = ${bbText(bb(toCall))} ÷ (${bbText(bb(potNow))} + ${bbText(bb(toCall))}) = ${p0(need)}.`,
        `You have ${p0(eq)}: ${eq > need + 0.01 ? 'more than enough' : eq < need - 0.01 ? 'not enough' : 'about the same, so calling and folding are worth about the same'}.`,
      ],
    })
    const ev = eq * bb(potNow + toCall) - bb(toCall)
    steps.push({
      kind: 'evCall',
      question: `Now put it together. What is calling worth, in big blinds, compared with folding (folding = 0)?`,
      answer: ev,
      unit: 'bb',
      tolerance: Math.max(0.3, 0.05 * bb(potNow + toCall)),
      working: [
        `EV(call) = equity × final pot − call = ${p0(eq)} × ${bbText(bb(potNow + toCall))} − ${bbText(bb(toCall))} = ${bbText(ev)}.`,
        `Calling ends the betting, so on the river this is exact: nothing can happen after you call.`,
      ],
    })
    return { facing: true, steps }
  }

  // A betting spot: use the bet the solution uses most with this hand, or else with the whole range.
  const n = handCount(f, hero)
  const bets = node.actions.map((a, i) => ({ a, i })).filter((x) => x.a.kind === 'bet' || x.a.kind === 'allin' || x.a.kind === 'raise')
  if (!bets.length) return { facing: false, steps }
  const mineBet = bets.map((x) => prob(node, n, x.i, heroHand))
  let pickI = mineBet.indexOf(Math.max(...mineBet))
  if (mineBet[pickI] < 0.05) {
    // The hand never bets: use the size the range bets most.
    const tot = bets.map((x) => {
      let s = 0
      for (let h = 0; h < n; h++) s += weights[hero][classOf(...handCards(f, hero, h))] * st.reach[hero][h] * prob(node, n, x.i, h)
      return s
    })
    pickI = tot.indexOf(Math.max(...tot))
  }
  const betAction = bets[pickI].i
  const after = advance(f, st, { action: betAction })!
  const reply = after.node as PfDecision
  const B = after.invested[hero] - st.invested[hero]
  const label = actionLabel(node.actions[betAction], st, hero).toLowerCase()
  const share = (pred: (k: string) => boolean) =>
    reply.actions.reduce((s, a, i) => (pred(a.kind) ? s + readRange(f, st, hero, heroHand, weights, { node: reply, action: i }).total : s), 0)
  const fold = share((k) => k === 'fold') / read.total
  const raise = share((k) => k === 'raise' || k === 'allin') / read.total
  const callI = reply.actions.findIndex((a) => a.kind === 'call')
  const called = callI >= 0 ? readRange(f, st, hero, heroHand, weights, { node: reply, action: callI }) : null
  const callShare = called ? called.total / read.total : 0
  const eqc = called ? equityOf(called) : 0

  steps.push({
    kind: 'fold',
    question: `Suppose you ${label}. How often does ${them} fold?`,
    answer: fold,
    unit: '%',
    tolerance: 0.1,
    working: [
      `Facing ${label}, ${them} folds ${p0(fold)}, calls ${p0(callShare)}${raise >= 0.005 ? ` and raises ${p0(raise)}` : ''} (their solved strategy, over the range that reaches here).`,
      `A pure bluff needs folds of ${bbText(bb(B))} ÷ (${bbText(bb(potNow))} + ${bbText(bb(B))}) = ${p0(B / (potNow + B))} to break even.`,
    ],
  })
  if (called) {
    steps.push({
      kind: 'eqCalled',
      question: `When ${them} calls, what is your equity against the hands that call?`,
      answer: eqc,
      unit: '%',
      tolerance: 0.1,
      working: [
        `${them} calls with about ${called.total.toFixed(0)} combos.`,
        `${called.beats.toFixed(0)} beat you: ${describeTypes(called, 'beats')}. The rest: ${describeTypes(called, 'other')}.`,
        `Against the whole range you had ${p0(eq)}; against the calls you have ${p0(eqc)}. ${eqc < eq ? 'Worse hands fold and better hands call, so a bet is called by a stronger range.' : 'Their calls are weak enough that you stay ahead.'}`,
      ],
    })
  }
  const evBet = fold * bb(potNow) + callShare * (eqc * bb(potNow + 2 * B) - bb(B)) - raise * bb(B)
  steps.push({
    kind: 'evBet',
    question: `So what is betting worth, in big blinds (counting the chips you put in from now)?${raise >= 0.005 ? ' Treat their raises as you folding.' : ''}`,
    answer: evBet,
    unit: 'bb',
    tolerance: Math.max(0.3, 0.05 * bb(potNow + 2 * B)),
    working: [
      `When they fold you win the ${bbText(bb(potNow))} pot: ${p0(fold)} × ${bbText(bb(potNow))} = ${bbText(fold * bb(potNow))}.`,
      `When they call: ${p0(callShare)} × (${p0(eqc)} × ${bbText(bb(potNow + 2 * B))} − ${bbText(bb(B))}) = ${bbText(callShare * (eqc * bb(potNow + 2 * B) - bb(B)))}.`,
      ...(raise >= 0.005
        ? [
            `When they raise and you fold: ${p0(raise)} × −${bbText(bb(B))} = ${bbText(-raise * bb(B))}.`,
            'The solver’s EV of betting below also counts how you play against raises (a strong hand calls and gets paid), so it can be higher.',
          ]
        : []),
      `Total: ${bbText(evBet)}. Compare it with checking, which the solver values below.`,
    ],
  })
  return { facing: false, steps, betAction }
}

/** How close an estimate is: within the tolerance, within twice it, or off. */
export function gradeStep(step: Step, given: number): 'close' | 'near' | 'off' {
  const err = Math.abs(given - step.answer)
  return err <= step.tolerance + 1e-9 ? 'close' : err <= 2 * step.tolerance + 1e-9 ? 'near' : 'off'
}

/**
 * Deals a hand and plays it (both players following the solved strategy for their own cards) to
 * the hero's first river decision. Returns null if the hand ended earlier.
 */
export async function playToRiver(
  f: PfFile,
  hands: [number, number],
  hero: 0 | 1,
  rng: Rng,
  solve: RiverSolve,
  opts: { facing?: boolean } = {},
): Promise<(PfState & { node: PfDecision }) | null> {
  let st = initialState(f)
  for (let guard = 0; guard < 32; guard++) {
    st = await playToHero(f, st, hands, hero, rng, solve)
    if (st.node.tag !== 0) return null
    const node = st.node
    const n = handCount(f, hero)
    if (st.street === 'river') {
      const here = st as PfState & { node: PfDecision }
      // First to act with a hand that sometimes checks: usually check and see whether they bet, so
      // spots facing a bet come up about as often as spots with the option to bet.
      const ci = node.actions.findIndex((a) => a.kind === 'check')
      if (opts.facing && ci >= 0 && prob(node, n, ci, hands[hero]) >= 0.05 && rng() < 0.85) {
        const next = await playToHero(f, advance(f, st, { action: ci })!, hands, hero, rng, solve)
        if (next.node.tag === 0 && next.street === 'river' && next.invested[1 - hero] > next.invested[hero]) return next as PfState & { node: PfDecision }
      }
      return here
    }
    const a = weightedIndex(
      node.actions.map((_, i) => prob(node, n, i, hands[hero])),
      rng,
    )
    st = advance(f, st, { action: Math.max(0, a) })!
  }
  return null
}
