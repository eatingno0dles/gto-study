import { useSyncExternalStore } from 'react'
import { decisionRecord, type DecisionInput, type LogMode, type PfDecisionRec } from './leaks'

// Every graded postflop decision from the three postflop drills, kept in the browser
// (localStorage) for the weak-spots page: the most recent MAX records.

const KEY = 'gto-study/postflop/decisions/v1'
const MAX = 3000

interface Stored {
  v: 1
  recs: PfDecisionRec[]
}

function load(): PfDecisionRec[] {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return []
    const p = JSON.parse(raw) as Stored
    return p.v === 1 && Array.isArray(p.recs) ? p.recs : []
  } catch {
    return []
  }
}

let state: PfDecisionRec[] = typeof localStorage === 'undefined' ? [] : load()
const listeners = new Set<() => void>()

function commit(next: PfDecisionRec[]) {
  state = next
  try {
    localStorage.setItem(KEY, JSON.stringify({ v: 1, recs: state } satisfies Stored))
  } catch {
    // Private windows or full storage: the log lasts for this visit only.
  }
  listeners.forEach((l) => l())
}

const subscribe = (cb: () => void) => {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export const useDecisionLog = () => useSyncExternalStore(subscribe, () => state, () => state)
export const decisionLog = () => state

/** Logs one graded decision. */
export function logDecision(mode: LogMode, x: DecisionInput) {
  try {
    commit([...state, decisionRecord(mode, x)].slice(-MAX))
  } catch {
    // A decision the classifier cannot read is left out rather than breaking the drill.
  }
}

export function clearDecisionLog() {
  commit([])
}
