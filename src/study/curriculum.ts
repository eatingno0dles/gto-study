import * as m0 from './modules/m0'
import * as m1 from './modules/m1'
import * as m2 from './modules/m2'
import * as m3 from './modules/m3'
import * as m4 from './modules/m4'
import * as m5 from './modules/m5'
import * as m6 from './modules/m6'
import * as m7 from './modules/m7'
import * as m8 from './modules/m8'
import * as m9 from './modules/m9'
import * as m10 from './modules/m10'
import * as m11 from './modules/m11'
import * as m12 from './modules/m12'
import * as m13 from './modules/m13'
import * as m14 from './modules/m14'
import type { StudyModule } from './types'

export const MODULES: StudyModule[] = [
  {
    id: 'm0',
    number: 0,
    track: 'A',
    title: 'Rules, hands and positions',
    summary: 'How a hand plays, which hands win, the six seats, and the vocabulary used everywhere else.',
    minutes: 15,
    Lesson: m0.Lesson,
    gate: m0.gate,
  },
  {
    id: 'm1',
    number: 1,
    track: 'A',
    title: 'Pot odds, equity and EV',
    summary: 'The price of a call, counting outs, when a bluff pays, and implied odds.',
    minutes: 25,
    Lesson: m1.Lesson,
    gate: m1.gate,
  },
  {
    id: 'm2',
    number: 2,
    track: 'A',
    title: 'Combinations and ranges',
    summary: 'Counting combos, the 13×13 grid, card removal, and the four range shapes.',
    minutes: 25,
    Lesson: m2.Lesson,
    gate: m2.gate,
  },
  {
    id: 'm3',
    number: 3,
    track: 'A',
    title: 'What GTO is',
    summary: 'Strategies, exploitability, Nash equilibrium, mixed strategies, and what solvers really compute.',
    minutes: 20,
    Lesson: m3.Lesson,
    gate: m3.gate,
  },
  {
    id: 'm4',
    number: 4,
    track: 'A',
    title: 'Toy games and indifference',
    summary: 'Solve the clairvoyance and AKQ games by hand, then play them against a bot.',
    minutes: 30,
    Lesson: m4.Lesson,
    gate: m4.gate,
  },
  {
    id: 'm5',
    number: 5,
    track: 'A',
    title: 'MDF, alpha and bluff ratios',
    summary: 'How often to defend and how often to bluff at every bet size, and when those numbers do not apply.',
    minutes: 25,
    Lesson: m5.Lesson,
    gate: m5.gate,
  },
  {
    id: 'm6',
    number: 6,
    track: 'A',
    title: 'Equity realization',
    summary: 'Why pot odds alone mislead, and what makes a hand win more or less than its equity.',
    minutes: 20,
    Lesson: m6.Lesson,
    gate: m6.gate,
  },
  {
    id: 'm7',
    number: 7,
    track: 'B',
    title: 'Preflop strategy',
    summary: 'Opening ranges by position, blind defence, 3-bets and 4-bets, and stack-to-pot ratio.',
    minutes: 40,
    Lesson: m7.Lesson,
    gate: m7.gate,
  },
  {
    id: 'm8',
    number: 8,
    track: 'B',
    title: 'The flop: range advantage and c-betting',
    summary: 'Who should bet, how often, and with which hands, across board textures.',
    minutes: 40,
    Lesson: m8.Lesson,
    gate: m8.gate,
  },
  {
    id: 'm9',
    number: 9,
    track: 'B',
    title: 'Bet sizing',
    summary: 'Polar and merged bets, geometric sizing, overbets, and starting with one good size.',
    minutes: 30,
    Lesson: m9.Lesson,
    gate: m9.gate,
  },
  {
    id: 'm10',
    number: 10,
    track: 'B',
    title: 'The turn',
    summary: 'Barrels, probes, delayed c-bets, and how each turn card shifts the ranges.',
    minutes: 30,
    Lesson: m10.Lesson,
    gate: m10.gate,
  },
  {
    id: 'm11',
    number: 11,
    track: 'B',
    title: 'The river and blockers',
    summary: 'Value thresholds, choosing bluffs and bluff-catchers, and when blockers matter.',
    minutes: 30,
    Lesson: m11.Lesson,
    gate: m11.gate,
  },
  {
    id: 'm12',
    number: 12,
    track: 'B',
    title: 'Equity realization in depth',
    summary: 'Realization measured from solved spots, and planning a hand across streets.',
    minutes: 25,
    Lesson: m12.Lesson,
    gate: m12.gate,
  },
  {
    id: 'm13',
    number: 13,
    track: 'C',
    title: 'Exploiting real opponents',
    summary: 'Diagnose a leak, pick the direction of the adjustment, and decide how far to go.',
    minutes: 30,
    Lesson: m13.Lesson,
    gate: m13.gate,
  },
  {
    id: 'm14',
    number: 14,
    track: 'C',
    title: 'Tournaments and ICM',
    summary: 'Stack depth, push/fold, and why chips are not worth their face value near the money.',
    minutes: 30,
    Lesson: m14.Lesson,
    gate: m14.gate,
  },
]

export const READY_IDS = MODULES.filter((m) => m.Lesson).map((m) => m.id)

export const moduleById = (id: string) => MODULES.find((m) => m.id === id)
