/// <reference lib="webworker" />
// Exact per-hand equities (comboEquity.ts) off the main thread: a flop takes about a million hand
// evaluations, too slow to run while the page is drawing.
import { comboEquities } from './comboEquity'

export interface ComboEquityRequest {
  id: number
  hole: number[]
  board: number[]
  hands: Uint8Array
  include: Uint8Array
}

self.onmessage = (e: MessageEvent<ComboEquityRequest>) => {
  const { id, hole, board, hands, include } = e.data
  try {
    const eq = comboEquities(hole, board, hands, include)
    ;(self as unknown as Worker).postMessage({ id, eq }, [eq.buffer])
  } catch (err) {
    ;(self as unknown as Worker).postMessage({ id, error: err instanceof Error ? err.message : String(err) })
  }
}
