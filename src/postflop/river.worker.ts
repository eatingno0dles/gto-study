/// <reference lib="webworker" />
// Runs river re-solves off the main thread. The WASM module (engine/river-wasm, copied to
// public/wasm by `npm run wasm`) is loaded on the first request.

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

const ctx = self as unknown as DedicatedWorkerGlobalScope
let mod: Promise<RiverModule> | null = null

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

ctx.addEventListener('message', async (e: MessageEvent<RiverRequest>) => {
  const { id, wasmBase, inputs, settings } = e.data
  try {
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
      let last = 0
      while (!s.converged && s.iterations < settings.maxIterations) {
        const expl = s.step(Math.min(10, settings.maxIterations - s.iterations))
        const now = performance.now()
        if (now - last > 100) {
          last = now
          ctx.postMessage({ id, type: 'progress', iterations: s.iterations, exploitabilityPctPot: expl, ms: now - t0 } satisfies RiverReply)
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
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    ctx.postMessage({ id, type: 'error', message } satisfies RiverReply)
  }
})
