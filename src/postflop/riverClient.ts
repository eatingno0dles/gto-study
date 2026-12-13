import type { RiverInfo } from './format'
import type { RiverInputs, RiverSettings } from './river'
import type { RiverReply, RiverRequest } from './river.worker'

// One shared worker for river solves. Requests run one at a time in the worker, in order.

let worker: Worker | null = null
let nextId = 1
const pending = new Map<number, { resolve: (r: RiverSolved) => void; reject: (e: Error) => void; onProgress?: (p: RiverProgress) => void }>()

export interface RiverProgress {
  iterations: number
  exploitabilityPctPot: number
  ms: number
}
export interface RiverSolved {
  tree: Uint8Array
  hands: [Uint16Array, Uint16Array]
  info: RiverInfo
}

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./river.worker.ts', import.meta.url), { type: 'module' })
    worker.addEventListener('message', (e: MessageEvent<RiverReply>) => {
      const r = e.data
      const job = pending.get(r.id)
      if (!job) return
      if (r.type === 'progress') job.onProgress?.(r)
      else {
        pending.delete(r.id)
        if (r.type === 'error') job.reject(new Error(r.message))
        else
          job.resolve({
            tree: r.tree,
            hands: r.hands,
            info: { iterations: r.iterations, exploitabilityPctPot: r.exploitabilityPctPot, converged: r.converged, ms: r.ms },
          })
      }
    })
    worker.addEventListener('error', () => {
      for (const job of pending.values()) job.reject(new Error('The river solver stopped unexpectedly.'))
      pending.clear()
      worker?.terminate()
      worker = null
    })
  }
  return worker
}

/** Where the WASM files are served: public/wasm, under the site's base path. */
export const wasmBase = () => new URL('wasm/', document.baseURI).href

export function solveRiver(inputs: RiverInputs, settings: RiverSettings, onProgress?: (p: RiverProgress) => void): Promise<RiverSolved> {
  const id = nextId++
  const req: RiverRequest = { id, wasmBase: wasmBase(), inputs, settings }
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, onProgress })
    getWorker().postMessage(req)
  })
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
