import { decompress } from 'fzstd'
import { decodeFile, type PfFile } from './format'

// The postflop library lives in Cloudflare R2 (too large for GitHub Pages). See engine/postflop/FORMAT.md.

export const LIBRARY_BASE = 'https://pub-b7eb2b889e3440198eb96f5702e7d1e7.r2.dev/postflop/v1'

export interface PfSpot {
  id: string
  label: string
  preflop: string
  line: string
  oop: string
  ip: string
  potBb: number
  stackBb: number
  reach: number
  /** Built spots (custom/<id> from the spot builder): 169 class weights per player, [OOP, IP]. */
  weights?: [number[], number[]]
}

export interface PfFlopRecord {
  flop: string
  file: string
  bytes: number
  rawBytes: number
  stratum: string
  share: number
  hands: [number, number]
  iterations: number
  exploitabilityPctPot: number
  reachedTarget: boolean
  compressed: boolean
  /** EV sidecar (ev/<flop>/*.zst, see ev.ts): total compressed bytes and chips per step. Absent for flops without one. */
  evBytes?: number
  evUnit?: number
}

export interface PfIndex {
  version: number
  format: number
  spot: PfSpot
  settings: {
    tree: string
    sizes: Record<string, string[]>
    addAllinThreshold: number
    forceAllinThreshold: number
    mergingThreshold: number
    targetPctPot: number
    pot: number
    stack: number
    chipsPerBb: number
  }
  solver: { name: string; repo?: string; commit?: string }
  flopSet: { count: number; classes: number }
  generatedAt?: string
  runUrl?: string
  flops: PfFlopRecord[]
}

/** The spots the site knows about. */
export const PF_SPOTS: { id: string; label: string }[] = [
  { id: 'srp-btn-bb', label: 'BTN opens, BB calls' },
  { id: 'srp-co-bb', label: 'CO opens, BB calls' },
  { id: 'srp-sb-bb', label: 'SB opens, BB calls' },
  { id: '3bp-bb-btn', label: 'BTN opens, BB 3-bets, BTN calls' },
  { id: 'srp-hj-bb', label: 'HJ opens, BB calls' },
  { id: 'srp-utg-bb', label: 'UTG opens, BB calls' },
  { id: '3bp-bb-sb', label: 'SB opens, BB 3-bets, SB calls' },
  { id: '3bp-sb-btn', label: 'BTN opens, SB 3-bets, BTN calls' },
  { id: '3bp-btn-co', label: 'CO opens, BTN 3-bets, CO calls' },
]

/** Further spots, offered once the library has them (see liveSpots). */
export const MORE_SPOTS: { id: string; label: string; group: string }[] = [
  { id: 'srp-hj-sb', label: 'HJ opens, SB calls', group: 'Single-raised pots' },
  { id: 'srp-utg-sb', label: 'UTG opens, SB calls', group: 'Single-raised pots' },
  { id: 'srp-btn-sb', label: 'BTN opens, SB calls', group: 'Single-raised pots' },
  { id: 'srp-co-sb', label: 'CO opens, SB calls', group: 'Single-raised pots' },
  { id: '3bp-sb-co', label: 'CO opens, SB 3-bets, CO calls', group: '3-bet pots' },
  { id: '3bp-bb-co', label: 'CO opens, BB 3-bets, CO calls', group: '3-bet pots' },
  { id: '3bp-co-hj', label: 'HJ opens, CO 3-bets, HJ calls', group: '3-bet pots' },
  { id: '3bp-btn-hj', label: 'HJ opens, BTN 3-bets, HJ calls', group: '3-bet pots' },
  { id: '3bp-sb-hj', label: 'HJ opens, SB 3-bets, HJ calls', group: '3-bet pots' },
  { id: '3bp-bb-hj', label: 'HJ opens, BB 3-bets, HJ calls', group: '3-bet pots' },
  { id: '3bp-hj-utg', label: 'UTG opens, HJ 3-bets, UTG calls', group: '3-bet pots' },
  { id: '3bp-co-utg', label: 'UTG opens, CO 3-bets, UTG calls', group: '3-bet pots' },
  { id: '3bp-btn-utg', label: 'UTG opens, BTN 3-bets, UTG calls', group: '3-bet pots' },
  { id: '3bp-sb-utg', label: 'UTG opens, SB 3-bets, UTG calls', group: '3-bet pots' },
  { id: '3bp-bb-utg', label: 'UTG opens, BB 3-bets, UTG calls', group: '3-bet pots' },
  { id: '4bp-co-btn', label: 'CO opens, BTN 3-bets, CO 4-bets, BTN calls', group: '4-bet pots' },
  { id: '4bp-hj-btn', label: 'HJ opens, BTN 3-bets, HJ 4-bets, BTN calls', group: '4-bet pots' },
  { id: '4bp-hj-co', label: 'HJ opens, CO 3-bets, HJ 4-bets, CO calls', group: '4-bet pots' },
  { id: '4bp-sb-bb', label: 'SB opens, BB 3-bets, SB 4-bets, BB calls', group: '4-bet pots' },
  { id: '4bp-btn-sb', label: 'BTN opens, SB 3-bets, BTN 4-bets, SB calls', group: '4-bet pots' },
  { id: '4bp-btn-bb', label: 'BTN opens, BB 3-bets, BTN 4-bets, BB calls', group: '4-bet pots' },
]
export const isKnownSpot = (id: string) => PF_SPOTS.some((s) => s.id === id) || MORE_SPOTS.some((s) => s.id === id)

let live: Promise<typeof MORE_SPOTS> | null = null
/**
 * The further spots the library has solved so far: the solve pipeline keeps a small list of them
 * (postflop/v1/spots.json). A spot counts once at least half its flops are there. Resolves to an
 * empty list if the list cannot be read, so the site falls back to the main spots.
 */
export function liveSpots(): Promise<typeof MORE_SPOTS> {
  live ??= fetch(`${LIBRARY_BASE}/spots.json`)
    .then((r) => (r.ok ? (r.json() as Promise<{ spots?: { id: string; flops: number }[] }>) : { spots: [] }))
    .then((m) => {
      const ready = new Set((m.spots ?? []).filter((x) => x.flops >= 40).map((x) => x.id))
      return MORE_SPOTS.filter((s) => ready.has(s.id))
    })
    .catch(() => {
      live = null
      return []
    })
  return live
}

/** The solve-request Worker (engine/solve-request); empty until it is deployed. */
export const SOLVE_URL = (import.meta.env.VITE_SOLVE_URL as string | undefined) || ''
/** Flops solved on request live at custom/<id> beside the library spots. */
export const isCustomSpot = (id: string) => /^custom\/[0-9a-f]{16}$/.test(id)

const indexCache = new Map<string, Promise<PfIndex>>()
const fileCache = new Map<string, Promise<PfFile>>()

function cached<T>(cache: Map<string, Promise<T>>, key: string, make: () => Promise<T>): Promise<T> {
  let p = cache.get(key)
  if (!p) {
    p = make()
    // A failed load is not cached, so a retry fetches again.
    p.catch(() => cache.delete(key))
    cache.set(key, p)
  }
  return p
}

async function get(url: string): Promise<Response> {
  let r: Response
  try {
    r = await fetch(url)
  } catch {
    throw new Error('unreachable')
  }
  if (r.status === 404) throw new Error('missing')
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return r
}

// Flop files and EV chunks are cached by browsers for a week. When a flop is solved again its size
// changes, so a query with the size from the index (`?b=<bytes>`) gives the new file a new URL, and
// a new tree is never paired with old EVs (or the other way round).
const busters = new Map<string, string>()

/** The cache-busting query for a flop file or a flop's EV directory, once the spot's index is loaded. */
export const bustQuery = (key: string) => busters.get(key) ?? ''
const fileKey = (spot: string, file: string) => `${spot}/${file}`
export const evKey = (spot: string, flop: string) => `${spot}/ev/${flop}`

export const loadIndex = (spot: string) =>
  cached(indexCache, spot, async () => {
    const index = (await (await get(`${LIBRARY_BASE}/${spot}/index.json`)).json()) as PfIndex
    for (const rec of index.flops ?? []) {
      if (rec.bytes) busters.set(fileKey(spot, rec.file), `?b=${rec.bytes}`)
      if (rec.evBytes !== undefined) busters.set(evKey(spot, rec.flop), `?b=${rec.evBytes}`)
    }
    return index
  })

/** Decoded flops are 3–10 MB each, so only the most recently used few are kept. */
const MAX_FLOPS = 6

export function loadFlop(spot: string, file: string): Promise<PfFile> {
  const key = `${spot}/${file}`
  const hit = fileCache.get(key)
  if (hit) {
    fileCache.delete(key)
    fileCache.set(key, hit)
    return hit
  }
  const p = cached(fileCache, key, async () => {
    const packed = new Uint8Array(await (await get(`${LIBRARY_BASE}/${spot}/${file}${bustQuery(fileKey(spot, file))}`)).arrayBuffer())
    return decodeFile(decompress(packed))
  })
  while (fileCache.size > MAX_FLOPS) fileCache.delete(fileCache.keys().next().value!)
  return p
}

export function describeLoadError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e)
  if (m === 'unreachable') return 'The flop library could not be reached. Check your connection and try again.'
  if (m === 'missing') return 'This flop is not in the library yet.'
  return `The flop could not be loaded: ${m}`
}
