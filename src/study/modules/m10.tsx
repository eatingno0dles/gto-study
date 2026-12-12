import { useState, type ReactNode } from 'react'
import { RANKS, SUITS, pick } from '../../poker/cards'
import {
  HAND_TYPES,
  HAND_TYPE_LABEL,
  TURN_CLASSES,
  TURN_CLASS_LABEL,
  turnClass,
  type HandType,
  type TurnClass,
  type TurnFlopSummary,
  type TurnLineSummary,
  type TurnSummary,
} from '../../postflop/summary'
import { GateQuiz, Misconceptions, TryIt } from '../../quiz/Quizzes'
import { choice, type QuestionGenerator } from '../../quiz/types'
import { Cards } from '../../ui/cards'
import { Segmented } from '../../ui/controls'
import { Callout, Panel, Section, Worked } from '../../ui/lesson'
import turnJson from '../data/turn-summary.json'

// Every number in this module comes from the turn strategies stored in the solved BTN vs BB flop
// library, summarised in src/study/data/turn-summary.json (built by src/postflop/summary.test.ts).

const T = turnJson as unknown as TurnSummary
const p0 = (x: number) => `${Math.round(x * 100)}%`
type Line = 'cbetCalled' | 'checked'
const LINE_LABEL: Record<Line, string> = {
  cbetCalled: 'BTN c-bet 33%, BB called',
  checked: 'Flop checked through',
}

// ---------- Data helpers ----------

/** Average over flops (weighted by how often they come up) and turn cards of one class. */
function classAvg(line: Line, cls: TurnClass, pickNum: (c: NonNullable<TurnLineSummary['byClass'][TurnClass]>) => number): number {
  let w = 0
  let s = 0
  for (const f of T.flops) {
    const c = f[line].byClass[cls]
    if (!c) continue
    w += f.share * c.n
    s += f.share * c.n * pickNum(c)
  }
  return w ? s / w : 0
}
/** Average over every turn card. */
function lineAvg(line: Line, pickNum: (c: NonNullable<TurnLineSummary['byClass'][TurnClass]>) => number): number {
  let w = 0
  let s = 0
  for (const f of T.flops)
    for (const cls of TURN_CLASSES) {
      const c = f[line].byClass[cls]
      if (!c) continue
      w += f.share * c.n
      s += f.share * c.n * pickNum(c)
    }
  return s / w
}
function typeAvg(line: Line, t: HandType): { share: number; bet: number } {
  let tw = 0
  let share = 0
  let bet = 0
  for (const f of T.flops) {
    const x = f[line].ipByType[t]
    tw += f.share
    share += f.share * x.share
    bet += f.share * x.share * x.bet
  }
  return { share: share / tw, bet: share ? bet / share : 0 }
}
const flopLead = (f: TurnFlopSummary, line: Line) => {
  let n = 0
  let s = 0
  for (const cls of TURN_CLASSES) {
    const c = f[line].byClass[cls]
    if (c) {
      n += c.n
      s += c.n * c.lead
    }
  }
  return s / n
}

const cardOf = (s: string) => RANKS.indexOf(s[0]) * 4 + SUITS.indexOf(s[1])
const flopCards = (flop: string) => [0, 2, 4].map((i) => cardOf(flop.slice(i, i + 2)))

// ---------- Widget: turn explorer ----------

function TurnExplorer() {
  const [line, setLine] = useState<Line>('cbetCalled')
  const [flop, setFlop] = useState('Ks7h4d')
  const f = T.flops.find((x) => x.flop === flop) ?? T.flops[0]
  const rows = TURN_CLASSES.filter((c) => f[line].byClass[c])
  return (
    <Panel title="Turn explorer" tag={<span className="tag">BTN vs BB · {T.flops.length} flops</span>}>
      <div className="stack">
        <Segmented value={line} onChange={setLine} options={(['cbetCalled', 'checked'] as Line[]).map((l) => ({ value: l, label: LINE_LABEL[l] }))} />
        <div className="btn-row">
          <select className="field" value={f.flop} onChange={(e) => setFlop(e.target.value)} aria-label="Flop">
            {T.flops.map((x) => (
              <option key={x.flop} value={x.flop}>
                {x.flop.match(/../g)!.join(' ')}
              </option>
            ))}
          </select>
          <button className="btn btn-sm" onClick={() => setFlop(pick(T.flops).flop)}>
            Random flop
          </button>
          <Cards cards={f.flop} />
        </div>
        <div className="table-scroll">
          <table className="data">
            <thead>
              <tr>
                <th>Turn card</th>
                <th>Cards</th>
                <th>BB bets first</th>
                <th>BTN bets when checked to</th>
                <th>Two pair or better (BB / BTN)</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => {
                const x = f[line].byClass[c]!
                return (
                  <tr key={c}>
                    <td>{TURN_CLASS_LABEL[c]}</td>
                    <td>{x.n}</td>
                    <td>{p0(x.lead)}</td>
                    <td>{p0(x.bet)}</td>
                    <td>
                      {p0(x.strong[0])} / {p0(x.strong[1])}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        <a className="btn btn-sm" style={{ alignSelf: 'flex-start' }} href={`#/solver?${new URLSearchParams({ pf: 'srp-btn-bb', f: f.flop, pl: line === 'checked' ? 'x-x' : 'x-b18-c' }).toString()}`}>
          Open this line in the solver
        </a>
      </div>
    </Panel>
  )
}

// ---------- Question generators ----------

const CLASS_PAIRS: [TurnClass, TurnClass][] = [
  ['over', 'pair'],
  ['over', 'flush'],
  ['over', 'straight'],
  ['blank', 'pair'],
  ['blank', 'flush'],
  ['blank', 'straight'],
]

const barrelClassQ: QuestionGenerator = (rng) => {
  const cands: { f: TurnFlopSummary; a: TurnClass; b: TurnClass }[] = []
  for (const f of T.flops)
    for (const [a, b] of CLASS_PAIRS) {
      const x = f.cbetCalled.byClass[a]
      const y = f.cbetCalled.byClass[b]
      if (x && y && Math.abs(x.bet - y.bet) >= 0.1) cands.push({ f, a, b })
    }
  const { f, a, b } = pick(cands, rng)
  const x = f.cbetCalled.byClass[a]!
  const y = f.cbetCalled.byClass[b]!
  const more = x.bet > y.bet ? a : b
  return {
    id: 'm10-barrel-class',
    prompt: (
      <>
        BTN opens, BB calls. On <Cards cards={f.flop} /> BTN c-bets 33% and BB calls. On which kind of turn does BTN bet again more
        often when BB checks?
      </>
    ),
    answer: choice(rng, TURN_CLASS_LABEL[more], [TURN_CLASS_LABEL[more === a ? b : a]]),
    explain: (
      <>
        {TURN_CLASS_LABEL[a]}: BTN bets {p0(x.bet)}. {TURN_CLASS_LABEL[b]}: {p0(y.bet)}. Two pair or better on those turns: BB{' '}
        {p0(x.strong[0])} / BTN {p0(x.strong[1])} against BB {p0(y.strong[0])} / BTN {p0(y.strong[1])}. The raiser barrels more on
        cards that help its range more than the caller’s.
      </>
    ),
  }
}

const turnClassQ: QuestionGenerator = (rng) => {
  const f = pick(T.flops, rng)
  const flop = flopCards(f.flop)
  const want = pick(TURN_CLASSES, rng)
  const deck = Array.from({ length: 52 }, (_, c) => c).filter((c) => !flop.includes(c) && turnClass(flop, c) === want)
  const card = deck.length ? pick(deck, rng) : Array.from({ length: 52 }, (_, c) => c).find((c) => !flop.includes(c))!
  const cls = turnClass(flop, card)
  return {
    id: 'm10-turn-class',
    prompt: (
      <>
        The flop is <Cards cards={flop} /> and the turn is <Cards cards={[card]} />. Which best describes the turn card?
      </>
    ),
    answer: choice(rng, TURN_CLASS_LABEL[cls], TURN_CLASSES.filter((c) => c !== cls).map((c) => TURN_CLASS_LABEL[c])),
    explain: (
      <>
        <strong>{TURN_CLASS_LABEL[cls]}.</strong> The checks go in order: does it pair the board, bring a third card of a suit, put
        three cards within five ranks of each other (a straight becomes possible), or land above every flop card?
      </>
    ),
  }
}

const probeQ: QuestionGenerator = (rng) => {
  const f = pick(T.flops, rng)
  const lead = flopLead(f, 'checked')
  const band = (x: number) => (x < 0.25 ? 'Less than 25% of the time' : x <= 0.45 ? '25% to 45%' : 'More than 45% of the time')
  const all = ['Less than 25% of the time', '25% to 45%', 'More than 45% of the time']
  return {
    id: 'm10-probe',
    prompt: (
      <>
        BTN opens, BB calls. On <Cards cards={f.flop} /> both players check. Averaged over the turn cards, how often does BB bet the
        turn (a probe bet)?
      </>
    ),
    answer: choice(rng, band(lead), all.filter((x) => x !== band(lead))),
    explain: (
      <>
        BB probes <strong>{p0(lead)}</strong> of the time here, against {p0(flopLead(f, 'cbetCalled'))} after calling a c-bet on the
        same flop. When BTN checks back the flop it gives up most of its strong hands, so BB can bet.
      </>
    ),
  }
}

const TYPE_PAIRS: [HandType, HandType][] = [
  ['draw', 'pair'],
  ['top', 'pair'],
  ['strong', 'air'],
  ['draw', 'air'],
]

const barrelTypeQ: QuestionGenerator = (rng) => {
  const [a, b] = pick(TYPE_PAIRS, rng)
  const x = typeAvg('cbetCalled', a)
  const y = typeAvg('cbetCalled', b)
  const more = x.bet >= y.bet ? a : b
  return {
    id: 'm10-barrel-type',
    prompt: <>BTN c-bet the flop and BB called. Across all flops and turns, which hands does BTN bet again on the turn more often?</>,
    answer: choice(rng, HAND_TYPE_LABEL[more], [HAND_TYPE_LABEL[more === a ? b : a]]),
    explain: (
      <>
        {HAND_TYPE_LABEL[a]}: {p0(x.bet)}. {HAND_TYPE_LABEL[b]}: {p0(y.bet)}. Turn bets need hands that want two more streets of
        betting: strong hands for value and draws that can still improve. Weaker pairs mostly check to get to showdown.
      </>
    ),
  }
}

const turnPotQ: QuestionGenerator = (rng) => {
  const s = pick([
    { name: 'BTN opens 2.5bb and BB calls', pot: 5.5 },
    { name: 'CO opens 2.5bb and BB calls', pot: 5.5 },
    { name: 'SB opens 3bb and BB calls', pot: 6 },
    { name: 'BB 3-bets to 10bb and BTN calls', pot: 20.5 },
  ], rng)
  const frac = pick([0.33, 0.5, 0.75], rng)
  const bet = Math.round(s.pot * frac * 10) / 10
  const turn = Math.round((s.pot + 2 * bet) * 10) / 10
  return {
    id: 'm10-turn-pot',
    prompt: (
      <>
        {s.name} (flop pot {s.pot}bb). The flop c-bet is {bet}bb and it is called. How big is the pot on the turn?
      </>
    ),
    answer: { kind: 'number', value: turn, tolerance: 0.15, unit: 'bb' },
    explain: (
      <>
        {s.pot} + 2 × {bet} = <strong>{turn}bb</strong>. A two-thirds-pot turn bet would then be about {Math.round(turn * 0.66 * 10) / 10}bb:
        the pot grows quickly, which is why turn decisions decide most of the money.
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
    q: 'What is a probe bet?',
    right: 'The out-of-position caller betting the turn after the raiser checked back the flop',
    wrong: ['The raiser betting the turn after betting the flop', 'A small bet that tests whether the opponent is strong'],
    why: 'When the raiser checks the flop, its range loses most of its strong hands, so the caller can bet into it.',
  },
  {
    q: 'What is a delayed c-bet?',
    right: 'The raiser checking the flop and betting the turn when checked to',
    wrong: ['A c-bet made after the opponent leads', 'Betting the river after two checks'],
    why: 'Hands that wanted to see a free flop card, or that improved on the turn, bet once the caller checks again.',
  },
  {
    q: 'Why does a turn bluff usually need some equity?',
    right: 'It faces a call more often than a flop bluff and still has the river to play',
    wrong: ['Turn bets are always called', 'The rules require a draw to bet the turn'],
    why: 'After calling a flop bet the caller’s range is stronger, so turn bets get called more. Draws win some of those pots; pure air rarely does.',
  },
  {
    q: 'Why does the raiser barrel less when the turn pairs the board?',
    right: 'The caller defends more of the low and middle cards, so it makes more trips',
    wrong: ['Paired boards cannot be bet', 'The raiser never holds a pair on these boards'],
    why: 'A board-pairing turn adds trips to the hands that hold that card, and the caller’s wide range holds more of them.',
  },
]
const conceptQ: QuestionGenerator = (rng) => {
  const c = pick(CONCEPTS, rng)
  return {
    id: 'm10-concept',
    prompt: <>{c.q}</>,
    answer: choice(rng, c.right, c.wrong),
    explain: (
      <>
        <strong>{c.right}.</strong> {c.why}
      </>
    ),
  }
}

export const gate: QuestionGenerator[] = [barrelClassQ, turnClassQ, probeQ, barrelTypeQ, turnPotQ, conceptQ, barrelClassQ, probeQ, conceptQ, barrelTypeQ]
export const generators = { barrelClassQ, turnClassQ, probeQ, barrelTypeQ, turnPotQ, conceptQ }

// ---------- Lesson ----------

function Num({ children }: { children: ReactNode }) {
  return <strong className="num">{children}</strong>
}

export function Lesson() {
  const barrel = lineAvg('cbetCalled', (c) => c.bet)
  const leadAfterCall = lineAvg('cbetCalled', (c) => c.lead)
  const probe = lineAvg('checked', (c) => c.lead)
  const delayed = lineAvg('checked', (c) => c.bet)
  const byCls = TURN_CLASSES.map((c) => ({
    c,
    bet: classAvg('cbetCalled', c, (x) => x.bet),
    lead: classAvg('cbetCalled', c, (x) => x.lead),
    s0: classAvg('cbetCalled', c, (x) => x.strong[0]),
    s1: classAvg('cbetCalled', c, (x) => x.strong[1]),
    probe: classAvg('checked', c, (x) => x.lead),
    delayed: classAvg('checked', c, (x) => x.bet),
  }))
  const C = Object.fromEntries(byCls.map((r) => [r.c, r])) as Record<TurnClass, (typeof byCls)[number]>
  const most = [...byCls].sort((a, b) => b.bet - a.bet)[0]
  const least = [...byCls].sort((a, b) => a.bet - b.bet)[0]
  const typesCalled = HAND_TYPES.map((t) => ({ t, ...typeAvg('cbetCalled', t) }))
  const typesChecked = HAND_TYPES.map((t) => ({ t, ...typeAvg('checked', t) }))
  const strongChecked = [lineAvg('checked', (c) => c.strong[0]), lineAvg('checked', (c) => c.strong[1])]

  return (
    <div className="lesson">
      <Section title="The turn in the library">
        <p>
          The pot grows fast: after a 33% c-bet is called, the 5.5bb flop pot is 9.1bb on the turn, and a turn bet and call make it
          about 21bb. Most of the money in a hand is won or lost from here on.
        </p>
        <p>
          This module follows the button against the big blind into the turn along two lines, using every turn card of every solved
          flop:
        </p>
        <ul>
          <li>
            <strong>{LINE_LABEL.cbetCalled}.</strong> The button can <strong>barrel</strong> (bet again).
          </li>
          <li>
            <strong>{LINE_LABEL.checked}.</strong> The big blind can <strong>probe</strong> (bet into the player who checked), and the
            button can make a <strong>delayed c-bet</strong>.
          </li>
        </ul>
        <Callout kind="note" title="Sizes">
          <p>In the library, turn bets are 66% of the pot and raises are three times the bet; all-in is added when it is close.</p>
        </Callout>
      </Section>

      <Section title="Barrels: betting again after a called c-bet">
        <p>
          When the big blind calls a flop c-bet and checks the turn, the button bets again <Num>{p0(barrel)}</Num> of the time. The
          big blind almost never leads into it (<Num>{p0(leadAfterCall)}</Num>): it has just shown a calling range, and the button
          still holds the stronger one.
        </p>
        <p>What the turn card does matters more than anything else:</p>
        <Panel>
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>Turn card</th>
                  <th>BTN barrels</th>
                  <th>BB leads</th>
                  <th>Two pair or better (BB / BTN)</th>
                </tr>
              </thead>
              <tbody>
                {byCls.map((r) => (
                  <tr key={r.c}>
                    <td>{TURN_CLASS_LABEL[r.c]}</td>
                    <td>{p0(r.bet)}</td>
                    <td>{p0(r.lead)}</td>
                    <td>
                      {p0(r.s0)} / {p0(r.s1)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        <ul>
          <li>
            <strong>{TURN_CLASS_LABEL[most.c]}</strong> is the button’s best card ({p0(most.bet)}).{' '}
            {most.c === 'over'
              ? 'High cards hit the button’s opening range (broadways and big aces) much more than the big blind’s calling range, which has already folded or 3-bet many of them.'
              : ''}
          </li>
          <li>
            <strong>{TURN_CLASS_LABEL[least.c]}</strong> is its worst ({p0(least.bet)}).{' '}
            {least.c === 'pair'
              ? `The big blind calls with more low and middle cards, so it makes more trips: ${p0(C.pair.s0)} two pair or better against the button’s ${p0(C.pair.s1)}. It also leads most often on these turns (${p0(C.pair.lead)}).`
              : ''}
          </li>
          <li>
            Cards that complete draws (a third suited card, or three cards in a row) help both ranges, so the button bets a little
            less than on a blank.
          </li>
        </ul>
        <TurnExplorer />
        <TryIt generators={[turnClassQ, barrelClassQ]} />
      </Section>

      <Section title="Which hands keep betting">
        <Panel>
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>BTN’s hand on the turn</th>
                  <th>Share of range</th>
                  <th>Barrels after a called c-bet</th>
                  <th>Delayed c-bet after checking the flop</th>
                </tr>
              </thead>
              <tbody>
                {typesCalled.map((r, i) => (
                  <tr key={r.t}>
                    <td>{HAND_TYPE_LABEL[r.t]}</td>
                    <td>{p0(r.share)}</td>
                    <td>{p0(r.bet)}</td>
                    <td>{p0(typesChecked[i].bet)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        <ul>
          <li>
            <strong>Strong hands</strong> keep betting to build the pot for the river.
          </li>
          <li>
            <strong>Draws</strong> barrel {p0(typesCalled.find((x) => x.t === 'draw')!.bet)}: they win when the big blind folds and
            still improve on the river when called.
          </li>
          <li>
            <strong>Weaker pairs</strong> mostly stop ({p0(typesCalled.find((x) => x.t === 'pair')!.bet)}). After calling the flop the
            big blind’s range is stronger, so a second bet with a weak pair is called mostly by better hands. Checking takes the hand
            to showdown cheaply.
          </li>
          <li>
            <strong>Nothing much</strong> bets only {p0(typesCalled.find((x) => x.t === 'air')!.bet)}, down from about two thirds on
            the flop. The bluffs that continue are the ones with some equity or good blockers; the rest give up.
          </li>
        </ul>
        <Worked
          title="The pot after a barrel"
          steps={[
            <>Flop: 5.5bb pot, BTN bets 1.8bb, BB calls. Turn pot 9.1bb.</>,
            <>Turn: BTN bets 66%, about 6bb. If BB calls, the river pot is about 21bb with 89.7bb behind.</>,
            <>
              A river pot-sized bet would now put in most of the stack: the turn bet is what sets up playing for stacks, so it needs
              hands that want that, or that can win by folding the big blind out.
            </>,
          ]}
        />
        <TryIt generators={[barrelTypeQ, turnPotQ]} />
      </Section>

      <Section title="Probes and delayed c-bets">
        <p>
          When the button checks back the flop, everything changes. The button bets most of its strong hands on the flop, so its
          checking range is <strong>capped</strong>: on the turn it holds two pair or better only <Num>{p0(strongChecked[1])}</Num>{' '}
          of the time, against <Num>{p0(strongChecked[0])}</Num> for the big blind.
        </p>
        <ul>
          <li>
            The big blind <strong>probes</strong> <Num>{p0(probe)}</Num> of the time, against {p0(leadAfterCall)} after calling a
            c-bet. It bets most on cards that complete draws ({p0(C.straight.probe)} when a straight becomes possible).
          </li>
          <li>
            When the big blind checks again, the button makes a <strong>delayed c-bet</strong> <Num>{p0(delayed)}</Num> of the time,
            with hands that improved and with bluffs that gave up their flop equity for a free card.
          </li>
        </ul>
        <TryIt generators={[probeQ, conceptQ]} />
      </Section>

      <Section title="Before the quiz">
        <Misconceptions
          items={[
            {
              claim: 'If you c-bet the flop, you should usually bet the turn too.',
              truth: false,
              why: `The button barrels ${p0(barrel)} on average, and only ${p0(C[least.c].bet)} when the turn ${least.c === 'pair' ? 'pairs the board' : 'is a bad card'}.`,
            },
            {
              claim: 'Draws are better bluffs on the turn than hands with no equity.',
              truth: true,
              why: `The button barrels ${p0(typesCalled.find((x) => x.t === 'draw')!.bet)} of its draws but only ${p0(typesCalled.find((x) => x.t === 'air')!.bet)} of its hands with nothing.`,
            },
            {
              claim: 'Checking back the flop shows weakness the opponent can attack.',
              truth: true,
              why: `It caps the range: the big blind probes ${p0(probe)} of turns after a check-back, against ${p0(leadAfterCall)} after calling a bet. The button keeps a few strong hands in its check-back range so the probe is not free.`,
            },
            {
              claim: 'The big blind should lead the turn often after calling a c-bet.',
              truth: false,
              why: `It leads only ${p0(leadAfterCall)} of the time; most of its strong hands check and let the button keep betting.`,
            },
          ]}
        />
        <div style={{ marginTop: 14 }}>
          <GateQuiz moduleId="m10" generators={gate} />
        </div>
      </Section>
    </div>
  )
}
