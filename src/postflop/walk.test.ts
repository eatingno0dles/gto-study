/// <reference types="node" />
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { decompress } from 'fzstd'
import { beforeAll, describe, expect, it } from 'vitest'
import { mulberry32, parseCards } from '../poker/cards'
import { decodeEquity } from '../poker/pushfold'
import { actionTotals, childKey, stepsOf, type PreflopSolution } from '../preflop/data'
import pfJson from '../study/data/pushfold-summary.json'
import { attachFlopEv, attachTurnEv } from './ev'
import { CHIPS_PER_BB, decodeFile, handCards, handCount, type PfFile } from './format'
import { advance, prob, type PfState } from './game'
import { LIBRARY_BASE } from './load'
import { comboIndex, decodeRiverTree, riverInputs } from './river'
import { dealHands, deckDeal, handEvs, handOutcome, shuffledDeck, weightedIndex, type RiverSolve } from './trainer'
import {
  actionShares,
  breakdown,
  errorWords,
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

describe.skipIf(!index || !withEv || !withoutEv)('walking whole hands', () => {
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
    for (const it of items) if (it.kind === 'ask') expect(it.q.answer).toBeGreaterThanOrEqual(-1)
    // Range shares at opponent decisions on the way add up to 1 (checked on a fresh replay of the line).
    stats.hands++
  }

  it('walks hands to the end for both seats, with EVs and without, and the EV parts add up', async () => {
    const stats = { parts: 0, rivers: 0, noEv: 0, hands: 0, decisions: 0 }
    for (let t = 0; t < 6; t++) await play(withEv!, true, (t % 2) as 0 | 1, 100 + t, stats)
    for (let t = 0; t < 2; t++) await play(withoutEv!, false, (t % 2) as 0 | 1, 200 + t, stats)
    expect(stats.hands).toBe(8)
    expect(stats.parts).toBeGreaterThan(5)
    expect(stats.rivers).toBeGreaterThan(0)
    expect(stats.noEv).toBeGreaterThan(0)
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
