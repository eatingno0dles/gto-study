/// <reference types="node" />
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { decompress } from 'fzstd'
import { beforeAll, describe, expect, it } from 'vitest'
import { mulberry32, parseCards } from '../poker/cards'
import { decodeEquity } from '../poker/pushfold'
import { HAND_CLASSES, handClass } from '../poker/range'
import { actionTotals, childKey, stepsOf, type PreflopSolution } from '../preflop/data'
import pfJson from '../study/data/pushfold-summary.json'
import { attachFlopEv, attachTurnEv } from './ev'
import { CHIPS_PER_BB, decodeFile, handCards, handCount, type PfDecision, type PfFile } from './format'
import { COMBOS, advance, prob, type PfState } from './game'
import { LIBRARY_BASE } from './load'
import { comboIndex, decodeRiverTree, riverInputs } from './river'
import { dealHands, deckDeal, handEvs, handOutcome, shuffledDeck, weightedIndex, type RiverSolve } from './trainer'
import {
  SOME,
  actionShares,
  beliefTrail,
  breakdown,
  debriefVerdict,
  errorWords,
  markedShare,
  majorityType,
  paintAccuracy,
  paintMisses,
  paintValue,
  strengthOrder,
  topMarks,
  typeGroups,
  villainWeights,
  type ChainStep,
  type ClassView,
  type DecisionChain,
  type RangeAsk,
  flopStart,
  gradeEstimate,
  heroEquities,
  lineWords,
  newMemo,
  preflopItems,
  replyShares,
  reviewDecision,
  walkOn,
  type DecisionSpot,
  type Item,
  type Policy,
  type Question,
  type WalkHand,
} from './walk'

// Walks whole hands through the real library: preflop from the preflop solution, the flop and turn
// with the EV sidecar (where the flop has one), rivers solved by the WebAssembly solver. Needs the
// network and engine/river-wasm/pkg; skipped without them.

const SPOT = 'srp-btn-bb'
const PKG = resolve(process.cwd(), 'engine/river-wasm/pkg')
const sol = JSON.parse(readFileSync(resolve(process.cwd(), 'public/data/preflop/6max-100bb-nl.json'), 'utf8')) as PreflopSolution
const EQ = decodeEquity((pfJson as { equity: string }).equity)
const LINE = 'F/F/F/R2.5/F/C'
const entry = sol.flops!.find((x) => x.line === LINE)!
const weights: [number[], number[]] = [entry.ranges.BB, entry.ranges.BTN]

const get = async (url: string) => {
  const r = await fetch(url)
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return decompress(new Uint8Array(await r.arrayBuffer()))
}
type Rec = { flop: string; file: string; evBytes?: number }
const index = existsSync(resolve(PKG, 'river_wasm_bg.wasm'))
  ? await fetch(`${LIBRARY_BASE}/${SPOT}/index.json`)
      .then(async (r) => (r.ok ? ((await r.json()) as { flops: Rec[] }) : null))
      .catch(() => null)
  : null
const withEv = index?.flops.find((x) => x.evBytes !== undefined) ?? null
const withoutEv = index?.flops.find((x) => x.evBytes === undefined) ?? null

async function loadRec(rec: Rec, ev: boolean): Promise<PfFile> {
  const f = decodeFile(await get(`${LIBRARY_BASE}/${SPOT}/${rec.file}`))
  if (ev) attachFlopEv(f, await get(`${LIBRARY_BASE}/${SPOT}/ev/${rec.flop}/flop.zst`))
  return f
}

const policy = (detail: 'key' | 'every' = 'every'): Policy => ({ detail, priceStreak: 0, learned: new Set() })

describe('preflop', () => {
  const fake = { hands: [new Uint8Array([0, 1]), new Uint8Array([2, 3])] } as unknown as PfFile
  const hand = (hero: 0 | 1, names: [string, string]): WalkHand => ({ f: fake, weights, hero, hands: [0, 0], names, deal: () => 0 })
  const asks = (items: Item[]) => items.flatMap((x) => (x.kind === 'ask' ? [x.q] : []))

  it('asks the share of their range that takes each voluntary action, with the preflop solution’s numbers', () => {
    for (const [line, names] of [
      [LINE, ['BB', 'BTN']],
      ['F/F/F/R2.5/F/R10/C', ['BB', 'BTN']],
    ] as [string, [string, string]][]) {
      for (const hero of [0, 1] as const) {
        const items = preflopItems(hand(hero, names), { sol, line, spot: SPOT, eq: EQ }, policy(), newMemo())
        const vil = names[1 - hero]
        const expected = stepsOf(sol, line)
          .filter((s) => s.node.actor === vil)
          .map((s) => actionTotals(sol, s.key).freq[s.node.actions.findIndex((a) => a.id === s.action.id)])
        const shares = asks(items).filter((q) => q.kind === 'pfShare')
        expect(shares.map((q) => q.answer)).toEqual(expected)
        // One equity question, after their last action; your own actions are narrated, not asked.
        const eqs = asks(items).filter((q) => q.kind === 'pfEquity')
        expect(eqs.length).toBe(1)
        expect(eqs[0].answer).toBeGreaterThan(0.05)
        expect(eqs[0].answer).toBeLessThan(0.95)
        expect(asks(items).length).toBe(shares.length + 1)
        // Funnel rows: any two cards, then one per opponent action, with your cards removed (1,225 combos at the start).
        const rows = items.flatMap((x) => ('row' in x && x.row ? [x.row] : []))
        expect(rows[0].combos).toBeCloseTo(1225, 6)
        expect(rows.length).toBe(1 + expected.length)
      }
    }
    // Painting the solver's own frequencies gives the asked share, up to the removal of your two cards (here 2♣2♦).
    for (const hero of [0, 1] as const) {
      for (const q of asks(preflopItems(hand(hero, ['BB', 'BTN']), { sol, line: LINE, spot: SPOT, eq: EQ }, policy(), newMemo())).filter((x) => x.kind === 'pfShare')) {
        expect(q.range).toBeDefined()
        expect(Math.abs(paintValue(q.range!, q.range!.truth) - q.answer)).toBeLessThan(0.04)
        expect(q.range!.prompt).toMatch(/\. Mark the hands (BTN opens|BB calls) with here\.$/)
      }
    }
    // The open is "of all hands"; the call of a 3-bet is of the hands that opened.
    const three = asks(preflopItems(hand(0, ['BB', 'BTN']), { sol, line: 'F/F/F/R2.5/F/R10/C', spot: SPOT, eq: EQ }, policy(), newMemo()))
    expect(three[0].text).toMatch(/What share of all hands does BTN open here/)
    expect(three[1].text).toMatch(/Of the hands BTN opened with, what share calls/)
    // Key steps stops asking a preflop question once it has been answered close.
    const learned = new Set([three[0].learnKey!])
    const again = asks(preflopItems(hand(0, ['BB', 'BTN']), { sol, line: 'F/F/F/R2.5/F/R10/C', spot: SPOT, eq: EQ }, { detail: 'key', priceStreak: 0, learned }, newMemo()))
    expect(again.length).toBe(three.length - 1)
    expect(childKey('', 'F')).toBe('F')
  })
})

describe('grading estimates', () => {
  const q: Question = { kind: 'equity', street: 'flop', text: '', answer: 0.35, unit: '%', tolerance: 0.07, working: [], line: { at: 0.27, what: 'the 27% you need', noun: 'equity' } }
  it('grades by tolerance, says the signed error and the side of the line', () => {
    expect(gradeEstimate(q, 0.4)).toBe('close')
    expect(gradeEstimate(q, 0.47)).toBe('near')
    expect(gradeEstimate(q, 0.6)).toBe('off')
    expect(errorWords(q, 0.47)).toBe('You were 12 points high')
    expect(errorWords(q, 0.35)).toBe('Spot on')
    expect(lineWords(q, 0.3)!.ok).toBe(true)
    expect(lineWords(q, 0.2)!.ok).toBe(false)
    expect(lineWords(q, 0.2)!.text).toMatch(/^Wrong side of the line/)
    const beats: Question = { ...q, kind: 'beats', answer: 0.6, line: { ...q.line!, complement: true } }
    // 60% beats you ≈ 40% equity, above the 27% line; saying 80% beats you puts you below it.
    expect(lineWords(beats, 0.8)!.ok).toBe(false)
    expect(lineWords(beats, 0.5)!.ok).toBe(true)
  })
})

describe('painting a range', () => {
  const cls = (name: string) => handClass(name).index
  const view: ClassView = { combos: new Array(169).fill(0), byType: Array.from({ length: 169 }, () => [0, 0, 0, 0, 0]) }
  // AA 6 combos (strong), KK 6 (top), 72o 12 (air), AKs 4: 3 top and 1 draw.
  view.combos[cls('AA')] = 6
  view.byType![cls('AA')][0] = 6
  view.combos[cls('KK')] = 6
  view.byType![cls('KK')][1] = 6
  view.combos[cls('72o')] = 12
  view.byType![cls('72o')][4] = 12
  view.combos[cls('AKs')] = 4
  view.byType![cls('AKs')][1] = 3
  view.byType![cls('AKs')][3] = 1
  const truth = new Array(169).fill(0)
  truth[cls('AA')] = 1
  truth[cls('KK')] = 0.8
  truth[cls('72o')] = 0.1
  truth[cls('AKs')] = 0.5
  const marks = new Array(169).fill(0)
  marks[cls('AA')] = 1
  marks[cls('72o')] = 1
  marks[cls('AKs')] = SOME

  it('counts the marked share, with Some as half, and inverts it for fold equity', () => {
    expect(markedShare(view, marks)).toBeCloseTo((6 + 12 + 2) / 28, 12)
    const r: RangeAsk = { prompt: '', target: 'continue', view, truth, invert: true }
    expect(paintValue(r, marks)).toBeCloseTo(1 - 20 / 28, 12)
    expect(paintValue({ ...r, invert: false }, truth)).toBeCloseTo((6 + 4.8 + 1.2 + 2) / 28, 12)
  })

  it('grades a painting hand by hand: accuracy, too wide and missed', () => {
    // |1−1|·6 + |0−0.8|·6 + |1−0.1|·12 + |0.5−0.5|·4 = 4.8 + 10.8
    expect(paintAccuracy(view, marks, truth)).toBeCloseTo(1 - 15.6 / 28, 12)
    expect(paintAccuracy(view, truth, truth)).toBeCloseTo(1, 12)
    const m = paintMisses(view, marks, truth)
    expect(m.tooWide).toEqual([cls('72o')])
    expect(m.missed).toEqual([cls('KK')])
    // The lists are heaviest first and capped, with the full counts kept.
    const wide = { combos: HAND_CLASSES.map((h) => COMBOS[h.index]) }
    const all = paintMisses(wide, new Array(169).fill(1), new Array(169).fill(0), 8)
    expect(all.tooWide.length).toBe(8)
    expect(all.tooWideCount).toBe(169)
    expect(all.tooWide.every((c) => HAND_CLASSES[c].kind === 'offsuit')).toBe(true)
  })

  it('groups classes by their majority hand type, and marks the strongest share', () => {
    expect(majorityType(view.byType![cls('AKs')])).toBe('top')
    const g = typeGroups(view)
    expect(g.top.classes.sort()).toEqual([cls('KK'), cls('AKs')].sort())
    expect(g.top.combos).toBe(10)
    expect(g.air.classes).toEqual([cls('72o')])
    const order = strengthOrder(EQ)
    expect(order[0]).toBe(cls('AA'))
    expect(order.indexOf(cls('AKs'))).toBeLessThan(order.indexOf(cls('72o')))
    expect(order.slice(-3)).toContain(cls('32o'))
    const top = topMarks(view, order, 0.4)
    expect(top[cls('AA')]).toBe(1)
    expect(top[cls('72o')]).toBe(0)
    expect(markedShare(view, top)).toBeGreaterThanOrEqual(0.4)
  })
})

describe('the range as you have it', () => {
  // A toy hand: the opponent holds one of AKs, QQ, 72o or JTs; you hold 99.
  const c = (s: string) => parseCards(s)
  const vHands = [c('AhKh'), c('QdQc'), c('7c2d'), c('JsTs')]
  const f = {
    hands: [new Uint8Array(vHands.flat()), new Uint8Array(c('9h9d'))],
  } as unknown as PfFile
  const k = (n: string) => handClass(n).index
  const w0 = new Array(169).fill(0)
  w0[k('AKs')] = 1
  w0[k('QQ')] = 1
  w0[k('JTs')] = 0.5
  const h: WalkHand = { f, weights: [w0, new Array(169).fill(1)], hero: 1, hands: [0, 0], names: ['BB', 'BTN'], deal: () => 0 }
  const frac1 = new Array(169).fill(1)
  frac1[k('JTs')] = 0.5
  const frac2 = new Array(169).fill(0.5)
  frac2[k('AKs')] = 1
  frac2[k('QQ')] = 1
  frac2[k('JTs')] = 1
  frac2[k('72o')] = 0
  const node = (probs: number[]) =>
    ({ tag: 0, player: 0, actions: [{ kind: 'check' }, { kind: 'bet', amount: 10 }], strategy: new Uint8Array([...probs.map((p) => Math.round(p * 255)), ...probs.map((p) => 255 - Math.round(p * 255))]), children: [] }) as unknown as PfDecision
  const st = (probs: number[]) => ({ node: node(probs) }) as unknown as PfState
  const q = { kind: 'share', street: 'flop', text: '', answer: 0, unit: '%', tolerance: 0.1, working: [] } as Question
  const items: Item[] = [
    { kind: 'street', street: 'preflop', cards: [] },
    { kind: 'note', street: 'preflop', text: '', act: { kind: 'pre', frac: frac1 } },
    { kind: 'ask', q: { ...q, kind: 'pfShare', street: 'preflop' }, act: { kind: 'pre', frac: frac2 } },
    { kind: 'street', street: 'flop', cards: c('2c3c4d') },
    { kind: 'ask', q, act: { kind: 'post', st: st([0, 0, 0, 0]), a: 1 } },
    { kind: 'note', street: 'flop', text: '', act: { kind: 'post', st: st([1, 1, 1, 0.5]), a: 0 } },
    { kind: 'street', street: 'turn', cards: c('Ts') },
    { kind: 'ask', q: { ...q, street: 'turn' }, act: { kind: 'post', st: st([1, 1, 1, 1]), a: 0 } },
  ]
  const m2 = new Array(169).fill(0)
  m2[k('AKs')] = 1
  m2[k('72o')] = 1
  m2[k('JTs')] = SOME
  const m4 = new Array(169).fill(0)
  m4[k('AKs')] = SOME
  m4[k('JTs')] = 1
  const m7 = new Array(169).fill(0)
  m7[k('QQ')] = 1

  it('follows your marks, the solution where you were not asked, and removes dead cards', () => {
    const t = beliefTrail(h, items, { 2: m2, 4: m4, 7: m7 })
    // Preflop by class: JTs is 0.5 (not asked) × ½ (Some); QQ painted out; 72o painted in.
    const pre = t.before[3]
    expect(pre.kind).toBe('pre')
    if (pre.kind === 'pre') expect([pre.w[k('AKs')], pre.w[k('QQ')], pre.w[k('72o')], pre.w[k('JTs')]]).toEqual([1, 0, 1, 0.25])
    // At the flop: true weights rescaled by your picture; 72o is never in their range (12 combos you gave them).
    const flop = t.before[4]
    expect(flop.kind).toBe('post')
    if (flop.kind === 'post') expect(Array.from(flop.w)).toEqual([1, 0, 0, 0.25])
    expect(t.phantom).toBe(12)
    // Your flop painting: AKs Some, JTs All; then the solution's own check for JTs (about half).
    const after = t.before[6]
    if (after.kind === 'post') {
      expect(after.w[0]).toBeCloseTo(0.5, 12)
      expect(after.w[3]).toBeCloseTo(0.25 * (128 / 255), 3)
    }
    // The turn T♠ removes J♠T♠; a painting that leaves nothing is ignored and flagged.
    const turn = t.before[7]
    if (turn.kind === 'post') expect(turn.w[3]).toBe(0)
    expect(t.emptied).toEqual([7])
    expect(t.last.kind === 'post' && t.last.w[0]).toBeCloseTo(0.5, 12)
  })

  it('is the true range when nothing is painted', () => {
    const t = beliefTrail(h, items, {})
    const flop = t.before[4]
    if (flop.kind === 'post') expect(Array.from(flop.w)).toEqual([1, 1, 0, 0.5])
    expect(t.phantom).toBe(0)
    expect(t.emptied).toEqual([])
  })
})

describe('the debrief verdict', () => {
  const chain = (index: number, street: 'flop' | 'turn' | 'river', believed: number, truth: number, evLoss: number | null, yours = 'Call 6bb', best = 'Fold'): DecisionChain => ({
    index,
    street,
    range: { believed: 100, truth: 100, overlap: 1, believedTypes: { strong: 0, top: 0, pair: 0, draw: 0, air: 0 }, trueTypes: { strong: 0, top: 0, pair: 0, draw: 0, air: 0 } },
    equity: { kind: 'equity', given: null, believed, truth },
    price: null,
    foldEq: null,
    action: { yours, best, evLoss },
  })
  const step = (index: number, grade: 'close' | 'near' | 'off', kind: ChainStep['kind'] = 'share', street: ChainStep['street'] = 'flop'): ChainStep => ({ index, street, kind, given: 0.4, truth: 0.12, grade })

  it('names the first number that was off and what the numbers show after it', () => {
    const v = debriefVerdict([step(9, 'off', 'equity', 'turn'), step(3, 'off'), step(1, 'near', 'pfShare', 'preflop')], [chain(5, 'flop', 0.4, 0.52, 1.2), chain(10, 'turn', 0.3, 0.3, 0)])
    expect(v).toBe(
      'The first number that was off was how often they take an action on the flop (you said 40%, the true value was 12%). After it, at your flop decision, their range as you had it gave you 40% equity, against 52% in truth; you chose call 6bb there, 1.20bb worse than fold.',
    )
    expect(debriefVerdict([step(3, 'off')], [chain(5, 'flop', 0.5, 0.51, 0.01)])).toMatch(/After it, your action there \(call 6bb\) gave up only 0\.01bb\.$/)
    expect(debriefVerdict([step(7, 'off')], [chain(5, 'flop', 0.5, 0.5, 0)])).toMatch(/It came after your last decision/)
  })

  it('says so when nothing was off', () => {
    expect(debriefVerdict([step(3, 'near')], [chain(5, 'turn', 0.5, 0.5, 0.3)])).toBe(
      'None of your numbers was off by more than twice its tolerance; your costliest decision was on the turn: call 6bb instead of fold (0.30bb).',
    )
    expect(debriefVerdict([], [chain(5, 'turn', 0.5, 0.5, 0.02)])).toMatch(/^None of your numbers was off .*no decision gave up 0\.10bb or more\.$/)
  })
})

// Every flop of the spot may have EVs by now; the flop-without-EVs part then has nothing to run on and is left out.
describe.skipIf(!index || !withEv)('walking whole hands', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let mod: any = null
  beforeAll(async () => {
    mod = await import(/* @vite-ignore */ pathToFileURL(resolve(PKG, 'river_wasm.js')).href)
    await mod.default({ module_or_path: readFileSync(resolve(PKG, 'river_wasm_bg.wasm')) })
  }, 60_000)

  const solver =
    (f: PfFile, hands: [number, number]): RiverSolve =>
    async (st, card) => {
      if (Math.min(st.stacks[0], st.stacks[1]) <= 0) return { root: { tag: 3 }, info: null }
      const inp = riverInputs(f, st, weights, card)
      for (const p of [0, 1] as const) {
        const [a, b] = handCards(f, p, hands[p])
        const arr = p === 0 ? inp.oop : inp.ip
        arr[comboIndex(a, b)] = Math.max(arr[comboIndex(a, b)], 0.001)
      }
      const s = new mod.RiverSolver(inp.oop, inp.ip, inp.board, inp.pot, inp.stack, '', '', '75%', '3x', 1.5, 0.15, 0.1, 0.2)
      while (!s.converged && s.iterations < 1000) s.step(20)
      const root = decodeRiverTree(s.tree(), [s.hands(0), s.hands(1)], f)
      s.free()
      return { root, info: null }
    }

  const checkSpot = (h: WalkHand, d: DecisionSpot, ev: boolean, stats: { parts: number; rivers: number; noEv: number }) => {
    const node = d.st.node
    const n = handCount(h.f, h.hero)
    const hh = h.hands[h.hero]
    const evs = handEvs(node, n, hh)
    if (d.street === 'river') {
      // The river solve's own equity for this hand matches ours (same ranges).
      expect(Math.abs(d.equity - node.equity![hh])).toBeLessThan(0.02)
      stats.rivers++
    }
    if (!ev && d.street !== 'river') {
      expect(evs).toBeNull()
      expect(breakdown(h, d, 0)).toBeNull()
      expect(reviewDecision(h, d, 0, 'every').graded.basis).toBe('frequency')
      stats.noEv++
      return
    }
    if (!evs) return
    node.actions.forEach((a, i) => {
      const b = breakdown(h, d, i)
      if (a.kind === 'fold') {
        expect(b).toBeNull()
        expect(Math.abs(evs[i])).toBeLessThan(0.01)
        return
      }
      expect(b).not.toBeNull()
      const total = b!.parts.reduce((s, x) => s + x.value, 0)
      expect(total).toBeCloseTo(evs[i] / CHIPS_PER_BB, 9)
      expect(b!.total).toBeCloseTo(evs[i] / CHIPS_PER_BB, 9)
      // A raise you fold to is worded as losing the bet, and is worth about −(their raise share × your bet).
      for (const part of b!.parts) {
        const m = /^They .* (\d+)% of the time → you fold to the raise and lose your ([\d.]+)bb bet$/.exec(part.label)
        if (m) expect(Math.abs(part.value + (Number(m[1]) / 100) * Number(m[2]))).toBeLessThan(0.01 * Number(m[2]) + 0.03)
      }
      stats.parts++
      if (d.street === 'river') {
        // No later streets on the river; only a check that leaves them to act has a part for their bets.
        if (a.kind !== 'check' || advance(h.f, d.st, { action: i })!.node.tag !== 0) expect(b!.later).toBeNull()
        if (a.kind === 'call') {
          // Calling ends the river: EV = equity × final pot − call, exactly.
          const potAfter = (d.potNow + d.toCall) / CHIPS_PER_BB
          expect(Math.abs(evs[i] / CHIPS_PER_BB - (d.equity * potAfter - d.toCall / CHIPS_PER_BB))).toBeLessThan(0.05 * potAfter + 0.05)
        }
        if (a.kind === 'bet' || a.kind === 'allin' || a.kind === 'raise') {
          // The call part, merged from what is left, matches the call share × (equity against callers × pot − bet).
          const rep = replyShares(h, d, i)!
          const call = b!.parts.find((x) => x.kind === 'showdown')
          if (call && rep.call > 0.05) {
            const m = /your (\d+)% share of the ([\d.]+)bb pot, minus your ([\d.]+)bb bet/.exec(call.label)!
            const est = rep.call * ((Number(m[1]) / 100) * Number(m[2]) - Number(m[3]))
            expect(Math.abs(call.value - est)).toBeLessThan(0.03 * Number(m[2]) + 0.1)
          }
        }
      }
    })
  }

  async function play(rec: Rec, ev: boolean, hero: 0 | 1, seed: number, stats: { parts: number; rivers: number; noEv: number; hands: number; decisions: number }) {
    const f = await loadRec(rec, ev)
    const rng = mulberry32(seed)
    const hands = dealHands(f, weights, hero, rng)!
    const h: WalkHand = { f, weights, hero, hands, names: ['BB', 'BTN'], deal: deckDeal(shuffledDeck(f, hands, rng)) }
    const memo = newMemo()
    const items: Item[] = [...preflopItems(h, { sol, line: LINE, spot: SPOT, eq: EQ }, policy(), memo)]
    const hooks = {
      solve: solver(f, hands),
      onTurn: async (card: number) => {
        if (ev) attachTurnEv(f, await get(`${LIBRARY_BASE}/${SPOT}/ev/${rec.flop}/${['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'][card >> 2]}${'cdhs'[card & 3]}.zst`), card)
      },
      equities: async (board: number[]) => heroEquities(h, board),
    }
    let st: PfState = flopStart(h)
    for (let guard = 0; guard < 20; guard++) {
      // Opponent actions: the range shares of every action add up to 1.
      const res = await walkOn(h, st, policy(), memo, rng, hooks)
      items.push(...res.items)
      if (!res.spot) {
        st = res.st
        break
      }
      const d = res.spot
      checkSpot(h, d, ev, stats)
      // With nothing painted, the range as you have it is the true range at every decision.
      const k = items.length - 1
      const b = beliefTrail(h, items, {}).before[k]
      expect(b.kind).toBe('post')
      if (b.kind === 'post') {
        const vw = villainWeights(h, d.st)
        for (let j = 0; j < vw.length; j++) expect(Math.abs(b.w[j] - vw[j])).toBeLessThan(1e-9)
      }
      stats.decisions++
      // Play on with the solution's strategy for this hand, but avoid folding so hands reach the river.
      const n = handCount(f, hero)
      const mix = d.st.node.actions.map((a, i) => (a.kind === 'fold' ? 0 : prob(d.st.node, n, i, hands[hero]) + 0.05))
      const a = weightedIndex(mix, rng)
      st = advance(f, d.st, { action: a })!
    }
    expect(st.node.tag).toBe(3)
    const out = handOutcome(f, st, hands)
    expect(['fold', 'showdown']).toContain(out.kind)
    for (const it of items) {
      if (it.kind !== 'ask') continue
      expect(it.q.answer).toBeGreaterThanOrEqual(-1)
      // Painting the solver's own per-class shares gives exactly the asked share (fold share for fold equity).
      if (it.q.range && it.q.street !== 'preflop') expect(paintValue(it.q.range, it.q.range.truth)).toBeCloseTo(it.q.answer, 9)
    }
    // Range shares at opponent decisions on the way add up to 1 (checked on a fresh replay of the line).
    stats.hands++
  }

  it('walks hands to the end for both seats, with EVs and without, and the EV parts add up', async () => {
    const stats = { parts: 0, rivers: 0, noEv: 0, hands: 0, decisions: 0 }
    for (let t = 0; t < 6; t++) await play(withEv!, true, (t % 2) as 0 | 1, 100 + t, stats)
    if (withoutEv) for (let t = 0; t < 2; t++) await play(withoutEv, false, (t % 2) as 0 | 1, 200 + t, stats)
    expect(stats.hands).toBe(withoutEv ? 8 : 6)
    expect(stats.parts).toBeGreaterThan(5)
    expect(stats.rivers).toBeGreaterThan(0)
    if (withoutEv) expect(stats.noEv).toBeGreaterThan(0)
  }, 600_000)

  it('gives range shares that add up to 1 over the actions', async () => {
    const f = await loadRec(withEv!, false)
    const rng = mulberry32(7)
    for (let t = 0; t < 10; t++) {
      const hero = (t % 2) as 0 | 1
      const hands = dealHands(f, weights, hero, rng)!
      const h: WalkHand = { f, weights, hero, hands, names: ['BB', 'BTN'], deal: deckDeal(shuffledDeck(f, hands, rng)) }
      let st: PfState = flopStart(h)
      for (let k = 0; k < 6 && st.node.tag === 0; k++) {
        const node = st.node
        if (node.player !== hero) {
          const s = actionShares(h, st)
          expect(s.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9)
        }
        const n = handCount(f, node.player)
        st = advance(f, st, { action: Math.max(0, weightedIndex(node.actions.map((_, i) => prob(node, n, i, hands[node.player])), rng)) })!
      }
    }
    expect(parseCards('As').length).toBe(1)
  }, 120_000)
})
