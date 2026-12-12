import { useState, type ReactNode } from 'react'
import { pick } from '../../poker/cards'
import { requiredEquity } from '../../poker/math'
import type { HandRealization, RealizationSpot, RealizationSummary, TurnRealizationCase } from '../../postflop/realization'
import { HAND_TYPES, HAND_TYPE_LABEL, type HandType } from '../../postflop/summary'
import { GateQuiz, Misconceptions, TryIt } from '../../quiz/Quizzes'
import { choice, type QuestionGenerator } from '../../quiz/types'
import { Segmented } from '../../ui/controls'
import { Callout, Formula, Panel, Section, Worked } from '../../ui/lesson'
import realJson from '../data/realization-summary.json'
import { textureOf, type Texture } from './m8'

// Numbers come from the solved flop library (range equity and EV on every flop) and from turn solves
// run with the site's WebAssembly solver (src/study/data/realization-summary.json, built by
// src/postflop/realization.test.ts).

const Q = realJson as unknown as RealizationSummary
const p0 = (x: number) => `${Math.round(x * 100)}%`

// ---------- Data helpers ----------

function spotEqr(sp: RealizationSpot, flops = sp.flops): { eq: [number, number]; r: [number, number] } {
  const w = flops.reduce((s, f) => s + f.share, 0)
  const eq = [0, 1].map((p) => flops.reduce((s, f) => s + f.share * f.eq[p], 0) / w) as [number, number]
  const ev = [0, 1].map((p) => flops.reduce((s, f) => s + f.share * f.ev[p], 0) / w) as [number, number]
  return { eq, r: [ev[0] / eq[0], ev[1] / eq[1]] }
}
const spotOf = (id: string) => Q.spots.find((s) => s.id === id)!
const turnsOf = (line: TurnRealizationCase['line']) => Q.turns.filter((t) => t.line === line)
function pooledType(line: TurnRealizationCase['line'], p: 0 | 1, t: HandType): HandRealization & { r: number } {
  const cs = turnsOf(line)
  const w = cs.reduce((s, c) => s + c.byType[p][t].share, 0)
  const eq = cs.reduce((s, c) => s + c.byType[p][t].share * c.byType[p][t].eq, 0) / w
  const ev = cs.reduce((s, c) => s + c.byType[p][t].share * c.byType[p][t].ev, 0) / w
  return { share: w / cs.length, eq, ev, r: ev / eq }
}
function pooledBucket(line: TurnRealizationCase['line'], p: 0 | 1, i: number): { share: number; r: number | null } {
  const cs = turnsOf(line)
  const w = cs.reduce((s, c) => s + c.byBucket[p][i].share, 0)
  if (w < 1e-4) return { share: 0, r: null }
  const eq = cs.reduce((s, c) => s + c.byBucket[p][i].share * c.byBucket[p][i].eq, 0) / w
  const ev = cs.reduce((s, c) => s + c.byBucket[p][i].share * c.byBucket[p][i].ev, 0) / w
  return { share: w / cs.length, r: eq > 0.02 ? ev / eq : null }
}

const TEXTURE_LABEL: Record<Texture, string> = {
  ace: 'Ace-high',
  broadway: 'King- or queen-high',
  middle: 'Jack- to nine-high',
  low: 'Eight-high or lower',
  paired: 'Paired',
  monotone: 'Monotone',
}

// ---------- Widget ----------

function HandRealizationTable() {
  const [line, setLine] = useState<TurnRealizationCase['line']>('barrel')
  const [view, setView] = useState<'type' | 'bucket'>('type')
  return (
    <Panel title="Realization by hand on the turn" tag={<span className="tag">{turnsOf(line).length} turns solved for this module</span>}>
      <div className="stack">
        <Segmented
          value={line}
          onChange={setLine}
          options={[
            { value: 'barrel', label: 'BTN c-bet, BB called' },
            { value: 'checked', label: 'Flop checked through' },
          ]}
        />
        <Segmented
          value={view}
          onChange={setView}
          options={[
            { value: 'type', label: 'By hand type' },
            { value: 'bucket', label: 'By equity' },
          ]}
        />
        <div className="table-scroll">
          <table className="data">
            <thead>
              <tr>
                <th>{view === 'type' ? 'Hand' : 'Equity'}</th>
                <th>BB share</th>
                <th>BB realizes</th>
                <th>BTN share</th>
                <th>BTN realizes</th>
              </tr>
            </thead>
            <tbody>
              {view === 'type'
                ? HAND_TYPES.map((t) => {
                    const b = pooledType(line, 0, t)
                    const n = pooledType(line, 1, t)
                    return (
                      <tr key={t}>
                        <td>{HAND_TYPE_LABEL[t]}</td>
                        <td>{p0(b.share)}</td>
                        <td>{p0(b.r)}</td>
                        <td>{p0(n.share)}</td>
                        <td>{p0(n.r)}</td>
                      </tr>
                    )
                  })
                : Array.from({ length: 10 }, (_, i) => {
                    const b = pooledBucket(line, 0, i)
                    const n = pooledBucket(line, 1, i)
                    return (
                      <tr key={i}>
                        <td>
                          {i * 10}–{i * 10 + 10}%
                        </td>
                        <td>{p0(b.share)}</td>
                        <td>{b.r === null ? '–' : p0(b.r)}</td>
                        <td>{p0(n.share)}</td>
                        <td>{n.r === null ? '–' : p0(n.r)}</td>
                      </tr>
                    )
                  })}
            </tbody>
          </table>
        </div>
        <p className="muted small" style={{ margin: 0 }}>
          Realization = EV ÷ (equity × pot) at the start of the turn. The button’s numbers are measured after the big blind checks.
        </p>
      </div>
    </Panel>
  )
}

// ---------- Question generators ----------

const evQ: QuestionGenerator = (rng) => {
  const pot = pick([6, 9, 12, 20, 21], rng)
  const eq = pick([0.3, 0.4, 0.5, 0.6], rng)
  const r = pick([0.7, 0.85, 1.1, 1.2], rng)
  const ev = Math.round(pot * eq * r * 100) / 100
  return {
    id: 'm12-ev',
    prompt: (
      <>
        The pot is {pot}bb. Your hand has {p0(eq)} equity and, from this position, realizes {p0(r)} of it. What is its EV in big blinds
        (the share of the pot it wins on average), to two decimals?
      </>
    ),
    answer: { kind: 'number', value: ev, tolerance: 0.02, unit: 'bb' },
    explain: (
      <>
        EV = equity × pot × realization = {eq} × {pot} × {r} = <strong>{ev}bb</strong>.{' '}
        {r < 1 ? 'Less than its raw equity share: it will often fold or be pushed out before showdown.' : 'More than its raw equity share: it wins bigger pots, or wins pots by betting.'}
      </>
    ),
  }
}

const callQ: QuestionGenerator = (rng) => {
  const pot = pick([6, 10, 12], rng)
  const bet = pick([2, 3, 4, 6], rng)
  const eq = pick([0.25, 0.3, 0.35, 0.4], rng)
  const r = pick([0.6, 0.75, 0.9, 1.1], rng)
  const need = requiredEquity(pot, bet)
  const yes = eq * r >= need
  return {
    id: 'm12-call',
    prompt: (
      <>
        Facing a {bet}bb bet into {pot}bb on the flop, your hand has {p0(eq)} raw equity. Out of position you expect to realize about{' '}
        {p0(r)} of it. Is calling profitable on that estimate?
      </>
    ),
    answer: { kind: 'boolean', correct: yes },
    explain: (
      <>
        The price needs {bet} ÷ ({pot} + {2 * bet}) = {p0(need)}. Realized equity is {eq} × {r} = <strong>{p0(eq * r)}</strong>, which is{' '}
        {yes ? 'enough' : 'not enough'}. Raw equity alone {eq >= need ? 'would have said call' : 'would also have said fold'}.
      </>
    ),
  }
}

/** Spots where one player clearly realizes more (at least 5 points apart). */
const SPOT_PAIRS = Q.spots.filter((s) => {
  const { r } = spotEqr(s)
  return Math.abs(r[0] - r[1]) >= 0.05
}).map((s) => s.id)

const spotQ: QuestionGenerator = (rng) => {
  const sp = spotOf(pick(SPOT_PAIRS, rng))
  const { eq, r } = spotEqr(sp)
  const better = r[0] > r[1] ? 0 : 1
  const names = [sp.oop, sp.ip]
  return {
    id: 'm12-spot',
    prompt: <>{sp.label}. Averaged over the flops, which player realizes a larger share of its equity?</>,
    answer: choice(rng, `${names[better]} (${better === 0 ? 'out of position' : 'in position'})`, [`${names[1 - better]} (${better === 0 ? 'in position' : 'out of position'})`]),
    explain: (
      <>
        {sp.oop}: {p0(eq[0])} equity, realizes {p0(r[0])}. {sp.ip}: {p0(eq[1])} equity, realizes {p0(r[1])}.{' '}
        {better === 0
          ? 'The out-of-position player has the stronger, narrower range and the initiative, which outweighs position here.'
          : 'Position and, usually, the stronger range both help the in-position player.'}
      </>
    ),
  }
}

const TYPE_PAIRS: [HandType, HandType][] = [
  ['strong', 'pair'],
  ['top', 'air'],
  ['draw', 'air'],
  ['top', 'pair'],
]
const typeQ: QuestionGenerator = (rng) => {
  const [a, b] = pick(TYPE_PAIRS, rng)
  const p = pick([0, 1] as const, rng)
  const x = pooledType('barrel', p, a)
  const y = pooledType('barrel', p, b)
  const more = x.r >= y.r ? a : b
  const who = p === 0 ? 'BB' : 'BTN'
  return {
    id: 'm12-type',
    prompt: <>BTN c-bet the flop and BB called. On the turn, which of {who}’s hands realize a larger share of their equity?</>,
    answer: choice(rng, HAND_TYPE_LABEL[more], [HAND_TYPE_LABEL[more === a ? b : a]]),
    explain: (
      <>
        {HAND_TYPE_LABEL[a]}: {p0(x.r)}. {HAND_TYPE_LABEL[b]}: {p0(y.r)}. Strong hands win bigger pots than their equity suggests; weak
        made hands and air are often bet off the hand before showdown.
      </>
    ),
  }
}

interface Concept {
  q: string
  right: string
  wrong: string[]
  why: string
}
const CONCEPTS: Concept[] = [
  {
    q: 'Why can a hand realize more than 100% of its equity?',
    right: 'It wins bigger pots when ahead, or wins pots by making better hands fold',
    wrong: ['Equity is calculated wrongly for strong hands', 'Realization above 100% is impossible'],
    why: 'Equity assumes the hand is checked down. Strong hands get paid on later streets and bluffs sometimes win pots they would lose at showdown.',
  },
  {
    q: 'Why do weak pairs realize less than their equity?',
    right: 'They often fold to later bets, or call and lose a bigger pot',
    wrong: ['They never win at showdown', 'Their equity is overstated by the solver'],
    why: 'A weak pair is ahead of bluffs but behind most bets. Facing pressure it either gives up its equity or pays off.',
  },
  {
    q: 'What does the 3-bet pot data show about position?',
    right: 'A stronger range with the initiative can realize more than its equity even out of position',
    wrong: ['Position never matters in 3-bet pots', 'The in-position player always realizes more'],
    why: 'Position is one input. Range strength and who has the betting lead matter as much, and in 3-bet pots they favour the 3-bettor.',
  },
  {
    q: 'What is the point of planning a hand across streets?',
    right: 'Choosing each bet with the river in mind, so the pot is the size your hand wants when you get there',
    wrong: ['Deciding the whole hand before seeing the flop', 'Always betting the same size on every street'],
    why: 'Strong hands want big pots by the river (geometric sizing), medium hands want small ones, and draws want cheap or fold-inducing lines.',
  },
]
const conceptQ: QuestionGenerator = (rng) => {
  const c = pick(CONCEPTS, rng)
  return {
    id: 'm12-concept',
    prompt: <>{c.q}</>,
    answer: choice(rng, c.right, c.wrong),
    explain: (
      <>
        <strong>{c.right}.</strong> {c.why}
      </>
    ),
  }
}

export const gate: QuestionGenerator[] = [evQ, callQ, spotQ, typeQ, conceptQ, spotQ, typeQ, callQ, conceptQ, evQ]
export const generators = { evQ, callQ, spotQ, typeQ, conceptQ }

// ---------- Lesson ----------

function Num({ children }: { children: ReactNode }) {
  return <strong className="num">{children}</strong>
}

export function Lesson() {
  const rows = Q.spots.map((s) => ({ s, ...spotEqr(s) }))
  const btn = spotEqr(spotOf('srp-btn-bb'))
  const sb = spotEqr(spotOf('srp-sb-bb'))
  const tb = spotEqr(spotOf('3bp-bb-btn'))
  const tbIp = spotEqr(spotOf('3bp-btn-co'))
  const srpRaiserR = rows.filter((x) => x.s.id.startsWith('srp-') && x.s.id !== 'srp-sb-bb').map((x) => x.r[1])
  const textures: Texture[] = ['ace', 'broadway', 'middle', 'low', 'paired', 'monotone']
  const btnSpot = spotOf('srp-btn-bb')
  const byTex = textures.map((t) => ({ t, ...spotEqr(btnSpot, btnSpot.flops.filter((f) => textureOf(f.flop) === t)) }))
  const bestTex = [...byTex].sort((a, b) => b.r[1] - a.r[1])[0]
  const worstTex = [...byTex].sort((a, b) => a.r[1] - b.r[1])[0]
  const T = (p: 0 | 1, t: HandType) => pooledType('barrel', p, t)

  return (
    <div className="lesson">
      <Section title="Realization, measured">
        <p>
          Module 6 introduced <strong>equity realization</strong>: the share of its equity a hand actually turns into winnings. Raw
          equity assumes the hand is checked down; real hands fold, get bluffed, get paid, and bluff.
        </p>
        <Formula>EV = equity × pot × realization</Formula>
        <p>
          Here realization is measured from solved spots: the range EV and equity of both players on every flop in the library, and
          per-hand EVs from turns solved for this module.
        </p>
      </Section>

      <Section title="Position, range and initiative">
        <Panel>
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>Pot</th>
                  <th>Out of position: equity → realizes</th>
                  <th>In position: equity → realizes</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((x) => (
                  <tr key={x.s.id}>
                    <td>{x.s.label}</td>
                    <td>
                      {x.s.oop} {p0(x.eq[0])} → <strong>{p0(x.r[0])}</strong>
                    </td>
                    <td>
                      {x.s.ip} {p0(x.eq[1])} → <strong>{p0(x.r[1])}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        <ul>
          <li>
            <strong>Single-raised pots against the big blind:</strong> the raiser is in position and has the stronger range, and realizes{' '}
            <Num>
              {p0(Math.min(...srpRaiserR))}–{p0(Math.max(...srpRaiserR))}
            </Num>{' '}
            of its equity; the big blind realizes about {p0(btn.r[0])}.
          </li>
          <li>
            <strong>Small blind against big blind:</strong> the raiser is out of position. Position and range strength pull in opposite
            directions, and both players realize close to their equity ({p0(sb.r[0])} and {p0(sb.r[1])}).
          </li>
          <li>
            <strong>3-bet pots:</strong> the 3-bettor has a narrow, strong range and the betting lead. Even out of position it realizes{' '}
            <Num>{p0(tb.r[0])}</Num> against the button’s {p0(tb.r[1])}; in position (button against cutoff) it realizes{' '}
            <Num>{p0(tbIp.r[1])}</Num>.
          </li>
        </ul>
        <Callout kind="key" title="What drives realization">
          <p>
            Position helps, but it is one of three inputs. The player with the stronger range and the initiative realizes more, and
            when all three favour the same player the gap is about 115% against 82%.
          </p>
        </Callout>
        <p>
          The board matters too. The button realizes the most on {TEXTURE_LABEL[bestTex.t].toLowerCase()} flops (
          {p0(bestTex.r[1])}) and the least on {TEXTURE_LABEL[worstTex.t].toLowerCase()} flops ({p0(worstTex.r[1])}), where the big
          blind’s range connects better.
        </p>
        <TryIt generators={[spotQ, evQ]} />
      </Section>

      <Section title="Which hands realize">
        <p>
          Inside a range, realization depends on the hand. After the button c-bets and the big blind calls, on the turn:
        </p>
        <HandRealizationTable />
        <ul>
          <li>
            <strong>Strong hands</strong> realize far more than their equity ({p0(T(0, 'strong').r)} for the big blind,{' '}
            {p0(T(1, 'strong').r)} for the button): they win bigger pots, because the opponent pays them on later streets.
          </li>
          <li>
            <strong>Top pairs</strong> realize {p0(T(0, 'top').r)} out of position and {p0(T(1, 'top').r)} in position: position lets
            them choose when to bet and when to check.
          </li>
          <li>
            <strong>Weaker pairs</strong> realize least among made hands ({p0(T(0, 'pair').r)} for the big blind): they face bets they
            cannot call profitably, and pay off when they do call.
          </li>
          <li>
            <strong>Draws</strong> realize {p0(T(0, 'draw').r)} and {p0(T(1, 'draw').r)}: when they hit they get paid, and they can win by
            betting. <strong>Air</strong> realizes {p0(T(0, 'air').r)} and {p0(T(1, 'air').r)}, mostly through bluffs.
          </li>
        </ul>
        <TryIt generators={[typeQ, callQ]} />
      </Section>

      <Section title="Planning a hand across streets">
        <p>
          Realization ties the course together. Each street’s decision changes how much of your equity you will keep, so plan with the
          river in mind:
        </p>
        <ul>
          <li>
            <strong>Hands that realize well</strong> (strong hands, good top pairs in position) want the pot to grow. Use the geometric
            size from Module 9 so the stacks can go in by the river.
          </li>
          <li>
            <strong>Hands that realize poorly</strong> (weak pairs, especially out of position) want a small pot: check, call small bets,
            and avoid building a pot they will have to give up.
          </li>
          <li>
            <strong>Draws and bluffs</strong> want either a cheap card or fold equity: semi-bluff when a bet can win the pot now, call
            when the price is right and the implied odds are there.
          </li>
        </ul>
        <Worked
          title="Calling with realization in mind"
          steps={[
            <>The big blind faces a 33% c-bet: 1.8bb into 5.5bb. The price needs {p0(requiredEquity(5.5, 1.8))} equity.</>,
            <>A weak pair has 35% equity against the button’s betting range. On raw equity it is an easy call.</>,
            <>
              Out of position a weak pair realizes roughly {p0(T(0, 'pair').r)} of its equity, so it keeps about{' '}
              <strong>{p0(0.35 * T(0, 'pair').r)}</strong>: still a call here, but a larger bet or a worse hand would make it a fold.
            </>,
          ]}
        />
        <TryIt generators={[conceptQ, callQ]} />
      </Section>

      <Section title="Before the quiz">
        <Misconceptions
          items={[
            {
              claim: 'The player in position always realizes more of their equity.',
              truth: false,
              why: `In the big blind’s 3-bet pots against the button, the big blind realizes ${p0(tb.r[0])} out of position against the button’s ${p0(tb.r[1])}.`,
            },
            {
              claim: 'Strong hands can realize more than 100% of their equity.',
              truth: true,
              why: `On the turn the big blind’s two pair or better realize ${p0(T(0, 'strong').r)}: they win bigger pots than a checked-down hand would.`,
            },
            {
              claim: 'If my raw equity beats the price, calling is always right.',
              truth: false,
              why: 'Out of position weak hands keep only part of their equity. Multiply by a realization estimate before comparing with the price.',
            },
            {
              claim: 'Air has no value at all.',
              truth: false,
              why: `It still realizes ${p0(T(1, 'air').r)} of its small equity for the button, mostly by bluffing.`,
            },
          ]}
        />
        <div style={{ marginTop: 14 }}>
          <GateQuiz moduleId="m12" generators={gate} />
        </div>
      </Section>
    </div>
  )
}
