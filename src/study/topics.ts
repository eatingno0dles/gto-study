import { mulberry32 } from '../poker/cards'
import type { QuestionGenerator } from '../quiz/types'
import { MODULES } from './curriculum'
import type { StudyModule } from './types'

// The reviewable skills: one per distinct question generator of each module's gate quiz. Every
// generator tags its questions with a fixed id, which is the key used by the review schedule.

/** Short names for the skills, shown in the review summary. */
const LABELS: Record<string, string> = {
  'm0-which-wins': 'Which hand wins',
  'm0-name-hand': 'Naming a hand',
  'm0-position': 'Who has position',
  'm0-flop-pot': 'The pot on the flop',
  'm0-effective-stack': 'Effective stacks',
  'm0-bb': 'Chips to big blinds',
  'm0-vocab': 'Poker vocabulary',
  'm1-required-equity': 'Equity needed to call',
  'm1-ev-call': 'EV of a call',
  'm1-call-or-fold': 'Call or fold on price',
  'm1-bluff-breakeven': 'How often a bluff must work',
  'm1-bluff-ev': 'EV of a bluff',
  'm1-named-outs': 'Counting outs',
  'm1-outs-percent': 'Outs to percent',
  'm1-implied-odds': 'Implied odds',
  'm2-class-count': 'Combos in a hand class',
  'm2-blocked-count': 'Combos after card removal',
  'm2-range-total': 'Combos in a range',
  'm2-range-percent': 'Range as a share of hands',
  'm2-more-likely': 'Which holding is more likely',
  'm2-shape': 'Range shapes',
  'm2-notation': 'Range notation',
  'm3-rps-ev': 'EV in rock-paper-scissors',
  'm3-rps-best': 'Best reply to a leak',
  'm3-concept': 'GTO ideas',
  'm3-claim': 'Claims about solvers',
  'm4-bluff-combos': 'Bluff combos in a toy game',
  'm4-call-frequency': 'Calling frequency',
  'm4-bluff-share': 'Bluff share of bets',
  'm4-polar-ev': 'EV of a polar range',
  'm4-caller-response': 'Exploiting a caller',
  'm4-bettor-response': 'Exploiting a bettor',
  'm4-akq': 'The AKQ game',
  'm4-claim': 'Indifference ideas',
  'm5-alpha': 'Alpha (bluff break-even)',
  'm5-mdf': 'Minimum defence frequency',
  'm5-bluff-share': 'River bluff share',
  'm5-bluff-combos': 'Bluff combos for a bet size',
  'm5-best-response': 'Best response to a leak',
  'm5-raise': 'Facing a raise',
  'm5-value-share-streets': 'Value share by street',
  'm5-showdown-share': 'Hands that reach showdown',
  'm5-mdf-limits': 'When MDF does not apply',
  'm5-mdf-meaning': 'What MDF means',
  'm6-realized-value': 'Realized value',
  'm6-equity-needed': 'Equity needed after realization',
  'm6-bb-price': 'The big blind’s price',
  'm6-call-or-fold': 'Call or fold with realization',
  'm6-realizes-more': 'Which hand realizes more',
  'm6-factor-direction': 'What raises or lowers realization',
  'm6-eqr-from-value': 'Realization from value',
  'm7-open-or-fold': 'Open or fold',
  'm7-rfi-share': 'How wide each seat opens',
  'm7-steal-break-even': 'Steal break-even',
  'm7-bb-defend': 'Big blind defence',
  'm7-facing-open': 'Facing an open',
  'm7-vs-3bet': 'Facing a 3-bet',
  'm7-pot-size': 'Preflop pot sizes',
  'm7-spr': 'Stack-to-pot ratio',
  'm7-concept': 'Preflop ideas',
  'm8-cbet-band': 'How often the raiser c-bets',
  'm8-nut-advantage': 'Nut advantage',
  'm8-size': 'C-bet size',
  'm8-hand-type': 'Which hands c-bet',
  'm8-mdf': 'Defending against a c-bet',
  'm8-donk': 'Leading into the raiser',
  'm8-concept': 'Flop ideas',
  'm9-required-equity': 'Equity needed against a size',
  'm9-bluff-share': 'Bluff share for a size',
  'm9-geometric': 'Geometric sizing',
  'm9-polar-ev': 'Polar bets',
  'm9-river-size': 'River size menus',
  'm9-concept': 'Sizing ideas',
  'm10-barrel-class': 'Barrels by turn card',
  'm10-turn-class': 'Turn card classes',
  'm10-probe': 'Probe bets',
  'm10-barrel-type': 'Which hands barrel',
  'm10-turn-pot': 'Turn pot sizes',
  'm10-concept': 'Turn ideas',
  'm11-value-bet': 'Thin value bets',
  'm11-catch': 'Bluff-catching',
  'm11-blockers': 'Blockers',
  'm11-polar': 'Polar river ranges',
  'm11-max-fold': 'How much the caller can fold',
  'm11-concept': 'River ideas',
  'm12-ev': 'EV from realization',
  'm12-call': 'Calls with realization',
  'm12-spot': 'Realization by spot',
  'm12-type': 'Realization by hand type',
  'm12-concept': 'Planning across streets',
  'm13-direction': 'Direction of an exploit',
  'm13-catch': 'Bluff-catching an over-bluffer',
  'm13-bluff': 'Bluffing an over-folder',
  'm13-data': 'Reading a leak from data',
  'm13-sample': 'Sample size',
  'm14-icm': 'ICM equity',
  'm14-risk': 'Risk premium',
  'm14-push': 'Push/fold: shoving',
  'm14-call': 'Push/fold: calling',
  'm14-concept': 'Tournament ideas',
}

export interface TopicInfo {
  id: string
  label: string
  module: StudyModule
  generator: QuestionGenerator
}

let catalogue: TopicInfo[] | null = null

/** Every reviewable skill of every module, in course order. Built once, on first use. */
export function allTopics(): TopicInfo[] {
  if (catalogue) return catalogue
  const out: TopicInfo[] = []
  const seen = new Set<string>()
  for (const m of MODULES) {
    for (const generator of new Set(m.gate ?? [])) {
      const id = generator(mulberry32(1)).id
      if (seen.has(id)) continue
      seen.add(id)
      out.push({ id, label: LABELS[id] ?? labelFromId(id), module: m, generator })
    }
  }
  catalogue = out
  return out
}

/** "m6-bb-price" → "Bb price": a fallback for a skill missing from the list above. */
function labelFromId(id: string): string {
  const words = id.replace(/^m\d+-/, '').replace(/-/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export const topicById = (id: string) => allTopics().find((t) => t.id === id)
