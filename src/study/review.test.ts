import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../poker/cards'
import {
  INTERVALS,
  addDays,
  applyAnswer,
  daysBetween,
  dueCount,
  emptyStore,
  interleave,
  isDue,
  parseStore,
  pickSession,
  prioritise,
  upcoming,
  type ReviewStore,
  type Topic,
} from './review'

const NOW = new Date(2026, 5, 15, 14, 30).getTime()
const day = (n: number) => addDays(NOW, n)

const topic = (id: string, moduleId = id.split('-')[0], unlockedAt = day(-30)): Topic => ({ id, moduleId, unlockedAt })

describe('review scheduling', () => {
  it('a new skill is first due the day after its module was passed', () => {
    const t = topic('m1-a', 'm1', NOW)
    expect(isDue(t, undefined, NOW)).toBe(false)
    expect(isDue(t, undefined, day(1))).toBe(true)
    expect(isDue(topic('m1-a', 'm1', day(-1)), undefined, NOW)).toBe(true)
  })

  it('right answers push the next review out along the intervals', () => {
    let s = applyAnswer(undefined, true, NOW)
    const gaps = [daysBetween(NOW, s.due)]
    let t = NOW
    for (let i = 0; i < 6; i++) {
      t = s.due + 10 * 3600_000
      s = applyAnswer(s, true, t)
      gaps.push(daysBetween(t, s.due))
    }
    expect(gaps).toEqual([1, 3, 7, 16, 35, 35, 35])
    expect(gaps.slice(0, INTERVALS.length)).toEqual([...INTERVALS])
    expect(s.seen).toBe(7)
    expect(s.right).toBe(7)
  })

  it('a wrong answer brings the skill back tomorrow and resets its box', () => {
    let s = applyAnswer(undefined, true, NOW)
    s = applyAnswer(s, true, day(1))
    s = applyAnswer(s, true, day(4))
    expect(s.box).toBe(3)
    s = applyAnswer(s, false, day(11))
    expect(s.box).toBe(0)
    expect(daysBetween(day(11), s.due)).toBe(1)
    expect(s.right).toBe(3)
    expect(s.seen).toBe(4)
  })

  it('a second right answer on the same day does not move the skill up again', () => {
    const a = applyAnswer(undefined, true, NOW)
    const b = applyAnswer(a, true, NOW + 60_000)
    expect(b.box).toBe(a.box)
    expect(b.due).toBe(a.due)
    expect(b.seen).toBe(2)
  })

  it('due skills come first, most overdue first, then the least recently seen', () => {
    const topics = ['m0-a', 'm0-b', 'm1-a', 'm1-b', 'm2-a'].map((id) => topic(id))
    const store: ReviewStore = {
      version: 1,
      topics: {
        'm0-a': { box: 2, due: day(5), last: day(-2), seen: 2, right: 2 },
        'm0-b': { box: 1, due: day(-1), last: day(-2), seen: 1, right: 1 },
        'm1-a': { box: 3, due: day(-4), last: day(-11), seen: 3, right: 3 },
        'm1-b': { box: 4, due: day(9), last: day(-20), seen: 4, right: 4 },
        'm2-a': { box: 1, due: day(0), last: day(-1), seen: 1, right: 1 },
      },
    }
    expect(prioritise(topics, store, NOW).map((t) => t.id)).toEqual(['m1-a', 'm0-b', 'm2-a', 'm1-b', 'm0-a'])
    expect(dueCount(topics, store, NOW)).toBe(3)
  })

  it('a session never serves the same skill twice in a row when there is another', () => {
    const few = [topic('m0-a'), topic('m0-b'), topic('m0-c')]
    const many = ['m0-a', 'm0-b', 'm0-c', 'm1-a', 'm1-b', 'm2-a', 'm2-b', 'm2-c', 'm3-a', 'm3-b', 'm3-c', 'm3-d'].map((id) => topic(id))
    for (const list of [few, many, [topic('m0-a'), topic('m0-b')]]) {
      for (let seed = 1; seed < 40; seed++) {
        const s = pickSession(list, emptyStore(), NOW, 10, mulberry32(seed))
        expect(s.length).toBe(10)
        for (let i = 1; i < s.length; i++) expect(s[i].id).not.toBe(s[i - 1].id)
      }
    }
  })

  it('a session mixes modules rather than grouping them', () => {
    const topics = ['m0-a', 'm0-b', 'm0-c', 'm0-d', 'm1-a', 'm1-b', 'm1-c', 'm1-d', 'm2-a', 'm2-b'].map((id) => topic(id))
    const s = pickSession(topics, emptyStore(), NOW, 10, mulberry32(3))
    for (let i = 1; i < s.length; i++) expect(s[i].moduleId).not.toBe(s[i - 1].moduleId)
  })

  it('interleave keeps the same skill apart and only gives up when nothing else is left', () => {
    const a = topic('m0-a')
    const b = topic('m0-b')
    expect(interleave([a, a, a, b, b]).map((t) => t.id)).toEqual(['m0-a', 'm0-b', 'm0-a', 'm0-b', 'm0-a'])
    expect(interleave([a, a]).map((t) => t.id)).toEqual(['m0-a', 'm0-a'])
  })

  it('a session takes due skills before others and each skill once when there are enough', () => {
    const topics = Array.from({ length: 20 }, (_, i) => topic(`m${i % 4}-t${i}`))
    const store: ReviewStore = { version: 1, topics: {} }
    // Everything is scheduled for later except three skills.
    for (const t of topics) store.topics[t.id] = { box: 2, due: day(4), last: day(-3), seen: 2, right: 2 }
    for (const id of ['m1-t5', 'm2-t10', 'm3-t15']) store.topics[id] = { box: 1, due: day(-1), last: day(-2), seen: 1, right: 1 }
    const s = pickSession(topics, store, NOW, 10, mulberry32(9))
    expect(new Set(s.map((t) => t.id)).size).toBe(10)
    for (const id of ['m1-t5', 'm2-t10', 'm3-t15']) expect(s.map((t) => t.id)).toContain(id)
  })

  it('upcoming groups skills by the day they fall due', () => {
    const topics = [topic('m0-a'), topic('m0-b'), topic('m0-c')]
    const store: ReviewStore = {
      version: 1,
      topics: {
        'm0-a': { box: 1, due: day(1), last: NOW, seen: 1, right: 1 },
        'm0-b': { box: 2, due: day(3), last: NOW, seen: 2, right: 2 },
      },
    }
    expect(upcoming(topics, store, NOW)).toEqual([
      { days: 0, count: 1 },
      { days: 1, count: 1 },
      { days: 3, count: 1 },
    ])
  })
})

describe('review storage', () => {
  it('ignores missing, corrupt or foreign data', () => {
    for (const raw of [null, '', 'not json', '42', 'null', '[]', '{"version":2,"topics":{}}', '{"version":1,"topics":[]}', '{"version":1}'])
      expect(parseStore(raw)).toEqual(emptyStore())
  })

  it('keeps good entries and drops broken ones', () => {
    const good = { box: 2, due: day(3), last: NOW, seen: 4, right: 3 }
    const raw = JSON.stringify({
      version: 1,
      topics: { 'm1-a': good, 'm1-b': { box: 'x', due: 1, last: 1, seen: 1, right: 1 }, 'm1-c': null, 'm1-d': { box: 99, due: 1, last: 1, seen: 1, right: 1 } },
    })
    const s = parseStore(raw)
    expect(s.topics['m1-a']).toEqual(good)
    expect(s.topics['m1-b']).toBeUndefined()
    expect(s.topics['m1-c']).toBeUndefined()
    expect(s.topics['m1-d'].box).toBe(INTERVALS.length)
  })
})
