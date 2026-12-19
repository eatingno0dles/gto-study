import { comboEquities } from './comboEquity'
import type { ComboEquityRequest } from './comboEquity.worker'

// Runs comboEquities() in a Web Worker and caches the results per hand and board, so asking again
// on the same street (another decision, the calling range of a bet) costs nothing.

let worker: Worker | null = null
let nextId = 1
const waiting = new Map<number, { resolve: (eq: Float64Array) => void; reject: (e: Error) => void }>()
const cache = new Map<string, Promise<Float64Array>>()
const MAX_CACHE = 24

function getWorker(): Worker | null {
  if (worker) return worker
  if (typeof Worker === 'undefined') return null
  try {
    worker = new Worker(new URL('./comboEquity.worker.ts', import.meta.url), { type: 'module' })
  } catch {
    return null
  }
  worker.onmessage = (e: MessageEvent<{ id: number; eq?: Float64Array; error?: string }>) => {
    const w = waiting.get(e.data.id)
    if (!w) return
    waiting.delete(e.data.id)
    if (e.data.eq) w.resolve(e.data.eq)
    else w.reject(new Error(e.data.error ?? 'equity failed'))
  }
  worker.onerror = () => {
    // Fall back to the main thread from now on.
    for (const w of waiting.values()) w.reject(new Error('worker failed'))
    waiting.clear()
    worker = null
  }
  return worker
}

/**
 * Per-hand equities of `hole` against every opponent hand in `hands` with `include[j]` set, on
 * `board` (see comboEquities). `key` identifies the hand list (the flop file and player).
 */
export function comboEquitiesAsync(key: string, hole: number[], board: number[], hands: Uint8Array, include: Uint8Array): Promise<Float64Array> {
  const k = `${key}|${hole.join(',')}|${board.join(',')}`
  let p = cache.get(k)
  if (p) return p
  const w = getWorker()
  p = w
    ? new Promise<Float64Array>((resolve, reject) => {
        const id = nextId++
        waiting.set(id, { resolve, reject })
        const msg: ComboEquityRequest = { id, hole, board, hands: hands.slice(), include: include.slice() }
        w.postMessage(msg)
      }).catch(() => comboEquities(hole, board, hands, include))
    : Promise.resolve().then(() => comboEquities(hole, board, hands, include))
  cache.set(k, p)
  while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value!)
  return p
}
