import { SOLUTIONS, type SpotType } from '../preflop/data'
import type { DrillPreset } from '../postflop/leaks'
import { isKnownSpot } from '../postflop/load'
import type { TrainStreet } from '../postflop/trainer'

// The Practice hub's settings: which drill is selected and the options of each, remembered per
// device (localStorage). Postflop spots and seats are shared by the three postflop drills.

export type DrillId = 'preflop' | 'single' | 'full' | 'steps'
export const DRILLS: DrillId[] = ['preflop', 'single', 'full', 'steps']
export type Seat = 'oop' | 'ip'
/** Full hands: grade each decision as it is made, or only once the hand is over. */
export type HandFeedback = 'step' | 'end'

export interface PreflopSetup {
  solution: string
  types: SpotType[]
  /** Hero positions; empty = all. */
  heroes: string[]
  skipObvious: boolean
}

export interface PostSetup {
  spots: string[]
  seats: Seat[]
  /** Single decisions only. */
  streets: TrainStreet[]
  skipPure: boolean
  /** Full hands only. */
  feedback: HandFeedback
  /** Single decisions and full hands: play the preflop action out on the table before each hand. */
  replay: boolean
}

export interface PracticeSetup {
  drill: DrillId
  preflop: PreflopSetup
  post: PostSetup
}

const KEY = 'gto-study/practice/setup/v1'
const TYPES: SpotType[] = ['open', 'vsOpen', 'vs3bet', 'vs4bet']

export const defaultSetup = (): PracticeSetup => ({
  drill: 'preflop',
  preflop: { solution: SOLUTIONS[0].id, types: ['open', 'vsOpen'], heroes: [], skipObvious: true },
  post: { spots: ['srp-btn-bb'], seats: ['oop', 'ip'], streets: ['flop'], skipPure: true, feedback: 'step', replay: true },
})

const arr = <T>(x: unknown, ok: (v: unknown) => v is T): T[] | null => (Array.isArray(x) ? x.filter(ok) : null)
const isSeat = (v: unknown): v is Seat => v === 'oop' || v === 'ip'
const isStreet = (v: unknown): v is TrainStreet => v === 'flop' || v === 'turn'
const isSpot = (v: unknown): v is string => typeof v === 'string' && isKnownSpot(v)

/** Settings read back from storage (or anywhere): anything missing or unknown falls back to the default. */
export function cleanSetup(raw: unknown): PracticeSetup {
  const d = defaultSetup()
  if (!raw || typeof raw !== 'object') return d
  const r = raw as { drill?: unknown; preflop?: Partial<Record<keyof PreflopSetup, unknown>>; post?: Partial<Record<keyof PostSetup, unknown>> }
  const pre = r.preflop ?? {}
  const post = r.post ?? {}
  const types = arr(pre.types, (v): v is SpotType => TYPES.includes(v as SpotType))
  const spots = arr(post.spots, isSpot)
  const seats = arr(post.seats, isSeat)
  const streets = arr(post.streets, isStreet)
  return {
    drill: DRILLS.includes(r.drill as DrillId) ? (r.drill as DrillId) : d.drill,
    preflop: {
      solution: SOLUTIONS.some((s) => s.id === pre.solution) ? (pre.solution as string) : d.preflop.solution,
      types: types?.length ? types : d.preflop.types,
      heroes: arr(pre.heroes, (v): v is string => typeof v === 'string') ?? d.preflop.heroes,
      skipObvious: typeof pre.skipObvious === 'boolean' ? pre.skipObvious : d.preflop.skipObvious,
    },
    post: {
      spots: spots?.length ? spots : d.post.spots,
      seats: seats?.length ? seats : d.post.seats,
      streets: streets?.length ? streets : d.post.streets,
      skipPure: typeof post.skipPure === 'boolean' ? post.skipPure : d.post.skipPure,
      feedback: post.feedback === 'end' ? 'end' : 'step',
      replay: typeof post.replay === 'boolean' ? post.replay : d.post.replay,
    },
  }
}

export function loadSetup(): PracticeSetup {
  try {
    return cleanSetup(JSON.parse(localStorage.getItem(KEY) ?? 'null'))
  } catch {
    return defaultSetup()
  }
}

export function saveSetup(s: PracticeSetup) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s))
  } catch {
    // Unavailable storage: the settings last for this visit.
  }
}

// ---------- Presets in the address (from the weak-spots page) ----------

/** The hub's address with a drill preselected: `/practice?drill=single&spots=…&seats=…&streets=…`. */
export function presetPath(p: DrillPreset): string {
  const q = new URLSearchParams({ drill: p.drill, spots: p.spots.join(','), seats: p.seats.join(','), streets: p.streets.join(',') })
  return `/practice?${q.toString()}`
}

/** The settings with a preset from the address applied, or null when the query has none. */
export function applyPreset(s: PracticeSetup, query: string): PracticeSetup | null {
  const q = new URLSearchParams(query)
  const drill = q.get('drill')
  if (drill !== 'single' && drill !== 'full') return null
  const list = (k: string) => (q.get(k) ?? '').split(',').filter(Boolean)
  const spots = list('spots').filter(isSpot)
  const seats = list('seats').filter(isSeat)
  const streets = list('streets').filter(isStreet)
  return {
    ...s,
    drill,
    post: {
      ...s.post,
      spots: spots.length ? spots : s.post.spots,
      seats: seats.length ? seats : s.post.seats,
      streets: streets.length ? streets : s.post.streets,
    },
  }
}
