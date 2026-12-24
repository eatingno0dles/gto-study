import { useEffect, useState } from 'react'
import type { PreflopSetup } from '../practice/setup'
import { loadSolution, type PreflopSolution } from './data'
import type { Spot, SpotRecord } from './trainer'

// The preflop drill's saved results and the pieces the Practice hub shares with it.

// ---------- Saved results (this browser only) ----------

const KEY = 'gto-study/preflop-trainer/v1'
export type Records = Record<string, Record<string, SpotRecord>>

export function loadRecords(): Records {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Records
  } catch {
    return {}
  }
}
export function saveRecords(r: Records) {
  try {
    localStorage.setItem(KEY, JSON.stringify(r))
  } catch {
    // Unavailable storage: results last for this visit only.
  }
}

/** The preflop solution with this id, once loaded (null while loading). */
export function usePreflopSolution(id: string): { id: string; data?: PreflopSolution; error?: string } | null {
  const [state, setState] = useState<{ id: string; data?: PreflopSolution; error?: string } | null>(null)
  useEffect(() => {
    let live = true
    loadSolution(id).then(
      (data) => live && setState({ id, data }),
      (e: Error) => live && setState({ id, error: e.message }),
    )
    return () => {
      live = false
    }
  }, [id])
  return state && state.id === id ? state : null
}

/** The spots a preflop drill with these settings deals from. */
export function drillSpots(all: Spot[], setup: PreflopSetup): Spot[] {
  return all.filter((s) => setup.types.includes(s.type) && (setup.heroes.length === 0 || setup.heroes.includes(s.hero)))
}

/** For the hub: spots practised and the share answered without a miss, over each spot's recent answers. */
export function preflopStats(): { spots: number; answers: number; good: number } {
  const out = { spots: 0, answers: 0, good: 0 }
  for (const sol of Object.values(loadRecords()))
    for (const r of Object.values(sol)) {
      if (!r?.recent?.length) continue
      out.spots++
      out.answers += r.recent.length
      out.good += r.recent.filter((v) => v === 1).length
    }
  return out
}
