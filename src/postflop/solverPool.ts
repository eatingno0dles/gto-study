import type { RiverInfo } from './format'
import type { RiverInputs, RiverSettings } from './river'
import type { RiverReply, WorkerRequest } from './river.worker'

// A small pool of solver workers with a cache of finished solves, shared requests, priorities and
// speculative pre-solving. riverClient.ts holds the page's one pool; tests build their own with
// fake workers.
//
// - Requests for identical inputs share one solve, and finished solves are kept (least recently
//   used first out), so asking again, or asking for something that was pre-solved, is instant.
// - A request somebody is waiting for always goes before speculative ones (prefetch). Speculative
//   solves never use the first worker (unless the pool has only one), so a waited-for solve finds
//   a ready worker; with one worker it waits for a speculative river (milliseconds) or pauses a
//   longer speculative solve, which is queued again.
// - A worker that solved a turn (a tree up to 1.5 GB) is closed afterwards to give its memory back.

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

/** The part of a Worker the pool uses. */
export interface WorkerLike {
  postMessage(msg: WorkerRequest): void
  terminate(): void
  onmessage: ((e: { data: RiverReply }) => void) | null
  onerror: ((e: unknown) => void) | null
}

export interface PoolOptions {
  createWorker: () => WorkerLike
  wasmBase: () => string
  maxWorkers: number
  /** Cache budget in bytes of solved trees. */
  cacheBytes?: number
}

export interface SolveOptions {
  onProgress?: (p: RiverProgress) => void
  /** Stops waiting; the solve itself is stopped once nobody else wants it. */
  signal?: AbortSignal
}
export interface PrefetchOptions {
  /** Higher first, among speculative solves. */
  priority?: number
  /** A name for cancelPrefetches(), e.g. 'trainer'. */
  group?: string
}

interface Waiter {
  resolve: (r: RiverSolved) => void
  reject: (e: Error) => void
  onProgress?: (p: RiverProgress) => void
}

interface Job {
  id: number
  key: string
  inputs: RiverInputs
  settings: RiverSettings
  /** Waiting callers; a job with none is speculative. */
  waiters: Set<Waiter>
  /** Speculative interest, if any. */
  prefetch: { priority: number; group: string } | null
  seq: number
  worker: Slot | null
}

interface Slot {
  w: WorkerLike
  job: Job | null
}

interface CacheEntry {
  inputs: RiverInputs
  settings: RiverSettings
  result: RiverSolved
  bytes: number
}

const sameArray = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}
const settingsText = (s: RiverSettings) =>
  [s.turnBet ?? '', s.turnRaise ?? '', s.bet, s.raise, s.addAllinThreshold, s.forceAllinThreshold, s.mergingThreshold, s.targetPctPot, s.maxIterations].join('|')

/** Exact sameness of two solve requests (keys are hashes, so hits are checked against this). */
export function sameSolve(a: RiverInputs, as: RiverSettings, b: RiverInputs, bs: RiverSettings): boolean {
  return (
    a.pot === b.pot &&
    a.stack === b.stack &&
    sameArray(a.board, b.board) &&
    settingsText(as) === settingsText(bs) &&
    sameArray(a.oop, b.oop) &&
    sameArray(a.ip, b.ip)
  )
}

/** A 64-bit hash of everything that decides a solve, as text. */
export function solveKey(inputs: RiverInputs, settings: RiverSettings): string {
  let h1 = 0x811c9dc5
  let h2 = 0x9747b28c
  const mix = (x: number) => {
    h1 = Math.imul(h1 ^ x, 0x01000193)
    h2 = Math.imul(h2 ^ x, 0x5bd1e995)
    h2 ^= h2 >>> 15
  }
  for (const r of [inputs.oop, inputs.ip]) {
    const words = new Uint32Array(r.buffer, r.byteOffset, r.length)
    for (let i = 0; i < words.length; i++) if (words[i]) mix(words[i] ^ i)
    mix(0xffffffff)
  }
  for (const c of inputs.board) mix(c)
  mix(inputs.pot)
  mix(inputs.stack)
  return `${(h1 >>> 0).toString(36)}.${(h2 >>> 0).toString(36)}.${inputs.board.join('-')}.${settingsText(settings)}`
}

const copyInputs = (x: RiverInputs): RiverInputs => ({
  oop: x.oop.slice(),
  ip: x.ip.slice(),
  board: x.board.slice(),
  pot: x.pot,
  stack: x.stack,
})

export class SolverPool {
  private slots: Slot[] = []
  private jobs = new Map<string, Job>()
  private queue: Job[] = []
  private byId = new Map<number, Job>()
  private cache = new Map<string, CacheEntry>()
  private cacheUsed = 0
  private nextId = 1
  private pumpQueued = false
  private seq = 0
  private readonly cacheBytes: number
  private readonly opts: PoolOptions

  constructor(opts: PoolOptions) {
    this.opts = opts
    this.cacheBytes = opts.cacheBytes ?? 64 << 20
  }

  /** Starts one worker loading the WASM, so the first solve does not wait for it. */
  warm() {
    // A solve sent before it is ready simply waits for the same load.
    if (this.slots.length) return
    this.spawn().w.postMessage({ type: 'warm', id: this.nextId++, wasmBase: this.opts.wasmBase() })
  }

  /** A finished solve for exactly these inputs, if one is cached. */
  cached(inputs: RiverInputs, settings: RiverSettings): RiverSolved | undefined {
    return this.lookup(solveKey(inputs, settings), inputs, settings)?.result
  }

  /** Solves (or finds) this spot for a caller who is waiting for it. */
  solve(inputs: RiverInputs, settings: RiverSettings, o: SolveOptions = {}): Promise<RiverSolved> {
    if (o.signal?.aborted) return Promise.reject(new Error('cancelled'))
    const key = solveKey(inputs, settings)
    const hit = this.lookup(key, inputs, settings)
    if (hit) return Promise.resolve(hit.result)
    return new Promise((resolve, reject) => {
      const waiter: Waiter = { resolve, reject, onProgress: o.onProgress }
      const job = this.jobFor(key, inputs, settings)
      job.waiters.add(waiter)
      o.signal?.addEventListener('abort', () => {
        if (!job.waiters.delete(waiter)) return
        reject(new Error('cancelled'))
        if (!job.waiters.size && !job.prefetch) this.drop(job)
      })
      this.pump()
    })
  }

  /** Solves this spot in the background if nothing better is waiting; the result is cached. */
  prefetch(inputs: RiverInputs, settings: RiverSettings, o: PrefetchOptions = {}) {
    const key = solveKey(inputs, settings)
    if (this.lookup(key, inputs, settings, false)) return
    const job = this.jobFor(key, inputs, settings)
    const priority = o.priority ?? 0
    if (!job.prefetch || job.prefetch.priority < priority) job.prefetch = { priority, group: o.group ?? '' }
    // Started after the caller's current task, so a batch of prefetches goes in priority order.
    if (!this.pumpQueued) {
      this.pumpQueued = true
      queueMicrotask(() => {
        this.pumpQueued = false
        this.pump()
      })
    }
  }

  /** Drops speculative solves that have not started (all of them, or one group's). */
  cancelPrefetches(group?: string) {
    for (const job of [...this.queue])
      if (job.prefetch && !job.waiters.size && (group === undefined || job.prefetch.group === group)) this.drop(job)
  }

  /** For tests and the page's debug view. */
  stats() {
    return {
      workers: this.slots.length,
      busy: this.slots.filter((s) => s.job).length,
      queued: this.queue.length,
      cached: this.cache.size,
      cacheBytes: this.cacheUsed,
    }
  }

  private lookup(key: string, inputs: RiverInputs, settings: RiverSettings, touch = true): CacheEntry | undefined {
    const e = this.cache.get(key)
    if (!e || !sameSolve(e.inputs, e.settings, inputs, settings)) return undefined
    if (touch) {
      this.cache.delete(key)
      this.cache.set(key, e)
    }
    return e
  }

  private store(job: Job, result: RiverSolved) {
    const bytes = result.tree.byteLength + result.hands[0].byteLength + result.hands[1].byteLength + 2 * 1326 * 4
    if (bytes > this.cacheBytes / 2) return
    const old = this.cache.get(job.key)
    if (old) this.cacheUsed -= old.bytes
    this.cache.delete(job.key)
    this.cache.set(job.key, { inputs: job.inputs, settings: job.settings, result, bytes })
    this.cacheUsed += bytes
    for (const [k, e] of this.cache) {
      if (this.cacheUsed <= this.cacheBytes) break
      this.cache.delete(k)
      this.cacheUsed -= e.bytes
    }
  }

  private jobFor(key: string, inputs: RiverInputs, settings: RiverSettings): Job {
    const found = this.jobs.get(key)
    if (found && sameSolve(found.inputs, found.settings, inputs, settings)) return found
    // A hash collision with a different spot: give this one its own key.
    const k = found ? `${key}#${this.nextId}` : key
    const job: Job = {
      id: this.nextId++,
      key: k,
      inputs: copyInputs(inputs),
      settings: { ...settings },
      waiters: new Set(),
      prefetch: null,
      seq: this.seq++,
      worker: null,
    }
    this.jobs.set(k, job)
    this.byId.set(job.id, job)
    this.queue.push(job)
    return job
  }

  private drop(job: Job) {
    if (job.worker) {
      job.worker.w.postMessage({ type: 'cancel', id: job.id })
      return
    }
    this.queue = this.queue.filter((j) => j !== job)
    this.forget(job)
  }

  private forget(job: Job) {
    if (this.jobs.get(job.key) === job) this.jobs.delete(job.key)
    this.byId.delete(job.id)
  }

  private spawn(): Slot {
    const slot: Slot = { w: this.opts.createWorker(), job: null }
    slot.w.onmessage = (e) => this.onReply(slot, e.data)
    slot.w.onerror = () => this.onCrash(slot)
    this.slots.push(slot)
    return slot
  }

  private retire(slot: Slot) {
    slot.w.terminate()
    this.slots = this.slots.filter((s) => s !== slot)
  }

  private onCrash(slot: Slot) {
    const job = slot.job
    this.retire(slot)
    if (job) {
      this.forget(job)
      for (const w of job.waiters) w.reject(new Error('The river solver stopped unexpectedly.'))
    }
    this.pump()
  }

  private onReply(slot: Slot, r: RiverReply) {
    // Replies to 'warm' (and anything for a job already forgotten) need nothing.
    const job = this.byId.get(r.id)
    if (!job || job.worker !== slot || r.type === 'ready') return
    if (r.type === 'progress') {
      for (const w of job.waiters) w.onProgress?.(r)
      return
    }
    slot.job = null
    job.worker = null
    if (r.type === 'cancelled') {
      // Still wanted (it was paused for a more urgent solve): back in the queue.
      if (job.waiters.size || job.prefetch) this.queue.push(job)
      else this.forget(job)
    } else {
      this.forget(job)
      if (r.type === 'error') {
        for (const w of job.waiters) w.reject(new Error(r.message))
      } else {
        const result: RiverSolved = {
          tree: r.tree,
          hands: r.hands,
          info: { iterations: r.iterations, exploitabilityPctPot: r.exploitabilityPctPot, converged: r.converged, ms: r.ms },
        }
        this.store(job, result)
        for (const w of job.waiters) w.resolve(result)
      }
    }
    // Give a turn tree's memory back to the browser (WebAssembly memory never shrinks).
    if (job.inputs.board.length < 5) this.retire(slot)
    this.pump()
  }

  private next(): Job | undefined {
    let best: Job | undefined
    const rank = (j: Job) => (j.waiters.size ? Infinity : (j.prefetch?.priority ?? -Infinity))
    for (const j of this.queue) {
      if (!best) best = j
      else {
        const a = rank(j)
        const b = rank(best)
        if (a > b || (a === b && j.seq < best.seq)) best = j
      }
    }
    return best
  }

  private pump() {
    for (;;) {
      const job = this.next()
      if (!job) return
      const urgent = job.waiters.size > 0
      // The first worker (warmed early by warm()) is kept for solves somebody waits for, unless it
      // is the only one allowed; speculative solves use the others.
      const usable = (i: number) => urgent || i > 0 || this.opts.maxWorkers === 1
      let slot = this.slots.find((s, i) => !s.job && usable(i))
      if (!slot && this.slots.length < this.opts.maxWorkers) {
        if (!this.slots.length && !urgent && this.opts.maxWorkers > 1) this.warm()
        slot = this.spawn()
      }
      if (!slot) {
        // Every worker is busy. A speculative river takes milliseconds, so a waited-for solve just
        // waits for it; a longer speculative solve is paused (and queued again).
        if (urgent) {
          const victim = this.slots.find((s) => s.job && !s.job.waiters.size && s.job.inputs.board.length < 5)
          if (victim?.job) victim.w.postMessage({ type: 'cancel', id: victim.job.id })
        }
        return
      }
      this.queue = this.queue.filter((j) => j !== job)
      slot.job = job
      job.worker = slot
      slot.w.postMessage({ type: 'solve', id: job.id, wasmBase: this.opts.wasmBase(), inputs: job.inputs, settings: job.settings })
    }
  }
}
