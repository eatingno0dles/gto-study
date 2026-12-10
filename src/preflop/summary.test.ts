/// <reference types="node" />
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { PreflopSolution } from './data'
import { buildSummary } from './summary'

// The study course bundles a small extract of the solved ranges (src/study/data/preflop-summary.json).
// This test rebuilds it from public/data/preflop and fails if the bundled copy is stale.
// To regenerate: npm run preflop:summary

const root = process.cwd()
const load = (id: string) =>
  JSON.parse(readFileSync(resolve(root, `public/data/preflop/${id}.json`), 'utf8')) as PreflopSolution
const OUT = resolve(root, 'src/study/data/preflop-summary.json')

describe('bundled preflop summary', () => {
  it('matches the solution files', () => {
    const fresh = buildSummary(load('6max-100bb-nl'), load('6max-100bb-rake'))
    if (process.env.UPDATE_SUMMARY) {
      mkdirSync(dirname(OUT), { recursive: true })
      writeFileSync(OUT, JSON.stringify(fresh) + '\n')
    }
    const bundled = JSON.parse(readFileSync(OUT, 'utf8'))
    expect(bundled).toEqual(JSON.parse(JSON.stringify(fresh)))
  })
})
