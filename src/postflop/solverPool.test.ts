import { describe, expect, it } from 'vitest'
import type { RiverInputs, RiverSettings } from './river'
import type { RiverReply, RiverRequest, WorkerRequest } from './river.worker'
import { SolverPool, solveKey, type WorkerLike } from './solverPool'

// The pool's scheduling with fake workers: the test plays the workers' part.

class FakeWorker implements WorkerLike {
  sent: WorkerRequest[] = []
  terminated = false
  onmessage: ((e: { data: RiverReply }) => void) | null = null
  onerror: ((e: unknown) => void) | null = null
  postMessage(m: WorkerRequest) {
    this.sent.push(m)
  }
  terminate() {
    this.terminated = true
  }
  reply(r: RiverReply) {
    this.onmessage?.({ data: r })
  }
  solves = () => this.sent.filter((m): m is RiverRequest => m.type === 'solve')
  cancels = () => this.sent.filter((m) => m.type === 'cancel').map((m) => m.id)
}

const settings: RiverSettings = {
  bet: '75%',
  raise: '3x',
  addAllinThreshold: 1.5,
  forceAllinThreshold: 0.15,
  mergingThreshold: 0.1,
  targetPctPot: 0.3,
  maxIterations: 600,
}
const spot = (river: number, weight = 1): RiverInputs => {
  const oop = new Float32Array(1326)
  const ip = new Float32Array(1326)
  oop[5] = weight
  ip[9] = 0.5
  return { oop, ip, board: Uint8Array.from([0, 4, 8, 12, river]), pot: 100, stack: 300 }
}
const done = (id: number, tag = 0): RiverReply => ({
  id,
  type: 'done',
  tree: Uint8Array.from([3, tag]),
  hands: [new Uint16Array(1), new Uint16Array(1)],
  iterations: 40,
  exploitabilityPctPot: 0.2,
  converged: true,
  ms: 5,
})
const tick = () => new Promise((r) => setTimeout(r, 0))

function setup(maxWorkers: number) {
  const workers: FakeWorker[] = []
  const pool = new SolverPool({
    createWorker: () => {
      const w = new FakeWorker()
      workers.push(w)
      return w
    },
    wasmBase: () => 'wasm/',
    maxWorkers,
  })
  /** The worker running a solve with this river card, and the request id. */
  const running = (river: number) => {
    for (const w of workers) {
      if (w.terminated) continue
      const m = w.solves().filter((x) => x.inputs.board[4] === river)
      if (m.length) return { w, id: m[m.length - 1].id }
    }
    return null
  }
  return { pool, workers, running }
}

describe('solver pool', () => {
  it('shares identical requests and serves repeats from the cache', async () => {
    const { pool, workers, running } = setup(2)
    const a = pool.solve(spot(20), settings)
    const b = pool.solve(spot(20), settings)
    expect(workers.flatMap((w) => w.solves())).toHaveLength(1)
    const r = running(20)!
    r.w.reply(done(r.id, 7))
    const [ra, rb] = await Promise.all([a, b])
    expect(ra).toBe(rb)
    expect(ra.tree[1]).toBe(7)
    expect(pool.cached(spot(20), settings)).toBe(ra)
    expect(await pool.solve(spot(20), settings)).toBe(ra)
    expect(workers.flatMap((w) => w.solves())).toHaveLength(1)
    // A different spot is never served from the cache.
    expect(pool.cached(spot(20, 0.5), settings)).toBeUndefined()
    expect(pool.cached(spot(20), { ...settings, bet: '50%' })).toBeUndefined()
  })

  it('keys differ when anything that decides the solve differs', () => {
    const k = solveKey(spot(20), settings)
    expect(solveKey(spot(20), settings)).toBe(k)
    expect(solveKey(spot(21), settings)).not.toBe(k)
    expect(solveKey(spot(20, 0.25), settings)).not.toBe(k)
    expect(solveKey({ ...spot(20), pot: 101 }, settings)).not.toBe(k)
    expect(solveKey(spot(20), { ...settings, targetPctPot: 0.5 })).not.toBe(k)
  })

  it('keeps a worker free of speculative solves, and a prefetched solve is picked up', async () => {
    const { pool, workers, running } = setup(3)
    for (let c = 20; c < 25; c++) pool.prefetch(spot(c), settings, { priority: c })
    await tick()
    // Two of three workers at most; the highest priority first.
    expect(workers.flatMap((w) => w.solves()).map((m) => m.inputs.board[4])).toEqual([24, 23])
    // A waited-for solve takes the free worker straight away.
    const now = pool.solve(spot(40), settings)
    expect(running(40)).not.toBeNull()
    // Asking for a queued speculative spot promotes it ahead of the other speculative ones.
    const want = pool.solve(spot(20), settings)
    const r24 = running(24)!
    r24.w.reply(done(r24.id))
    expect(running(20)).not.toBeNull()
    expect(running(22)).toBeNull()
    const r20 = running(20)!
    r20.w.reply(done(r20.id, 2))
    expect((await want).tree[1]).toBe(2)
    const r40 = running(40)!
    r40.w.reply(done(r40.id))
    await now
    expect(pool.cached(spot(24), settings)).toBeDefined()
  })

  it('with one worker, waits for a speculative river but pauses a speculative turn', async () => {
    const { pool, running } = setup(1)
    pool.prefetch(spot(20), settings)
    await tick()
    const r20 = running(20)!
    const now = pool.solve(spot(30), settings)
    // A river takes milliseconds: no point stopping it.
    expect(r20.w.cancels()).toEqual([])
    r20.w.reply(done(r20.id))
    const r30 = running(30)!
    r30.w.reply(done(r30.id, 3))
    expect((await now).tree[1]).toBe(3)

    const turn: RiverInputs = { ...spot(40), board: Uint8Array.from([0, 4, 8, 40]) }
    pool.prefetch(turn, settings)
    pool.prefetch(spot(21), settings)
    await tick()
    const w = r30.w
    const t = w.solves()[w.solves().length - 1]
    expect(t.inputs.board.length).toBe(4)
    const urgent = pool.solve(spot(31), settings)
    expect(w.cancels()).toContain(t.id)
    w.reply({ id: t.id, type: 'cancelled' })
    // The worker that held a turn tree is closed; a new one takes the waited-for solve.
    expect(w.terminated).toBe(true)
    const r31 = running(31)!
    r31.w.reply(done(r31.id, 4))
    expect((await urgent).tree[1]).toBe(4)
    // Then the paused turn runs again, before the other speculative river (it was first in line).
    expect(r31.w.solves()[1].id).toBe(t.id)
  })

  it('drops queued speculative solves by group, and stops waiting on abort', async () => {
    const { pool, workers, running } = setup(2)
    pool.prefetch(spot(20), settings, { group: 'a' })
    pool.prefetch(spot(21), settings, { group: 'a' })
    pool.prefetch(spot(22), settings, { group: 'b' })
    await tick()
    pool.cancelPrefetches('a')
    const r20 = running(20)!
    r20.w.reply(done(r20.id))
    await tick()
    expect(running(21)).toBeNull()
    expect(running(22)).not.toBeNull()
    expect(pool.stats().queued).toBe(0)

    const ctl = new AbortController()
    const p = pool.solve(spot(50), settings, { signal: ctl.signal })
    const r50 = running(50)!
    ctl.abort()
    await expect(p).rejects.toThrow('cancelled')
    expect(r50.w.cancels()).toContain(r50.id)
    r50.w.reply({ id: r50.id, type: 'cancelled' })
    expect(pool.cached(spot(50), settings)).toBeUndefined()
    expect(workers.some((w) => w.terminated)).toBe(false)
  })

  it('closes a worker after a turn solve and reports errors', async () => {
    const { pool, workers } = setup(2)
    const turn: RiverInputs = { ...spot(20), board: Uint8Array.from([0, 4, 8, 12]) }
    const p = pool.solve(turn, settings)
    const w = workers[0]
    const id = w.solves()[0].id
    w.reply(done(id))
    await p
    expect(w.terminated).toBe(true)
    const bad = pool.solve(spot(33), settings)
    const w2 = workers[1]
    w2.reply({ id: w2.solves()[0].id, type: 'error', message: 'too-big:2000000000' })
    await expect(bad).rejects.toThrow('too-big')
    expect(pool.cached(spot(33), settings)).toBeUndefined()
  })
})
