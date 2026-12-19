import type { PfFile } from './format'
import type { PfState } from './game'
import { handRiverInputs, type RiverInputs, type RiverSettings } from './river'
import { SolverPool, type PrefetchOptions, type RiverProgress, type RiverSolved, type WorkerLike } from './solverPool'
import { riversAhead, type CardDeal } from './trainer'

// The page's river and turn solver: a few Web Workers (solverPool.ts) with a cache of finished solves.
// - solveRiver(): someone is waiting for this solve. Cached or shared with an identical one in flight.
// - prefetchRiver(): solve in the background, ahead of need, if nothing more urgent is waiting.
// - warmSolver(): load the WebAssembly before the first solve is needed.

export type { RiverProgress, RiverSolved } from './solverPool'

/** Where the WASM files are served: public/wasm, under the site's base path. */
export const wasmBase = () => new URL('wasm/', document.baseURI).href

/** Workers to run at most: one fewer than the cores, three at most, one or two on a phone. */
function maxWorkers(): number {
  const cores = navigator.hardwareConcurrency || 2
  const phone = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && cores <= 8 && screen.width < 900)
  return phone ? (cores >= 6 ? 2 : 1) : Math.max(1, Math.min(3, cores - 1))
}

let pool: SolverPool | null = null
const getPool = () =>
  (pool ??= new SolverPool({
    createWorker: () => new Worker(new URL('./river.worker.ts', import.meta.url), { type: 'module' }) as unknown as WorkerLike,
    wasmBase,
    maxWorkers: maxWorkers(),
  }))

/**
 * Solves a river (5-card board) or turn (4 cards, then each river separately) subgame for a caller
 * who is waiting. Identical requests share one solve, and finished ones are cached, so asking again
 * (or after prefetchRiver) is instant. `signal` stops waiting.
 */
export function solveRiver(
  inputs: RiverInputs,
  settings: RiverSettings,
  onProgress?: (p: RiverProgress) => void,
  signal?: AbortSignal,
): Promise<RiverSolved> {
  return getPool().solve(inputs, settings, { onProgress, signal })
}

/**
 * Solves this subgame in the background, ahead of need; a later solveRiver() with the same inputs
 * gets the result at once (or joins the solve in progress). Speculative solves never hold up one
 * somebody is waiting for. Higher `priority` goes first; `group` names them for cancelPrefetches().
 */
export function prefetchRiver(inputs: RiverInputs, settings: RiverSettings, opts?: PrefetchOptions) {
  getPool().prefetch(inputs, settings, opts)
}

/**
 * For a hand being played with a deck shuffled in advance (trainer.ts deckDeal): starts solving,
 * in the background, the rivers the hand can reach from `st` before hero's next river decision,
 * most likely first. The river solve made later with handRiverInputs() and the same settings then
 * finds the result ready. Replaces the group's earlier unstarted prefetches.
 */
export function prefetchHandRivers(
  f: PfFile,
  st: PfState,
  weights: readonly [readonly number[], readonly number[]],
  hands: [number, number],
  hero: 0 | 1,
  deal: CardDeal,
  settings: RiverSettings,
  group = 'trainer',
) {
  cancelPrefetches(group)
  for (const r of riversAhead(f, st, hands, hero, deal))
    prefetchRiver(handRiverInputs(f, r.st, weights, r.card, hands), settings, { group, priority: r.weight })
}

/** Drops background solves that have not started yet (all, or one group's). */
export function cancelPrefetches(group?: string) {
  pool?.cancelPrefetches(group)
}

/** A finished solve for exactly these inputs, if one is cached (synchronous). */
export function cachedRiver(inputs: RiverInputs, settings: RiverSettings): RiverSolved | undefined {
  return pool?.cached(inputs, settings)
}

/** Starts a solver loading its WebAssembly, so the first solve does not wait for it. */
export function warmSolver() {
  getPool().warm()
}

export function describeRiverError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e)
  if (m === 'wasm-missing')
    return 'The river solver is not available in this copy of the site (its WebAssembly file is missing). Run `npm run wasm` before building.'
  const big = /^too-big:(\d+)/.exec(m)
  if (big)
    return `This tree needs about ${(Number(big[1]) / 1e9).toFixed(1)} GB, more than a browser can solve (1.5 GB at most). Use fewer bet sizes, or narrower ranges.`
  return `The river could not be solved: ${m}`
}
