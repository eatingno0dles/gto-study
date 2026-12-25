import { describe, expect, it } from 'vitest'
import { applyPreset, cleanSetup, defaultSetup, presetPath } from './setup'

describe('practice settings', () => {
  it('falls back to the defaults for anything missing or unknown', () => {
    expect(cleanSetup(null)).toEqual(defaultSetup())
    const s = cleanSetup({ drill: 'full', post: { spots: ['srp-co-bb', 'nope'], seats: [], feedback: 'end' }, preflop: { types: ['vs3bet', 'x'] } })
    expect(s.drill).toBe('full')
    expect(s.post.spots).toEqual(['srp-co-bb'])
    expect(s.post.seats).toEqual(['oop', 'ip'])
    expect(s.post.feedback).toBe('end')
    expect(s.post.replay).toBe(true)
    expect(cleanSetup({ post: { replay: false } }).post.replay).toBe(false)
    expect(s.preflop.types).toEqual(['vs3bet'])
    expect(cleanSetup({ drill: 'golf' }).drill).toBe('preflop')
  })

  it('round-trips a drill preset through the address', () => {
    const path = presetPath({ drill: 'single', spots: ['srp-co-bb', '3bp-bb-btn'], seats: ['ip'], streets: ['turn'] })
    expect(path.startsWith('/practice?')).toBe(true)
    const s = applyPreset(defaultSetup(), path.split('?')[1])!
    expect(s.drill).toBe('single')
    expect(s.post).toMatchObject({ spots: ['srp-co-bb', '3bp-bb-btn'], seats: ['ip'], streets: ['turn'] })
    expect(applyPreset(defaultSetup(), '')).toBeNull()
  })
})
