import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../poker/cards'
import { reviewTopics } from '../lib/reviewStore'
import type { Progress } from '../lib/progress'
import { MODULES } from './curriculum'
import { allTopics } from './topics'

describe('review topics', () => {
  it('has one skill per distinct gate generator, each with a fixed id and a name', () => {
    const topics = allTopics()
    const generators = MODULES.reduce((n, m) => n + new Set(m.gate ?? []).size, 0)
    expect(topics.length).toBe(generators)
    expect(new Set(topics.map((t) => t.id)).size).toBe(topics.length)
    const rng = mulberry32(42)
    for (const t of topics) {
      expect(t.id.startsWith(`${t.module.id}-`)).toBe(true)
      // The schedule is keyed by this id, so every question of a generator must carry it.
      for (let i = 0; i < 30; i++) expect(t.generator(rng).id).toBe(t.id)
      expect(t.label, t.id).not.toMatch(/^[a-z]/)
    }
  })

  it('only passed modules are open for review, from the day they were first passed', () => {
    const at = new Date(2026, 3, 2).getTime()
    const p: Progress = {
      version: 1,
      settings: { theme: 'system', fourColour: true, unlockAll: true },
      modules: {
        m0: { attempts: [{ at: at + 5, score: 9, total: 10, passed: true }, { at, score: 10, total: 10, passed: true }] },
        m1: { attempts: [{ at, score: 3, total: 10, passed: false }] },
      },
    }
    const open = reviewTopics(p)
    expect(open.length).toBe(new Set(MODULES[0].gate).size)
    expect(open.every((t) => t.moduleId === 'm0' && t.unlockedAt === at)).toBe(true)
  })
})
