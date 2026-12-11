import { mulberry32, type Card } from '../poker/cards'
import { handVsRange } from '../poker/equity'
import { HAND_CLASSES, classCombos, rangeCombos, type Range } from '../poker/range'
import {
  COMBOS,
  actionLabel,
  actionTotals,
  childKey,
  rangeAt,
  type PreflopAction,
  type PreflopSolution,
} from './data'

// A longer, data-driven explanation of one trainer answer. Everything here is read from the
// solution or computed from it (EVs, frequencies, ranges, equity); nothing is hand-written per spot.

export interface ActionWhy {
  index: number
  label: string
  /** How often the solution takes this action with this hand. */
  freq: number
  /** EV in bb relative to folding, if the solution has per-action EVs. */
  ev?: number
  /** For raises: how often every remaining player folds, over their whole ranges (card removal ignored). */
  allFold?: number
  /** For all-ins: equity against the hands that call, with this exact hand. */
  equityWhenCalled?: number
  /** The player who would respond. */
  responder?: string
}

export interface Explanation {
  /** Share of the hero's range here that does not fold. */
  continueShare?: number
  hand: string
  actions: ActionWhy[]
  bestIndex: number
  /** Gap in EV between the best and second-best action, bb. */
  margin?: number
  /** Share of the hands that continue here with a higher best EV than this hand: 0 = the best of them. */
  rankFromTop?: number
  /** Equity needed to call, from pot odds alone. */
  callPrice?: number
  /** Nearby grid hands still in range, and their main play. */
  neighbours: { hand: string; text: string }[]
  /** Card removal: how the hero's cards change the responder's premium combos. */
  blockers?: { responder: string; before: number; after: number; names: string }
  /** Plain-language reasons, most important first. */
  points: string[]
}

const PREMIUMS = ['AA', 'KK', 'QQ', 'AKs', 'AKo']
const pct = (x: number) => `${Math.round(x * 100)}%`
const bb = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(2)}bb`

/** Probability that every player left to act folds after `key`, and the first player to respond. */
function foldThrough(s: PreflopSolution, key: string, hero: string): { p: number; responder?: string } {
  let p = 1
  let cur = key
  let responder: string | undefined
  for (let guard = 0; guard < 8; guard++) {
    const node = s.nodes[cur]
    if (!node || node.actor === hero) break
    responder ??= node.actor
    const fi = node.actions.findIndex((a) => a.kind === 'fold')
    if (fi < 0) return { p: 0, responder }
    p *= actionTotals(s, cur).freq[fi]
    cur = childKey(cur, node.actions[fi].id)
  }
  return { p, responder }
}

function mainPlay(s: PreflopSolution, key: string, h: number): string {
  const node = s.nodes[key]
  const row = node.strategy[h]
  const parts = node.actions
    .map((a, i) => ({ a, f: row[i] }))
    .filter((x) => x.f >= 0.1)
    .sort((x, y) => y.f - x.f)
    .map((x) => `${actionLabel(x.a, node).toLowerCase()} ${pct(x.f)}`)
  return parts.join(', ')
}

export function explain(s: PreflopSolution, key: string, h: number, cards: readonly Card[]): Explanation {
  const node = s.nodes[key]
  const hero = node.actor
  const row = node.strategy[h]
  const aev = node.actionEv?.[h]
  const reach = rangeAt(s, key, hero)

  const actions: ActionWhy[] = node.actions.map((a: PreflopAction, i) => {
    const why: ActionWhy = { index: i, label: actionLabel(a, node), freq: row[i], ev: aev?.[i] }
    if (a.kind === 'raise' || a.kind === 'allin') {
      const next = childKey(key, a.id)
      const ft = foldThrough(s, next, hero)
      why.allFold = ft.p
      why.responder = ft.responder
      const resp = ft.responder ? s.nodes[next] : undefined
      // Equity when called: only for a heads-up all-in, where the response is call or fold.
      if (a.kind === 'allin' && resp && resp.actor === ft.responder) {
        const ci = resp.actions.findIndex((x) => x.kind === 'call')
        if (ci >= 0) {
          const theirs = rangeAt(s, next, resp.actor)
          const callers = new Float32Array(169) as Range
          for (let c = 0; c < 169; c++) callers[c] = theirs[c] * resp.strategy[c][ci]
          const combos = rangeCombos(callers, cards)
          if (combos.length) {
            why.equityWhenCalled = handVsRange(cards, combos, [], { samples: 6000, rng: mulberry32(h * 977 + 13) }).equity
          }
        }
      }
    }
    return why
  })

  // Best by EV when available (among actions the solution uses), otherwise by frequency.
  const used = actions.filter((a) => a.freq > 0.001)
  const byEv = aev ? [...used].sort((x, y) => (y.ev ?? 0) - (x.ev ?? 0)) : []
  const bestIndex = aev && byEv.length ? byEv[0].index : row.indexOf(Math.max(...row))
  let margin: number | undefined
  if (aev) {
    const sorted = [...aev].sort((x, y) => y - x)
    margin = sorted[0] - sorted[1]
  }

  // Where the hand sits among the hands that continue here (do not fold), by best EV.
  const fold = node.actions.findIndex((a) => a.kind === 'fold')
  let rankFromTop: number | undefined
  let continueShare: number | undefined
  if (node.actionEv) {
    const best = (c: number) => Math.max(...node.actionEv![c])
    const mine = best(h)
    let above = 0
    let play = 0
    let all = 0
    for (let c = 0; c < 169; c++) {
      const w = reach[c] * COMBOS[c]
      if (w <= 0) continue
      all += w
      const pw = w * (fold >= 0 ? 1 - node.strategy[c][fold] : 1)
      play += pw
      if (best(c) > mine + 1e-9) above += pw
    }
    rankFromTop = play > 0 ? Math.min(1, above / play) : undefined
    continueShare = all > 0 ? play / all : undefined
  }

  const callPrice = node.toCallBb > 0 ? node.toCallBb / (node.potBb + node.toCallBb) : undefined

  // Grid neighbours of the same kind that are still in range.
  const { row: r, col: c } = HAND_CLASSES[h]
  const neighbours: Explanation['neighbours'] = []
  for (const [dr, dc] of [
    [0, -1],
    [0, 1],
    [-1, 0],
    [1, 0],
  ]) {
    const nr = r + dr
    const nc = c + dc
    if (nr < 0 || nc < 0 || nr > 12 || nc > 12) continue
    const n = nr * 13 + nc
    if (HAND_CLASSES[n].kind !== HAND_CLASSES[h].kind || reach[n] < 0.05) continue
    neighbours.push({ hand: HAND_CLASSES[n].name, text: mainPlay(s, key, n) })
  }

  // Blockers: how the hero's cards thin out the responder's premium hands.
  let blockers: Explanation['blockers']
  const raiseWhy = actions.find((a) => a.responder && (node.actions[a.index].kind === 'raise' || node.actions[a.index].kind === 'allin'))
  if (raiseWhy?.responder) {
    const theirs = rangeAt(s, childKey(key, node.actions[raiseWhy.index].id), raiseWhy.responder)
    let before = 0
    let after = 0
    for (const name of PREMIUMS) {
      const cls = HAND_CLASSES.find((x) => x.name === name)!
      before += theirs[cls.index] * COMBOS[cls.index]
      after += theirs[cls.index] * classCombos(cls, cards).length
    }
    // Only meaningful when the responder has already narrowed their range by acting.
    const narrowed = theirs.reduce((sum, w, c) => sum + w * COMBOS[c], 0) < 1300
    if (narrowed && before > 0.5 && after < before - 0.25) blockers = { responder: raiseWhy.responder, before, after, names: 'AA, KK, QQ and AK' }
  }

  // ---------- Plain-language points ----------
  const points: string[] = []
  const name = HAND_CLASSES[h].name
  // What the solution mostly does, and the action with the highest EV. They can differ by a
  // few hundredths of a big blind, which is within the solver's precision.
  const mainIndex = row.indexOf(Math.max(...row))
  const main = actions[mainIndex]
  const best = actions[bestIndex]
  const second = aev ? byEv.find((a) => a.index !== bestIndex) : undefined
  const CLOSE = 0.1
  if (aev && margin !== undefined) {
    if (second && (margin < CLOSE || mainIndex !== bestIndex)) {
      const prefers =
        main.freq >= 0.6 ? ` The solution mostly picks ${main.label.toLowerCase()} (${pct(main.freq)}).` : ' The solution mixes between them.'
      points.push(
        `This is close: ${best.label.toLowerCase()} (${bb(best.ev!)}) and ${second.label.toLowerCase()} (${bb(second.ev!)}) earn almost the same.${prefers} A gap this small is within the solver’s precision, so either is fine.`,
      )
    } else if ((best.ev ?? 0) <= 0.005 && node.actions[bestIndex].kind === 'fold') {
      const alt = actions.filter((a) => a.index !== bestIndex)
      points.push(
        `Folding is best because every other option loses money: ${alt.map((a) => `${a.label.toLowerCase()} ${bb(a.ev ?? 0)}`).join(', ')}.`,
      )
    } else {
      points.push(`${best.label} earns ${bb(best.ev!)} compared with folding, ${margin.toFixed(2)}bb more than the next best option.`)
    }
  }
  const mainKind = node.actions[mainIndex].kind
  if (mainKind === 'fold' && continueShare !== undefined) {
    points.push(`You continue with ${pct(continueShare)} of your range here, and ${name} falls below that line.`)
  } else if (rankFromTop !== undefined) {
    const where =
      rankFromTop < 0.2 ? 'near the top' : rankFromTop < 0.5 ? 'in the upper half' : rankFromTop < 0.8 ? 'in the lower half' : 'near the bottom'
    points.push(
      `Among the hands you play here (${pct(continueShare ?? 1)} of your range), ${name} is ${where} by EV: ${pct(rankFromTop)} of them do better.`,
    )
  }
  // Explain any raise the solution actually uses with this hand, or that is the best by EV.
  const strong = rankFromTop !== undefined && rankFromTop <= 0.5
  for (const a of actions) {
    const k = node.actions[a.index].kind
    if ((k !== 'raise' && k !== 'allin') || a.allFold === undefined) continue
    if (a.index !== bestIndex && a.freq < 0.25) continue
    const verb = k === 'allin' ? 'go all-in' : a.label.toLowerCase()
    const role = strong
      ? 'The hand is strong enough to raise for value; folds are a bonus.'
      : 'The hand is not among your strongest here, so the raise relies on those folds: it works partly as a bluff.'
    points.push(`If you ${verb}, everyone folds ${pct(a.allFold)} of the time. ${role}`)
    if (a.equityWhenCalled !== undefined) {
      const eq = a.equityWhenCalled
      points.push(
        eq >= 0.5
          ? `When called, ${name} is ahead: ${pct(eq)} equity against the hands that call.`
          : strong
            ? `When called, ${name} has ${pct(eq)} equity against the hands that call, which are mostly the strongest ones. Going all-in gains mainly from folds, while calling keeps weaker hands in.`
            : `When called, ${name} still has ${pct(eq)} equity against the hands that call, so it is not drawing dead.`,
      )
    }
  }
  if (blockers && !strong && points.some((p) => p.startsWith('If you')))
    points.push(
      `Card removal: your cards cut ${blockers.responder}’s ${blockers.names} from ${blockers.before.toFixed(1)} to ${blockers.after.toFixed(1)} combos, so the hands that would beat you are less likely to be there.`,
    )
  if (mainKind === 'call' && callPrice !== undefined)
    points.push(
      `Calling costs ${node.toCallBb}bb into a ${node.potBb + node.toCallBb}bb pot, a price of ${pct(callPrice)} equity before position and later streets are taken into account.`,
    )
  if (mainKind === 'fold') {
    const call = actions.find((a) => node.actions[a.index].kind === 'call')
    if (call && callPrice !== undefined && (call.ev ?? 0) < -0.005)
      points.push(
        `The price to call is ${pct(callPrice)} equity, but that ignores position and future betting; with this hand the call still loses ${Math.abs(call.ev ?? 0).toFixed(2)}bb.`,
      )
  }

  return { hand: HAND_CLASSES[h].name, actions, bestIndex, margin, rankFromTop, continueShare, callPrice, neighbours, blockers, points }
}
