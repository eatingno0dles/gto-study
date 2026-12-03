import { useSyncExternalStore } from 'react'

// Study progress lives in the browser only (localStorage). There is no account or server.

export interface GateAttempt {
  /** Epoch milliseconds */
  at: number
  score: number
  total: number
  passed: boolean
}

export interface ModuleProgress {
  attempts: GateAttempt[]
}

export type Theme = 'system' | 'dark' | 'light'

export interface Settings {
  theme: Theme
  fourColour: boolean
  unlockAll: boolean
}

export interface Progress {
  version: 1
  modules: Record<string, ModuleProgress>
  settings: Settings
}

export type ModuleStatus = 'locked' | 'open' | 'passed' | 'mastered'

/** Share of gate questions needed to pass. */
export const PASS_MARK = 0.85

const KEY = 'gto-study/progress/v1'

const defaults = (): Progress => ({
  version: 1,
  modules: {},
  settings: { theme: 'system', fourColour: true, unlockAll: false },
})

function load(): Progress {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return defaults()
    const parsed = JSON.parse(raw) as Progress
    if (parsed.version !== 1) return defaults()
    return { ...defaults(), ...parsed, settings: { ...defaults().settings, ...parsed.settings } }
  } catch {
    return defaults()
  }
}

let state: Progress = load()
const listeners = new Set<() => void>()

function commit(next: Progress) {
  state = next
  try {
    localStorage.setItem(KEY, JSON.stringify(state))
  } catch {
    // Storage can be unavailable (private windows); progress then lasts for the session only.
  }
  listeners.forEach((l) => l())
}

const subscribe = (cb: () => void) => {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export function useProgress(): Progress {
  return useSyncExternalStore(subscribe, () => state, () => state)
}

export function recordAttempt(moduleId: string, score: number, total: number) {
  const passed = score / total >= PASS_MARK
  const prev = state.modules[moduleId]?.attempts ?? []
  commit({
    ...state,
    modules: {
      ...state.modules,
      [moduleId]: { attempts: [...prev, { at: Date.now(), score, total, passed }] },
    },
  })
  return passed
}

export function updateSettings(patch: Partial<Settings>) {
  commit({ ...state, settings: { ...state.settings, ...patch } })
}

export function resetProgress() {
  commit({ ...defaults(), settings: state.settings })
}

const dayKey = (ms: number) => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`
}

/** Distinct calendar days on which the gate was passed. Two or more counts as mastered. */
export function passedDays(p: Progress, moduleId: string): number {
  const days = new Set((p.modules[moduleId]?.attempts ?? []).filter((a) => a.passed).map((a) => dayKey(a.at)))
  return days.size
}

export function bestScore(p: Progress, moduleId: string): GateAttempt | undefined {
  const attempts = p.modules[moduleId]?.attempts ?? []
  return attempts.reduce<GateAttempt | undefined>(
    (best, a) => (!best || a.score / a.total > best.score / best.total ? a : best),
    undefined,
  )
}

/**
 * A module opens once the one before it has been passed. Passing on a second day marks it
 * mastered, so the gate checks that the material was retained and not just crammed.
 */
export function moduleStatus(p: Progress, orderedIds: readonly string[], moduleId: string): ModuleStatus {
  const days = passedDays(p, moduleId)
  if (days >= 2) return 'mastered'
  if (days === 1) return 'passed'
  const i = orderedIds.indexOf(moduleId)
  if (i <= 0 || p.settings.unlockAll) return 'open'
  return passedDays(p, orderedIds[i - 1]) >= 1 ? 'open' : 'locked'
}
