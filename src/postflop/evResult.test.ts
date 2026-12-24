/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { decompress } from 'fzstd'
import { describe, expect, it } from 'vitest'
import { cardStr, mulberry32 } from '../poker/cards'
import { attachFlopEv, attachTurnEv } from './ev'
import { CHIPS_PER_BB, decodeFile, handCount, type PfDecision, type PfFile } from './format'
import { advance, initialState, prob, type PfState } from './game'
import { LIBRARY_BASE, type PfIndex } from './load'
import { decodeRiverTree, handRiverInputs, riverSettings } from './river'
import { dealHands, deckDeal, evResult, gradePf, handOutcome, playToHero, shuffledDeck, weightedIndex, type HandDecisionEv, type RiverSolve } from './trainer'

// Checks the EV result of a full hand (evResult) against the chips actually won, on real library
// flops with their EV sidecars and rivers solved by the WebAssembly solver: hands are dealt from
// both ranges, the opponent plays the solved strategy, hero mostly follows it and sometimes plays a
// random action (so EV losses count too). Averaged over many hands, the EV result and the actual
// result should agree; the EV result has far less spread. Slow and needs the network, so off by
// default:   EV_CHECK=1 npx vitest run src/postflop/evResult.test.ts   (EV_CHECK_HANDS=<n> per flop)

const SPOT = 'srp-btn-bb'
const PKG = resolve(process.cwd(), 'engine/river-wasm/pkg')
const HANDS = Number(process.env.EV_CHECK_HANDS ?? 600)
const START_BB = 100

const get = async (url: string) => {
  const r = await fetch(url)
  if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`)
  return decompress(new Uint8Array(await r.arrayBuffer()))
}

describe.skipIf(!process.env.EV_CHECK)('EV result of a hand against the actual result', () => {
  it('agrees on average over many hands', async () => {
    const mod = await import(/* @vite-ignore */ pathToFileURL(resolve(PKG, 'river_wasm.js')).href)
    await mod.default({ module_or_path: readFileSync(resolve(PKG, 'river_wasm_bg.wasm')) })
    const index = (await (await fetch(`${LIBRARY_BASE}/${SPOT}/index.json`)).json()) as PfIndex
    const pre = JSON.parse(readFileSync(resolve(process.cwd(), 'public/data/preflop/6max-100bb-nl.json'), 'utf8'))
    const entry = pre.flops.find((x: { line: string }) => x.line === index.spot.line)
    const weights: [number[], number[]] = [entry.ranges[index.spot.oop], entry.ranges[index.spot.ip]]
    const settings = riverSettings(index)
    const flops = index.flops.filter((x) => x.evBytes !== undefined).sort((a, b) => b.share - a.share).slice(0, Number(process.env.EV_CHECK_FLOPS ?? 4))
    expect(flops.length).toBeGreaterThan(0)

    const diffs: number[] = []
    const actuals: number[] = []
    const evs: number[] = []
    let noEvRiver = 0
    for (const rec of flops) {
      const f: PfFile = decodeFile(await get(`${LIBRARY_BASE}/${SPOT}/${rec.file}`))
      attachFlopEv(f, await get(`${LIBRARY_BASE}/${SPOT}/ev/${rec.flop}/flop.zst`))
      if (f.root.tag !== 0) continue
      // Every turn card's EVs, so each turn decision is graded by EV.
      const firstTurnDeal = (() => {
        let st = initialState(f)
        while (st.node.tag === 0) st = advance(f, st, { action: st.node.actions.findIndex((a) => a.kind === 'check' || a.kind === 'call') })!
        return st.node.tag === 1 ? st.node.cards : []
      })()
      await Promise.all(firstTurnDeal.map(async (c) => attachTurnEv(f, await get(`${LIBRARY_BASE}/${SPOT}/ev/${rec.flop}/${cardStr(c)}.zst`), c)))

      const rng = mulberry32(rec.flop.length * 31 + 7)
      for (let i = 0; i < HANDS; i++) {
        const hero = (i % 2) as 0 | 1
        const hands = dealHands(f, weights, hero, rng)!
        const deal = deckDeal(shuffledDeck(f, hands, rng))
        const solve: RiverSolve = async (s, card) => {
          if (Math.min(s.stacks[0], s.stacks[1]) <= 0) return { root: { tag: 3 }, info: null }
          const inp = handRiverInputs(f, s, weights, card, hands)
          const sv = new mod.RiverSolver(inp.oop, inp.ip, inp.board, inp.pot, inp.stack, '', '', settings.bet, settings.raise, settings.addAllinThreshold, settings.forceAllinThreshold, settings.mergingThreshold, settings.targetPctPot)
          while (!sv.converged && sv.iterations < settings.maxIterations) sv.step(10)
          const root = decodeRiverTree(sv.tree(), [sv.hands(0), sv.hands(1)], f)
          sv.free()
          return { root, info: null }
        }
        const log: HandDecisionEv[] = []
        let st: PfState = await playToHero(f, initialState(f), hands, hero, rng, solve, deal)
        while (st.node.tag === 0) {
          const node = st.node as PfDecision
          const n = handCount(f, hero)
          const mix = node.actions.map((_, a) => prob(node, n, a, hands[hero]))
          const a = rng() < 0.2 ? Math.floor(rng() * node.actions.length) : weightedIndex(mix, rng)
          const g = gradePf(node, n, hands[hero], a, st.pot + st.invested[0] + st.invested[1])
          if (!g.evs && st.street === 'river') noEvRiver++
          log.push({ bestEv: g.evs && g.best !== undefined ? g.evs[g.best] : undefined, evLoss: g.evLoss, investedBefore: START_BB - st.stacks[hero] / CHIPS_PER_BB })
          st = await playToHero(f, advance(f, st, { action: a })!, hands, hero, rng, solve, deal)
        }
        const ev = evResult(log)
        if (ev === null) continue
        const out = handOutcome(f, st, hands)
        const won = out.winner === hero ? out.pot : out.winner === null ? out.pot / 2 : 0
        const actual = won / CHIPS_PER_BB - (START_BB - st.stacks[hero] / CHIPS_PER_BB)
        actuals.push(actual)
        evs.push(ev)
        diffs.push(actual - ev)
      }
    }
    const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length
    const sd = (xs: number[]) => Math.sqrt(xs.reduce((s, x) => s + (x - mean(xs)) ** 2, 0) / (xs.length - 1))
    const se = sd(diffs) / Math.sqrt(diffs.length)
    console.log(
      `${diffs.length} hands: actual ${mean(actuals).toFixed(2)}bb (sd ${sd(actuals).toFixed(1)}), EV result ${mean(evs).toFixed(2)}bb (sd ${sd(evs).toFixed(1)}), ` +
        `actual − EV ${mean(diffs).toFixed(2)} ± ${se.toFixed(2)}bb (1 s.e.); river decisions without EVs: ${noEvRiver}`,
    )
    expect(diffs.length).toBeGreaterThan(0.9 * HANDS * flops.length)
    // The EV result is the less noisy measure, and the two agree within sampling error (plus a
    // little for the gap between the stored turn EVs and the rivers re-solved in the browser).
    expect(sd(evs)).toBeLessThan(sd(actuals))
    expect(Math.abs(mean(diffs))).toBeLessThan(3 * se + 0.3)
  }, 1_800_000)
})
