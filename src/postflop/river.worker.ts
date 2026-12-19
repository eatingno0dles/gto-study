/// <reference lib="webworker" />
// Runs river (and turn) solves off the main thread; solverPool.ts runs a few of these. The WASM
// module (engine/river-wasm, copied to public/wasm by `npm run wasm`) is loaded on the first message.

interface RiverSolverInstance {
  step(count: number): number
  readonly converged: boolean
  readonly iterations: number
  readonly exploitabilityPctPot: number
  hands(player: number): Uint16Array
  tree(): Uint8Array
  free(): void
}
interface RiverModule {
  default(opts: { module_or_path: string }): Promise<unknown>
  RiverSolver: new (
    oop: Float32Array,
    ip: Float32Array,
    board: Uint8Array,
    pot: number,
    stack: number,
    turnBet: string,
    turnRaise: string,
    bet: string,
    raise: string,
    addAllin: number,
    forceAllin: number,
    merging: number,
    targetPctPot: number,
  ) => RiverSolverInstance
}

export interface RiverRequest {
  type?: 'solve'
  id: number
  wasmBase: string
  inputs: { oop: Float32Array; ip: Float32Array; board: Uint8Array; pot: number; stack: number }
  settings: {
    turnBet?: string
    turnRaise?: string
    bet: string
    raise: string
    addAllinThreshold: number
    forceAllinThreshold: number
    mergingThreshold: number
    targetPctPot: number
    maxIterations: number
  }
}
/** Loads the WASM module ahead of the first solve; replies 'ready' (or 'error'). */
export interface WarmRequest {
  type: 'warm'
  id: number
  wasmBase: string
}
/** Stops a running solve at its next pause; it replies 'cancelled'. */
export interface CancelRequest {
  type: 'cancel'
  id: number
}
export type WorkerRequest = RiverRequest | WarmRequest | CancelRequest

export type RiverReply =
  | { id: number; type: 'progress'; iterations: number; exploitabilityPctPot: number; ms: number }
  | {
      id: number
      type: 'done'
      tree: Uint8Array
      hands: [Uint16Array, Uint16Array]
      iterations: number
      exploitabilityPctPot: number
      converged: boolean
      ms: number
    }
  | { id: number; type: 'error'; message: string }
  | { id: number; type: 'cancelled' }
  | { id: number; type: 'ready' }

const ctx = self as unknown as DedicatedWorkerGlobalScope
let mod: Promise<RiverModule> | null = null
const cancelled = new Set<number>()

function load(base: string): Promise<RiverModule> {
  mod ??= (async () => {
    let m: RiverModule
    try {
      m = (await import(/* @vite-ignore */ `${base}river_wasm.js`)) as RiverModule
      await m.default({ module_or_path: `${base}river_wasm_bg.wasm` })
    } catch {
      mod = null
      throw new Error('wasm-missing')
    }
    return m
  })()
  return mod
}

// A zero-delay pause that lets 'cancel' messages in (setTimeout(0) is clamped to 4 ms when nested).
const channel = new MessageChannel()
const resumes: (() => void)[] = []
channel.port1.onmessage = () => resumes.shift()?.()
const pause = () =>
  new Promise<void>((resolve) => {
    resumes.push(resolve)
    channel.port2.postMessage(null)
  })

async function solve({ id, wasmBase, inputs, settings }: RiverRequest) {
  const m = await load(wasmBase)
  const t0 = performance.now()
  const s = new m.RiverSolver(
    inputs.oop,
    inputs.ip,
    inputs.board,
    inputs.pot,
    inputs.stack,
    settings.turnBet ?? '',
    settings.turnRaise ?? '',
    settings.bet,
    settings.raise,
    settings.addAllinThreshold,
    settings.forceAllinThreshold,
    settings.mergingThreshold,
    settings.targetPctPot,
  )
  try {
    let lastProgress = 0
    let lastPause = t0
    while (!s.converged && s.iterations < settings.maxIterations) {
      const expl = s.step(Math.min(10, settings.maxIterations - s.iterations))
      const now = performance.now()
      if (now - lastProgress > 100) {
        lastProgress = now
        ctx.postMessage({ id, type: 'progress', iterations: s.iterations, exploitabilityPctPot: expl, ms: now - t0 } satisfies RiverReply)
      }
      // Pause now and then so a cancel can arrive; river solves rarely get here at all.
      if (now - lastPause > 50) {
        await pause()
        lastPause = performance.now()
        if (cancelled.has(id)) {
          ctx.postMessage({ id, type: 'cancelled' } satisfies RiverReply)
          return
        }
      }
    }
    const tree = s.tree()
    const hands: [Uint16Array, Uint16Array] = [s.hands(0), s.hands(1)]
    const reply: RiverReply = {
      id,
      type: 'done',
      tree,
      hands,
      iterations: s.iterations,
      exploitabilityPctPot: s.exploitabilityPctPot,
      converged: s.converged,
      ms: performance.now() - t0,
    }
    ctx.postMessage(reply, [tree.buffer, hands[0].buffer, hands[1].buffer])
  } finally {
    s.free()
    cancelled.delete(id)
  }
}

ctx.addEventListener('message', async (e: MessageEvent<WorkerRequest>) => {
  const req = e.data
  if (req.type === 'cancel') {
    cancelled.add(req.id)
    return
  }
  try {
    if (req.type === 'warm') {
      await load(req.wasmBase)
      ctx.postMessage({ id: req.id, type: 'ready' } satisfies RiverReply)
    } else await solve(req)
  } catch (err) {
    cancelled.delete(req.id)
    const message = err instanceof Error ? err.message : String(err)
    ctx.postMessage({ id: req.id, type: 'error', message } satisfies RiverReply)
  }
})
