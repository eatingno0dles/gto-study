import { useMemo, useState, useSyncExternalStore } from 'react'
import { applyAnswer, dueCount, emptyStore, parseStore, type ReviewStore, type Topic } from '../study/review'
import { allTopics } from '../study/topics'
import { useProgress, type Progress } from './progress'

// The review schedule lives in the browser only, next to the study progress, under its own key.

const KEY = 'gto-study/review/v1'

function load(): ReviewStore {
  try {
    return parseStore(localStorage.getItem(KEY))
  } catch {
    return emptyStore()
  }
}

let state: ReviewStore = load()
const listeners = new Set<() => void>()

function commit(next: ReviewStore) {
  state = next
  try {
    localStorage.setItem(KEY, JSON.stringify(state))
  } catch {
    // Storage can be unavailable (private windows); the schedule then lasts for the session only.
  }
  listeners.forEach((l) => l())
}

const subscribe = (cb: () => void) => {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export function useReviewStore(): ReviewStore {
  return useSyncExternalStore(subscribe, () => state, () => state)
}

export function recordReview(topicId: string, ok: boolean, now = Date.now()) {
  commit({ ...state, topics: { ...state.topics, [topicId]: applyAnswer(state.topics[topicId], ok, now) } })
}

export function resetReview() {
  commit(emptyStore())
}

/** When each module's gate quiz was first passed (epoch ms), for passed modules only. */
export function firstPassed(p: Progress): Map<string, number> {
  const out = new Map<string, number>()
  for (const [id, m] of Object.entries(p.modules)) {
    const times = (m?.attempts ?? []).filter((a) => a.passed).map((a) => a.at)
    if (times.length) out.set(id, Math.min(...times))
  }
  return out
}

/** The skills open for review: every skill of every module whose quiz has been passed. */
export function reviewTopics(p: Progress): Topic[] {
  const passed = firstPassed(p)
  if (!passed.size) return []
  return allTopics()
    .filter((t) => passed.has(t.module.id))
    .map((t) => ({ id: t.id, moduleId: t.module.id, unlockedAt: passed.get(t.module.id)! }))
}

/**
 * The skills open for review, the schedule, and how many are due. `now` is fixed when the
 * component mounts, which is close enough for a schedule kept in whole days.
 */
export function useReview(): { topics: Topic[]; store: ReviewStore; now: number; due: number } {
  const progress = useProgress()
  const store = useReviewStore()
  const [now] = useState(Date.now)
  const topics = useMemo(() => reviewTopics(progress), [progress])
  return { topics, store, now, due: topics.length ? dueCount(topics, store, now) : 0 }
}
