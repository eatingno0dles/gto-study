import type { ReactNode } from 'react'
import { RANKS, SUIT_SYMBOLS, rankOf, suitOf } from '../poker/cards'
import { loadSolution, type PreflopSolution } from '../preflop/data'
import { handCards, type PfFile } from './format'
import type { PfState } from './game'
import type { PfIndex } from './load'

// Pieces shared by the postflop trainer's modes.

const PREFLOP = '6max-100bb-nl'

export const cardText = (c: number) => RANKS[rankOf(c)] + SUIT_SYMBOLS[suitOf(c)]
/** Hole cards, higher card first. */
export const holeOf = (f: PfFile, p: 0 | 1, h: number) => [...handCards(f, p, h)].sort((a, b) => b - a)
/** "Bet 1.8bb (33%)" → "bets 1.8bb (33%)", "All-in 97bb" → "goes all-in for 97bb". */
export const thirdPerson = (label: string) =>
  label.startsWith('All-in') ? `goes all-in for ${label.slice(7)}` : label.replace(/^(\w+)/, (w) => `${w.toLowerCase()}s`)
export const pct = (x: number) => `${Math.round(x * 100)}%`

export async function rangesFor(index: PfIndex): Promise<[number[], number[]]> {
  const sol = await loadSolution(index.spot.preflop || PREFLOP)
  const entry = sol.flops?.find((x) => x.line === index.spot.line)
  if (!entry) throw new Error('The preflop ranges for this spot are missing.')
  return [entry.ranges[index.spot.oop], entry.ranges[index.spot.ip]]
}

/** The preflop solution a spot was taken from (already loaded once its ranges are). */
export const preflopFor = (index: PfIndex): Promise<PreflopSolution> => loadSolution(index.spot.preflop || PREFLOP)

/** The hand so far, street by street: "Flop K♠ 4♥ 2♦: BB checks, you bet 1.8bb (33%)." */
export function Story({
  st,
  players,
  hero,
  heroCards,
  pre,
  children,
}: {
  st: PfState
  players: [string, string]
  hero: 0 | 1
  heroCards: number[]
  /** The preflop action in short words (preflopLineActs), told before the flop. */
  pre?: string[]
  children?: ReactNode
}) {
  const story: { street: string; cards: number[]; acts: string[] }[] = [{ street: 'Flop', cards: st.board.slice(0, 3), acts: [] }]
  for (const s of st.steps) {
    if (s.kind === 'card') story.push({ street: story.length === 1 ? 'Turn' : 'River', cards: [s.card], acts: [] })
    else story[story.length - 1].acts.push(s.player === hero ? `you ${s.label.toLowerCase()}` : `${players[s.player]} ${thirdPerson(s.label)}`)
  }
  return (
    <p className="trainer-story">
      You hold <strong>{heroCards.map(cardText).join(' ')}</strong> in the {players[hero]}. {pre?.length ? `Preflop: ${pre.join(', ')}. ` : ''}
      {story.map((s, i) => (
        <span key={i}>
          {s.street} {s.cards.map(cardText).join(' ')}
          {s.acts.length ? `: ${s.acts.join(', ')}` : ''}.{' '}
        </span>
      ))}
      {children}
    </p>
  )
}

