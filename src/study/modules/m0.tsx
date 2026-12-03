import { useState } from 'react'
import { dealCards, parseCards, pick, randInt, type Rng } from '../../poker/cards'
import { CATEGORY_NAMES, categoryOf, describeHand, evaluate } from '../../poker/evaluator'
import { GateQuiz, Misconceptions, TryIt } from '../../quiz/Quizzes'
import { choice, type Question, type QuestionGenerator } from '../../quiz/types'
import { Cards } from '../../ui/cards'
import { Segmented } from '../../ui/controls'
import { Callout, Panel, Section } from '../../ui/lesson'

const POSITIONS = ['UTG', 'HJ', 'CO', 'BTN', 'SB', 'BB'] as const
type Position = (typeof POSITIONS)[number]
const PREFLOP_ORDER: Position[] = ['UTG', 'HJ', 'CO', 'BTN', 'SB', 'BB']
const POSTFLOP_ORDER: Position[] = ['SB', 'BB', 'UTG', 'HJ', 'CO', 'BTN']

const SEATS: Record<Position, { x: number; y: number; full: string; note: string }> = {
  SB: {
    x: 26,
    y: 91,
    full: 'Small blind',
    note: 'Posts half a big blind before the cards are dealt. Acts first on every postflop street, which makes it the hardest seat to play.',
  },
  BB: {
    x: 5,
    y: 50,
    full: 'Big blind',
    note: 'Posts one big blind. Acts last before the flop, and already has money in, so it can call raises with many hands. After the flop it is out of position against everyone except the small blind.',
  },
  UTG: {
    x: 26,
    y: 9,
    full: 'Under the gun',
    note: 'First to act before the flop with five players still to act behind, so it opens the tightest range.',
  },
  HJ: { x: 74, y: 9, full: 'Hijack', note: 'Second to act before the flop. Opens slightly wider than UTG.' },
  CO: {
    x: 95,
    y: 50,
    full: 'Cutoff',
    note: 'One seat before the button. Only the button can have position on it after the flop.',
  },
  BTN: {
    x: 74,
    y: 91,
    full: 'Button',
    note: 'Acts last on the flop, turn and river in every hand it plays. That advantage lets it open the widest range.',
  },
}

function PositionTable() {
  const [street, setStreet] = useState<'pre' | 'post'>('pre')
  const [seat, setSeat] = useState<Position>('BTN')
  const order = street === 'pre' ? PREFLOP_ORDER : POSTFLOP_ORDER
  return (
    <Panel title="The six seats" tag={<span className="tag">Interactive</span>}>
      <div className="btn-row" style={{ marginBottom: 6 }}>
        <Segmented
          label="Street"
          value={street}
          onChange={setStreet}
          options={[
            { value: 'pre', label: 'Before the flop' },
            { value: 'post', label: 'After the flop' },
          ]}
        />
        <span className="muted small">Numbers show the order of action.</span>
      </div>
      <div className="ptable">
        <div className="ptable-felt" />
        <div className="ptable-center">
          {street === 'pre' ? 'UTG acts first, the big blind last' : 'The small blind acts first, the button last'}
        </div>
        {POSITIONS.map((p) => (
          <button
            key={p}
            className={`seat${p === seat ? ' active' : ''}`}
            style={{ left: `${SEATS[p].x}%`, top: `${SEATS[p].y}%` }}
            onClick={() => setSeat(p)}
          >
            <span className="seat-order">{order.indexOf(p) + 1}</span>
            <b>{p}</b>
            <small>{p === 'SB' ? '0.5bb' : p === 'BB' ? '1bb' : ' '}</small>
          </button>
        ))}
      </div>
      <p style={{ marginBottom: 0 }}>
        <strong>
          {seat} · {SEATS[seat].full}.
        </strong>{' '}
        {SEATS[seat].note}
      </p>
    </Panel>
  )
}

const LADDER: { name: string; cards: string; note: string }[] = [
  { name: 'Straight flush', cards: '9h8h7h6h5h', note: 'Five in a row, all one suit. Ace-high is a royal flush.' },
  { name: 'Four of a kind', cards: 'QsQhQdQc4s', note: 'All four cards of one rank.' },
  { name: 'Full house', cards: 'KsKhKd8c8s', note: 'Three of one rank plus a pair.' },
  { name: 'Flush', cards: 'AdJd8d6d3d', note: 'Five of one suit, not in a row.' },
  { name: 'Straight', cards: 'Ts9h8d7c6s', note: 'Five in a row, mixed suits. The ace can be high or low.' },
  { name: 'Three of a kind', cards: '7s7h7dKcJs', note: 'Three of one rank.' },
  { name: 'Two pair', cards: 'AsAhJdJc8s', note: 'Two different pairs.' },
  { name: 'Pair', cards: 'TsThAd9c4s', note: 'Two of one rank.' },
  { name: 'High card', cards: 'AsQh9d6c3s', note: 'None of the above.' },
]

// ---------- Question generators ----------

const whichWins: QuestionGenerator = (rng) => {
  // Half the time, insist on both players holding the same category so kickers matter.
  const wantClose = rng() < 0.5
  let a: number[] = []
  let b: number[] = []
  let board: number[] = []
  let sa = 0
  let sb = 0
  for (let tries = 0; tries < 400; tries++) {
    const cards = dealCards(9, [], rng)
    a = cards.slice(0, 2)
    b = cards.slice(2, 4)
    board = cards.slice(4)
    sa = evaluate([...a, ...board])
    sb = evaluate([...b, ...board])
    const close = categoryOf(sa) === categoryOf(sb) && categoryOf(sa) >= 1
    if (wantClose ? close : categoryOf(sa) >= 1 || categoryOf(sb) >= 1) break
  }
  const answer = sa > sb ? 0 : sb > sa ? 1 : 2
  return {
    id: 'm0-which-wins',
    prompt: (
      <div className="stack">
        <div>Who wins at showdown?</div>
        <div>
          <span className="muted small">Board</span> <Cards cards={board} />
        </div>
        <div>
          <span className="muted small">Player A</span> <Cards cards={a} />
          <span className="muted small" style={{ marginLeft: 16 }}>
            Player B
          </span>{' '}
          <Cards cards={b} />
        </div>
      </div>
    ),
    answer: { kind: 'choice', options: ['Player A', 'Player B', 'Split pot'], correct: answer },
    explain: (
      <>
        A makes <strong>{describeHand(sa)}</strong>; B makes <strong>{describeHand(sb)}</strong>.
        {answer === 2
          ? ' The best five cards are identical, so the pot is split.'
          : categoryOf(sa) === categoryOf(sb)
            ? ' Same category, so the higher cards within it decide.'
            : ''}
      </>
    ),
  }
}

const nameTheHand: QuestionGenerator = (rng) => {
  const target = pick([0, 1, 1, 2, 2, 3, 4, 5, 6], rng)
  let cards: number[] = []
  let score = 0
  for (let tries = 0; tries < 3000; tries++) {
    cards = dealCards(7, [], rng)
    score = evaluate(cards)
    if (categoryOf(score) === target) break
  }
  const cat = categoryOf(score)
  const wrong = [cat - 1, cat + 1, cat + 2, cat - 2].filter((c) => c >= 0 && c <= 7).slice(0, 3)
  return {
    id: 'm0-name-hand',
    prompt: (
      <div className="stack">
        <div>What is the best five-card hand this player can make?</div>
        <div>
          <span className="muted small">Hole cards</span> <Cards cards={cards.slice(0, 2)} />
          <span className="muted small" style={{ marginLeft: 16 }}>
            Board
          </span>{' '}
          <Cards cards={cards.slice(2)} />
        </div>
      </div>
    ),
    answer: choice(
      rng,
      CATEGORY_NAMES[cat],
      wrong.map((c) => CATEGORY_NAMES[c]),
    ),
    explain: (
      <>
        <strong>{describeHand(score)}</strong>. You use the best five of your seven cards, in any mix of hole cards and
        board cards.
      </>
    ),
  }
}

const whoHasPosition: QuestionGenerator = (rng) => {
  const a = pick(POSITIONS, rng)
  let b = pick(POSITIONS, rng)
  while (b === a) b = pick(POSITIONS, rng)
  const ip = POSTFLOP_ORDER.indexOf(a) > POSTFLOP_ORDER.indexOf(b) ? a : b
  return {
    id: 'm0-position',
    prompt: (
      <>
        {a} and {b} see a flop heads-up. Who is <strong>in position</strong> (acts last on the flop, turn and river)?
      </>
    ),
    answer: { kind: 'choice', options: [a, b], correct: ip === a ? 0 : 1 },
    explain: (
      <>
        After the flop the order is SB, BB, UTG, HJ, CO, BTN. {ip} comes later in that order, so {ip} acts last and is
        in position.
      </>
    ),
  }
}

const flopPot: QuestionGenerator = (rng) => {
  const open = pick([2, 2.5, 3], rng)
  const opener = pick(['UTG', 'HJ', 'CO', 'BTN'] as const, rng)
  const caller = pick(['SB', 'BB'] as const, rng)
  const dead = caller === 'BB' ? 0.5 : 1
  const pot = open * 2 + dead
  return {
    id: 'm0-flop-pot',
    prompt: (
      <>
        {opener} raises to {open}bb. The {caller === 'BB' ? 'small blind folds and the big blind calls' : 'small blind calls and the big blind folds'}.
        How big is the pot on the flop?
      </>
    ),
    answer: { kind: 'number', value: pot, tolerance: 0.01, unit: 'bb' },
    explain: (
      <>
        Both players have {open}bb in, and the folded {caller === 'BB' ? 'small blind leaves 0.5bb' : 'big blind leaves 1bb'} behind:{' '}
        {open} + {open} + {dead} = <strong>{pot}bb</strong>.
      </>
    ),
  }
}

const effectiveStack: QuestionGenerator = (rng) => {
  const a = pick([40, 60, 75, 100, 120, 150, 200], rng)
  let b = pick([35, 50, 80, 100, 130, 180, 250], rng)
  if (b === a) b += 20
  return {
    id: 'm0-effective-stack',
    prompt: (
      <>
        You have {a}bb and your only opponent has {b}bb. What is the effective stack?
      </>
    ),
    answer: { kind: 'number', value: Math.min(a, b), tolerance: 0.01, unit: 'bb' },
    explain: (
      <>
        The effective stack is the smaller of the two, <strong>{Math.min(a, b)}bb</strong>, because that is the most
        either of you can win from the other.
      </>
    ),
  }
}

const toBigBlinds: QuestionGenerator = (rng) => {
  const [sb, bb] = pick(
    [
      [1, 2],
      [2, 5],
      [0.5, 1],
      [5, 10],
      [0.25, 0.5],
    ],
    rng,
  )
  const pots = randInt(6, 60, rng) / 2
  const dollars = pots * bb
  return {
    id: 'm0-bb',
    prompt: (
      <>
        In a ${sb}/${bb} game the pot is ${dollars}. How many big blinds is that?
      </>
    ),
    answer: { kind: 'number', value: pots, tolerance: 0.01, unit: 'bb' },
    explain: (
      <>
        Divide by the big blind: {dollars} ÷ {bb} = <strong>{pots}bb</strong>. Measuring in big blinds lets the same
        strategy apply at any stakes.
      </>
    ),
  }
}

const VOCAB: { q: string; right: string; wrong: string[]; why: string }[] = [
  {
    q: 'Before the flop, what is a 3-bet?',
    right: 'The first re-raise, made over an opening raise',
    wrong: ['The third raise in a row', 'A bet of three big blinds', 'Any bet on the third street'],
    why: 'The big blind counts as the first bet, the opening raise is the second, and a re-raise over it is the third bet: a 3-bet.',
  },
  {
    q: 'What does “AKs” mean?',
    right: 'Ace-king of the same suit',
    wrong: ['Ace-king of spades only', 'Ace-king of different suits', 'Any ace with a king or better'],
    why: 'The “s” stands for suited: both cards share a suit. “AKo” is the offsuit version.',
  },
  {
    q: 'A flop is called “two-tone”. What does that tell you?',
    right: 'Two of the three cards share a suit',
    wrong: ['All three cards share a suit', 'All three cards are different suits', 'Two of the cards are the same rank'],
    why: 'Rainbow means three different suits, two-tone means two cards of one suit, and monotone means all three the same.',
  },
  {
    q: 'What is a continuation bet (c-bet)?',
    right: 'A bet on the flop by the player who made the last raise before the flop',
    wrong: [
      'Any bet made on the river',
      'A bet that continues after an opponent raises',
      'A call that continues to the next street',
    ],
    why: 'The preflop raiser “continues” the aggression by betting the flop.',
  },
  {
    q: 'A “single-raised pot” (SRP) is a hand where, before the flop…',
    right: 'There was one raise, and it was called',
    wrong: ['Nobody raised', 'There was a raise and a re-raise', 'Only one player put in money'],
    why: 'One raise and a call makes a single-raised pot. A raise and a re-raise makes a 3-bet pot.',
  },
  {
    q: 'In a showdown, how many of your two hole cards must you use?',
    right: 'Zero, one or two: whichever makes the best five-card hand',
    wrong: ['Exactly two', 'Exactly one', 'At least one'],
    why: 'In Hold’em you play the best five of seven. If the board itself is the best hand, you “play the board”.',
  },
  {
    q: 'Before the flop, which seat acts last when nobody has raised?',
    right: 'The big blind',
    wrong: ['The button', 'The small blind', 'Under the gun'],
    why: 'Action starts with UTG and goes around to the big blind, who may check or raise. After the flop the button acts last.',
  },
]

const vocab: QuestionGenerator = (rng) => {
  const v = pick(VOCAB, rng)
  return { id: 'm0-vocab', prompt: v.q, answer: choice(rng, v.right, v.wrong), explain: v.why }
}

export const gate: QuestionGenerator[] = [
  whichWins,
  nameTheHand,
  whoHasPosition,
  flopPot,
  effectiveStack,
  toBigBlinds,
  vocab,
  whichWins,
  vocab,
]

/** Used by tests to exercise every generator. */
export const generators: Record<string, (rng: Rng) => Question> = {
  whichWins,
  nameTheHand,
  whoHasPosition,
  flopPot,
  effectiveStack,
  toBigBlinds,
  vocab,
}

export function Lesson() {
  return (
    <div className="lesson">
      <Section title="How a hand plays">
        <p>
          No-Limit Hold’em is played with a 52-card deck. Each player gets two private <strong>hole cards</strong>. Five
          shared <strong>board</strong> cards arrive in three stages, with a round of betting around each:
        </p>
        <ol>
          <li>
            <strong>Preflop.</strong> Two players post forced bets, the small blind (0.5bb) and big blind (1bb). Everyone
            gets two cards and the first betting round begins.
          </li>
          <li>
            <strong>Flop.</strong> Three board cards are dealt, then a betting round.
          </li>
          <li>
            <strong>Turn.</strong> A fourth board card, then a betting round.
          </li>
          <li>
            <strong>River.</strong> The fifth board card and the final betting round.
          </li>
        </ol>
        <p>
          On your turn you can <strong>fold</strong> (give up), <strong>check</strong> (pass when nobody has bet),{' '}
          <strong>call</strong> (match a bet), or <strong>bet / raise</strong> any amount up to your whole stack. A hand
          ends when everyone but one player folds, or at <strong>showdown</strong> after the river, where the best
          five-card hand wins the pot.
        </p>
        <Callout kind="key" title="Two ways to win">
          <p>
            You win a pot by showing the best hand or by making everyone else fold. Nearly all poker strategy is about
            balancing those two.
          </p>
        </Callout>
      </Section>

      <Section title="Hand rankings">
        <p>
          You make your hand from the best five of your seven cards (two hole cards plus five board cards). Stronger
          categories always beat weaker ones; within a category the higher cards win, and unused side cards
          (<strong>kickers</strong>) break ties.
        </p>
        <Panel>
          <div className="table-scroll">
            <table className="data">
              <tbody>
                {LADDER.map((row, i) => (
                  <tr key={row.name}>
                    <td className="muted">{i + 1}</td>
                    <td style={{ textAlign: 'left', fontWeight: 650, whiteSpace: 'nowrap' }}>{row.name}</td>
                    <td style={{ textAlign: 'left' }}>
                      <Cards cards={parseCards(row.cards)} size="sm" />
                    </td>
                    <td style={{ textAlign: 'left' }} className="muted small">
                      {row.note}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        <p>
          Suits are never ranked against each other. If two players’ best five cards match rank for rank, they split
          the pot.
        </p>
        <TryIt title="Who wins?" generators={[whichWins, nameTheHand]} />
      </Section>

      <Section title="Positions">
        <p>
          This course uses the six-player (6-max) table. Seats are named by where they sit relative to the{' '}
          <strong>button</strong>, which moves one seat clockwise every hand. Where you sit decides when you act, and
          acting later is a real advantage: you see what your opponents do before you decide.
        </p>
        <PositionTable />
        <p>
          When two players reach the flop, the one who acts last is <strong>in position (IP)</strong> and the other is{' '}
          <strong>out of position (OOP)</strong>. Position is one of the main reasons the same two cards can be a
          profitable raise from the button and a fold under the gun.
        </p>
        <TryIt title="Who has position?" generators={[whoHasPosition]} />
      </Section>

      <Section title="Units and vocabulary">
        <ul>
          <li>
            <strong>Big blinds (bb).</strong> All sizes are measured in big blinds so strategy carries across stakes. A
            “100bb” game means players start with 100 big blinds.
          </li>
          <li>
            <strong>Effective stack.</strong> The smaller of two players’ stacks; the most either can win from the other.
          </li>
          <li>
            <strong>Open, 3-bet, 4-bet.</strong> The first raise before the flop is an open. A re-raise over it is a
            3-bet, and a re-raise over that is a 4-bet.
          </li>
          <li>
            <strong>Pot type.</strong> A raise and a call makes a <em>single-raised pot</em> (SRP). A 3-bet and a call
            makes a <em>3-bet pot</em>. Bigger preflop pots mean less stack left behind relative to the pot.
          </li>
          <li>
            <strong>Hand names.</strong> <code>AKs</code> is ace-king suited, <code>AKo</code> is offsuit,{' '}
            <code>77</code> is a pair of sevens. A specific hand is written with suits: <code>AhKh</code>.
          </li>
          <li>
            <strong>Board texture.</strong> <em>Rainbow</em> = three different suits, <em>two-tone</em> = two of one
            suit, <em>monotone</em> = all one suit. A <em>paired</em> board repeats a rank.
          </li>
          <li>
            <strong>C-bet.</strong> A continuation bet: the preflop raiser betting the flop.
          </li>
        </ul>
        <TryIt title="Pot and stack arithmetic" generators={[flopPot, effectiveStack, toBigBlinds]} />
      </Section>

      <Section title="Before the quiz">
        <Misconceptions
          items={[
            {
              claim: 'Position is a minor detail compared with the cards you hold.',
              truth: false,
              why: 'Acting last lets you see your opponent’s decision first on every street. It changes which hands are profitable to play more than almost any other factor.',
            },
            {
              claim: 'If two players both have a flush, the higher suit wins.',
              truth: false,
              why: 'Suits are never ranked. The flush with the highest card wins; if all five cards match in rank, the pot is split.',
            },
            {
              claim: 'A 3-bet is the third raise in a hand.',
              truth: false,
              why: 'It is the first re-raise. The big blind is bet one, the open is bet two, and the re-raise is bet three.',
            },
            {
              claim: 'You can win at showdown without using either of your hole cards.',
              truth: true,
              why: 'If the five board cards are your best hand you play the board, and you tie with anyone else who does the same.',
            },
          ]}
        />
        <div style={{ marginTop: 14 }}>
          <GateQuiz moduleId="m0" generators={gate} />
        </div>
      </Section>
    </div>
  )
}
