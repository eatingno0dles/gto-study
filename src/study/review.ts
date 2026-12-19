import type { Rng } from '../poker/cards'

// Spaced, mixed review of passed modules. Pure logic only: no React, no storage.
//
// Questions are generated with fresh numbers every time, so the unit that is scheduled is the
// skill (one question generator, identified by the id its questions carry), not a literal question.
// Each skill sits in a Leitner box. A right answer moves it up one box and out to the next interval
// (1, 3, 7, 16, then every 35 days); a wrong answer drops it to the bottom box, due tomorrow. A skill
// nobody has reviewed yet is first due the day after its module was passed. Sessions take what is
// due first (most overdue first), then fill up with the skills seen least recently, and are
// interleaved so the same skill never comes twice in a row and neighbours come from different
// modules where possible.

/** Days until the next review after a right answer, by box (the number of right answers in a row). */
export const INTERVALS = [1, 3, 7, 16, 35] as const

export const DAY_MS = 86_400_000

export interface TopicState {
  /** Right answers in a row (0 after a miss). */
  box: number
  /** Epoch ms of the local midnight from which the skill is due. */
  due: number
  /** Epoch ms of the last answer. */
  last: number
  /** Answers given, and how many were right. */
  seen: number
  right: number
}

export interface ReviewStore {
  version: 1
  topics: Record<string, TopicState>
}

/** A skill that can be reviewed: one generator of a passed module. */
export interface Topic {
  id: string
  moduleId: string
  /** Epoch ms when its module was first passed. */
  unlockedAt: number
}

export const emptyStore = (): ReviewStore => ({ version: 1, topics: {} })

/** Local midnight at the start of the day holding `ms`. */
export function startOfDay(ms: number): number {
  const d = new Date(ms)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** Local midnight `n` calendar days after the day holding `ms` (safe across clock changes). */
export function addDays(ms: number, n: number): number {
  const d = new Date(startOfDay(ms))
  d.setDate(d.getDate() + n)
  return d.getTime()
}

/** Whole calendar days from the day of `from` to the day of `to`. */
export function daysBetween(from: number, to: number): number {
  return Math.round((startOfDay(to) - startOfDay(from)) / DAY_MS)
}

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)

/** Reads stored JSON, keeping only well-formed entries. Anything unreadable gives an empty store. */
export function parseStore(raw: string | null | undefined): ReviewStore {
  if (!raw) return emptyStore()
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return emptyStore()
  }
  if (!parsed || typeof parsed !== 'object') return emptyStore()
  const p = parsed as { version?: unknown; topics?: unknown }
  if (p.version !== 1 || !p.topics || typeof p.topics !== 'object' || Array.isArray(p.topics)) return emptyStore()
  const topics: Record<string, TopicState> = {}
  for (const [id, v] of Object.entries(p.topics as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue
    const t = v as Record<string, unknown>
    if (![t.box, t.due, t.last, t.seen, t.right].every(isNum)) continue
    topics[id] = {
      box: Math.max(0, Math.min(INTERVALS.length, Math.floor(t.box as number))),
      due: t.due as number,
      last: t.last as number,
      seen: Math.max(0, t.seen as number),
      right: Math.max(0, t.right as number),
    }
  }
  return { version: 1, topics }
}

/** When a skill is next due: its scheduled day, or for a new skill the day after its module was passed. */
export function dueAt(topic: Topic, state: TopicState | undefined): number {
  return state ? state.due : addDays(topic.unlockedAt, 1)
}

export const isDue = (topic: Topic, state: TopicState | undefined, now: number) => dueAt(topic, state) <= now

/**
 * The new state of a skill after one answer. A right answer moves it up a box at most once per day
 * (so a repeat in the same session, or a second session that day, does not race it ahead); a wrong
 * answer always sends it back to the bottom, due tomorrow.
 */
export function applyAnswer(prev: TopicState | undefined, ok: boolean, now: number): TopicState {
  const seen = (prev?.seen ?? 0) + 1
  const right = (prev?.right ?? 0) + (ok ? 1 : 0)
  if (!ok) return { box: 0, due: addDays(now, 1), last: now, seen, right }
  if (prev && prev.box > 0 && daysBetween(prev.last, now) === 0) return { ...prev, last: now, seen, right }
  const box = Math.min((prev?.box ?? 0) + 1, INTERVALS.length)
  return { box, due: addDays(now, INTERVALS[box - 1]), last: now, seen, right }
}

/**
 * Skills in the order they should be reviewed: due ones first (most overdue first), then the rest
 * by how long ago they were last seen (never seen counts as longest). Ties are broken at random.
 */
export function prioritise(topics: readonly Topic[], store: ReviewStore, now: number, rng: Rng = Math.random): Topic[] {
  const keyed = topics.map((t) => {
    const s = store.topics[t.id]
    const due = dueAt(t, s)
    return { t, due: due <= now, at: due, last: s?.last ?? 0, r: rng() }
  })
  keyed.sort((a, b) => {
    if (a.due !== b.due) return a.due ? -1 : 1
    if (a.due && a.at !== b.at) return a.at - b.at
    if (a.last !== b.last) return a.last - b.last
    return a.r - b.r
  })
  return keyed.map((k) => k.t)
}

/**
 * Orders a list so that the same skill never comes twice in a row when anything else is left,
 * and consecutive items come from different modules where possible. Earlier items keep priority.
 */
export function interleave(items: readonly Topic[]): Topic[] {
  const left = [...items]
  const out: Topic[] = []
  while (left.length) {
    const prev = out[out.length - 1]
    let i = prev ? left.findIndex((t) => t.id !== prev.id && t.moduleId !== prev.moduleId) : 0
    if (i < 0) i = left.findIndex((t) => t.id !== prev.id)
    if (i < 0) i = 0
    out.push(left.splice(i, 1)[0])
  }
  return out
}

/**
 * The skills for one session of `n` questions: the highest-priority skills, each once, cycling
 * round again only when there are fewer skills than questions; then interleaved.
 */
export function pickSession(
  topics: readonly Topic[],
  store: ReviewStore,
  now: number,
  n: number,
  rng: Rng = Math.random,
): Topic[] {
  if (!topics.length || n <= 0) return []
  const order = prioritise(topics, store, now, rng)
  const chosen: Topic[] = []
  for (let i = 0; i < n; i++) chosen.push(order[i % order.length])
  return interleave(chosen)
}

export const dueCount = (topics: readonly Topic[], store: ReviewStore, now: number) =>
  topics.filter((t) => isDue(t, store.topics[t.id], now)).length

/** How many skills fall due on each coming day (day 0 = today, including anything overdue). */
export function upcoming(topics: readonly Topic[], store: ReviewStore, now: number): { days: number; count: number }[] {
  const by = new Map<number, number>()
  for (const t of topics) {
    const d = Math.max(0, daysBetween(now, dueAt(t, store.topics[t.id])))
    by.set(d, (by.get(d) ?? 0) + 1)
  }
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([days, count]) => ({ days, count }))
}

/** "today", "tomorrow", "in 3 days", "in 5 weeks". */
export function whenText(days: number): string {
  if (days <= 0) return 'today'
  if (days === 1) return 'tomorrow'
  if (days < 14) return `in ${days} days`
  if (days < 60) return `in ${Math.round(days / 7)} weeks`
  return `in ${Math.round(days / 30)} months`
}
