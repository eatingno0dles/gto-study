import type { ReactNode } from 'react'
import { shuffle, type Rng } from '../poker/cards'

export type Answer =
  | {
      kind: 'number'
      value: number
      /** Absolute tolerance in the same unit as `value`. */
      tolerance: number
      /** Shown after the input, e.g. "%" or "bb". */
      unit?: string
    }
  | { kind: 'choice'; options: ReactNode[]; correct: number }
  | { kind: 'boolean'; correct: boolean }

export interface Question {
  /** Identifies the generator, so results can be grouped by skill. */
  id: string
  prompt: ReactNode
  answer: Answer
  /** Shown after answering: the working, not just the result. */
  explain: ReactNode
}

export type QuestionGenerator = (rng: Rng) => Question

/**
 * Builds a quiz of `n` fresh questions, cycling through the generators in random order
 * so every skill is covered before any repeats.
 */
export function buildQuiz(generators: readonly QuestionGenerator[], n: number, rng: Rng = Math.random): Question[] {
  const out: Question[] = []
  let bag: QuestionGenerator[] = []
  while (out.length < n) {
    if (!bag.length) bag = shuffle(generators, rng)
    out.push(bag.pop()!(rng))
  }
  return out
}

export function isCorrect(answer: Answer, given: number | boolean): boolean {
  switch (answer.kind) {
    case 'number':
      return typeof given === 'number' && Math.abs(given - answer.value) <= answer.tolerance + 1e-9
    case 'choice':
      return given === answer.correct
    case 'boolean':
      return given === answer.correct
  }
}

/** Shuffles choice options while tracking where the correct one lands. */
export function choice(
  rng: Rng,
  correct: ReactNode,
  wrong: ReactNode[],
): { kind: 'choice'; options: ReactNode[]; correct: number } {
  const tagged = shuffle(
    [{ node: correct, ok: true }, ...wrong.map((node) => ({ node, ok: false }))],
    rng,
  )
  return { kind: 'choice', options: tagged.map((t) => t.node), correct: tagged.findIndex((t) => t.ok) }
}
