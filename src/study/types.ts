import type { ComponentType } from 'react'
import type { QuestionGenerator } from '../quiz/types'

export type Track = 'A' | 'B' | 'C'

export interface StudyModule {
  id: string
  number: number
  track: Track
  title: string
  summary: string
  /** Rough reading-and-practice time. */
  minutes: number
  /** Present once the lesson is written; planned modules have neither field. */
  Lesson?: ComponentType
  gate?: QuestionGenerator[]
}

export const TRACKS: Record<Track, { name: string; blurb: string }> = {
  A: { name: 'Foundations', blurb: 'The math and game theory everything else rests on.' },
  B: { name: 'Applied cash game', blurb: 'Preflop, then flop, turn and river, using solved spots.' },
  C: { name: 'Beyond equilibrium', blurb: 'Exploiting real opponents, and tournament play.' },
}
