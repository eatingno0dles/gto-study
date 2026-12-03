import { useMemo, useState } from 'react'
import { parseCards, pick, type Card } from '../../poker/cards'
import { hitProbability, outsVersus } from '../../poker/equity'
import { alpha, evBluff, evCall, impliedOddsNeeded, pct, requiredEquity, round } from '../../poker/math'
import { GateQuiz, Misconceptions, TryIt } from '../../quiz/Quizzes'
import { choice, type QuestionGenerator } from '../../quiz/types'
import { Cards } from '../../ui/cards'
import { Slider, Stat } from '../../ui/controls'
import { Callout, Formula, Panel, Section, Worked } from '../../ui/lesson'

const POTS = [40, 60, 80, 100, 120, 150, 200]
const FRACTIONS: [number, string][] = [
  [0.25, 'a quarter-pot'],
  [1 / 3, 'a third-pot'],
  [0.5, 'a half-pot'],
  [2 / 3, 'a two-thirds-pot'],
  [0.75, 'a three-quarter-pot'],
  [1, 'a pot-sized'],
  [1.5, 'a 1.5x-pot'],
  [2, 'a 2x-pot'],
]

function potAndBet(rng: () => number) {
  const pot = pick(POTS, rng)
  const [f] = pick(FRACTIONS, rng)
  // Keep bets whole so the arithmetic stays clean.
  const bet = Math.round(pot * f)
  return { pot, bet }
}

// ---------- Widgets ----------

function PriceExplorer() {
  const [pot, setPot] = useState(100)
  const [betPct, setBetPct] = useState(50)
  const [equity, setEquity] = useState(30)
  const bet = (pot * betPct) / 100
  const need = requiredEquity(pot, bet)
  const ev = evCall(pot, bet, equity / 100)
  return (
    <Panel title="The price of a call" tag={<span className="tag">Interactive</span>}>
      <div className="grid-2">
        <div className="stack">
          <Slider label="Pot before the bet" value={pot} min={20} max={300} step={10} onChange={setPot} />
          <Slider
            label="Villain's bet"
            value={betPct}
            min={10}
            max={250}
            step={5}
            format={(v) => `${v}% of pot (${round((pot * v) / 100, 1)})`}
            onChange={setBetPct}
          />
          <Slider label="Your equity" value={equity} min={0} max={100} format={(v) => `${v}%`} onChange={setEquity} />
        </div>
        <div className="stack">
          <div className="stats">
            <Stat label="You must call" value={round(bet, 1)} note={`to win ${round(pot + bet, 1)}`} />
            <Stat label="Equity needed" value={pct(need)} note="call ÷ final pot" />
            <Stat
              label="EV of calling"
              value={`${ev >= 0 ? '+' : ''}${round(ev, 1)}`}
              tone={ev > 0.05 ? 'good' : ev < -0.05 ? 'bad' : undefined}
              note={ev > 0.05 ? 'Call' : ev < -0.05 ? 'Fold' : 'Break-even'}
            />
          </div>
          <div>
            <div className="meter" aria-hidden>
              <span style={{ width: `${equity}%`, background: equity / 100 >= need ? 'var(--good)' : 'var(--bad)' }} />
              <div className="meter-mark" style={{ left: `${need * 100}%` }} />
            </div>
            <div className="muted small" style={{ marginTop: 4 }}>
              The marker is the equity you need. Bigger bets push it right, but it never reaches 50%.
            </div>
          </div>
        </div>
      </div>
    </Panel>
  )
}

const OUT_SPOTS: { hero: string; villain: string; board: string; label: string }[] = [
  { hero: 'AhKh', villain: 'QsJd', board: 'Qh7h2c', label: 'Nut flush draw and two overcards against top pair' },
  { hero: '9c8c', villain: 'AsKd', board: 'Ah7d6s', label: 'Open-ended straight draw against top pair' },
  { hero: 'JsTs', villain: 'AdAc', board: '9s4s2h', label: 'Flush draw against an overpair' },
  { hero: 'KdQd', villain: '8h8s', board: '7c5s2d', label: 'Two overcards against a pocket pair' },
  { hero: '6h5h', villain: 'AsQs', board: 'Qd8c4s', label: 'Gutshot straight draw against top pair' },
  { hero: 'Td9d', villain: 'KsKc', board: '8d7c2d', label: 'Straight draw plus flush draw against an overpair' },
  { hero: 'AsQs', villain: '7h7d', board: '7s5c2s', label: 'Nut flush draw against a set' },
  { hero: '5c5d', villain: 'AhKs', board: 'Ad9c3h', label: 'Underpair against top pair' },
]

function OutsCounter() {
  const [i, setI] = useState(0)
  const [guess, setGuess] = useState('')
  const [shown, setShown] = useState(false)
  const spot = OUT_SPOTS[i]
  const hero = parseCards(spot.hero)
  const villain = parseCards(spot.villain)
  const board = parseCards(spot.board)
  const outs = useMemo<Card[]>(() => outsVersus(hero, villain, board), [i]) // eslint-disable-line react-hooks/exhaustive-deps
  const n = outs.length
  const guessed = Number(guess)
  const next = () => {
    setI((i + 1) % OUT_SPOTS.length)
    setGuess('')
    setShown(false)
  }
  return (
    <Panel title="Count the outs" tag={<span className="tag">Interactive</span>}>
      <p className="muted small" style={{ marginTop: 0 }}>
        {spot.label}. An out is a card that puts you ahead on the next street.
      </p>
      <div className="btn-row" style={{ gap: 20 }}>
        <div>
          <div className="muted small">You</div>
          <Cards cards={hero} size="lg" />
        </div>
        <div>
          <div className="muted small">Flop</div>
          <Cards cards={board} size="lg" />
        </div>
        <div>
          <div className="muted small">Villain</div>
          <Cards cards={villain} size="lg" />
        </div>
      </div>
      {!shown ? (
        <form
          className="q-number"
          style={{ marginTop: 14 }}
          onSubmit={(e) => {
            e.preventDefault()
            if (guess.trim() !== '' && Number.isFinite(guessed)) setShown(true)
          }}
        >
          <span>How many outs do you have?</span>
          <input
            className="field"
            style={{ width: 70 }}
            inputMode="numeric"
            aria-label="Number of outs"
            value={guess}
            onChange={(e) => setGuess(e.target.value)}
          />
          <button className="btn btn-primary">Check</button>
        </form>
      ) : (
        <div style={{ marginTop: 14 }}>
          <div className={`q-feedback ${guessed === n ? 'ok' : 'no'}`}>
            <div className={`q-verdict ${guessed === n ? 'good' : 'bad'}`}>
              {guessed === n ? 'Correct' : `You said ${guess}`} · {n} outs
            </div>
            <div style={{ margin: '8px 0' }}>
              <Cards cards={outs} size="sm" />
            </div>
            <div className="stats">
              <Stat label="Hit on the turn" value={pct(hitProbability(n, 47, 1))} note={`Rule of 2: ${n * 2}%`} />
              <Stat
                label="Hit by the river"
                value={pct(hitProbability(n, 47, 2))}
                note={`Rule of 4: ${n * 4}%`}
              />
            </div>
            <p className="muted small" style={{ marginBottom: 0 }}>
              Exact figures use the 47 cards you cannot see from your side of the table. A card only counts as an out if
              it leaves you ahead, which is why a card that pairs the board is not an out against a set.
            </p>
          </div>
          <div className="btn-row" style={{ marginTop: 12 }}>
            <button className="btn" onClick={next}>
              Next spot
            </button>
          </div>
        </div>
      )}
    </Panel>
  )
}

function BluffExplorer() {
  const [betPct, setBetPct] = useState(75)
  const [fold, setFold] = useState(50)
  const pot = 100
  const bet = betPct
  const ev = evBluff(pot, bet, fold / 100)
  const need = alpha(pot, bet)
  return (
    <Panel title="When does a bluff pay?" tag={<span className="tag">Interactive</span>}>
      <div className="grid-2">
        <div className="stack">
          <Slider
            label="Your bluff (pot is 100)"
            value={betPct}
            min={10}
            max={250}
            step={5}
            format={(v) => `${v}`}
            onChange={setBetPct}
          />
          <Slider
            label="How often villain folds"
            value={fold}
            min={0}
            max={100}
            format={(v) => `${v}%`}
            onChange={setFold}
          />
        </div>
        <div className="stats">
          <Stat label="Folds needed" value={pct(need)} note="bet ÷ (pot + bet)" />
          <Stat
            label="EV of the bluff"
            value={`${ev >= 0 ? '+' : ''}${round(ev, 1)}`}
            tone={ev > 0.05 ? 'good' : ev < -0.05 ? 'bad' : undefined}
          />
        </div>
      </div>
    </Panel>
  )
}

// ---------- Question generators ----------

const reqEquity: QuestionGenerator = (rng) => {
  const { pot, bet } = potAndBet(rng)
  const need = requiredEquity(pot, bet)
  return {
    id: 'm1-required-equity',
    prompt: (
      <>
        The pot is {pot} and your opponent bets {bet}. What equity do you need to call?
      </>
    ),
    answer: { kind: 'number', value: round(need * 100, 1), tolerance: 1, unit: '%' },
    explain: (
      <>
        You call {bet} and the final pot is {pot} + {bet} + {bet} = {pot + 2 * bet}. {bet} ÷ {pot + 2 * bet} ={' '}
        <strong>{pct(need)}</strong>.
      </>
    ),
  }
}

const evOfCall: QuestionGenerator = (rng) => {
  const { pot, bet } = potAndBet(rng)
  const eq = pick([20, 25, 30, 35, 40, 45, 50], rng)
  const ev = evCall(pot, bet, eq / 100)
  return {
    id: 'm1-ev-call',
    prompt: (
      <>
        Pot {pot}, opponent bets {bet}, and you have {eq}% equity. What is the EV of calling, in chips? (Use a minus
        sign if it loses.)
      </>
    ),
    answer: { kind: 'number', value: round(ev, 1), tolerance: 0.6 },
    explain: (
      <>
        Win {pot + bet} with probability {eq}%, lose {bet} with probability {100 - eq}%: {eq / 100} × {pot + bet} −{' '}
        {round(1 - eq / 100, 2)} × {bet} = <strong>{round(ev, 1)}</strong>.
      </>
    ),
  }
}

const callOrFold: QuestionGenerator = (rng) => {
  const { pot, bet } = potAndBet(rng)
  const need = requiredEquity(pot, bet) * 100
  const delta = pick([-9, -6, -4, 4, 6, 9], rng)
  const eq = Math.round(need + delta)
  const call = eq > need
  return {
    id: 'm1-call-or-fold',
    prompt: (
      <>
        Pot {pot}, opponent bets {bet} on the river. You estimate that you win {eq}% of the time. Call or fold?
      </>
    ),
    answer: { kind: 'choice', options: ['Call', 'Fold'], correct: call ? 0 : 1 },
    explain: (
      <>
        You need {bet} ÷ {pot + 2 * bet} = {round(need, 1)}%. With {eq}% you are {call ? 'above' : 'below'} the price,
        so <strong>{call ? 'call' : 'fold'}</strong>. EV of calling: {round(evCall(pot, bet, eq / 100), 1)} chips.
      </>
    ),
  }
}

const bluffBreakeven: QuestionGenerator = (rng) => {
  const { pot, bet } = potAndBet(rng)
  const a = alpha(pot, bet)
  return {
    id: 'm1-bluff-breakeven',
    prompt: (
      <>
        You bluff {bet} into a pot of {pot} with a hand that never wins when called. How often must your opponent fold
        for the bluff to break even?
      </>
    ),
    answer: { kind: 'number', value: round(a * 100, 1), tolerance: 1, unit: '%' },
    explain: (
      <>
        You risk {bet} to win {pot}: {bet} ÷ ({pot} + {bet}) = <strong>{pct(a)}</strong>.
      </>
    ),
  }
}

const bluffEV: QuestionGenerator = (rng) => {
  const { pot, bet } = potAndBet(rng)
  const f = pick([30, 40, 50, 60, 70], rng)
  const ev = evBluff(pot, bet, f / 100)
  return {
    id: 'm1-bluff-ev',
    prompt: (
      <>
        You bluff {bet} into {pot} with no chance of winning if called. Your opponent folds {f}% of the time. What is
        the EV of the bluff, in chips?
      </>
    ),
    answer: { kind: 'number', value: round(ev, 1), tolerance: 0.6 },
    explain: (
      <>
        {f / 100} × {pot} − {round(1 - f / 100, 2)} × {bet} = <strong>{round(ev, 1)}</strong>.
      </>
    ),
  }
}

const DRAWS: { name: string; outs: number; why: string }[] = [
  { name: 'a flush draw', outs: 9, why: '13 cards of the suit minus the 4 you can see' },
  { name: 'an open-ended straight draw', outs: 8, why: '4 cards on each end' },
  { name: 'a gutshot straight draw', outs: 4, why: 'the 4 cards of the one missing rank' },
  { name: 'two overcards (to make a pair)', outs: 6, why: '3 remaining cards of each rank' },
  { name: 'a pocket pair (to make a set)', outs: 2, why: 'the 2 remaining cards of that rank' },
  { name: 'a flush draw with an open-ended straight draw', outs: 15, why: '9 + 8, minus the 2 cards counted twice' },
]

const namedOuts: QuestionGenerator = (rng) => {
  const d = pick(DRAWS, rng)
  const wrong = [d.outs + 1, d.outs - 1, d.outs + 3, d.outs * 2].filter((x) => x > 0 && x !== d.outs)
  return {
    id: 'm1-named-outs',
    prompt: <>How many outs does {d.name} have?</>,
    answer: choice(
      rng,
      String(d.outs),
      [...new Set(wrong)].slice(0, 3).map(String),
    ),
    explain: (
      <>
        <strong>{d.outs}</strong>: {d.why}.
      </>
    ),
  }
}

const outsToPercent: QuestionGenerator = (rng) => {
  const outs = pick([4, 6, 8, 9, 12, 15], rng)
  const twoCards = rng() < 0.5
  const p = twoCards ? hitProbability(outs, 47, 2) : hitProbability(outs, 46, 1)
  return {
    id: 'm1-outs-percent',
    prompt: twoCards ? (
      <>
        You are all-in on the flop with {outs} outs. Roughly how often do you hit by the river?
      </>
    ) : (
      <>
        You are on the turn with {outs} outs and one card to come. Roughly how often do you hit?
      </>
    ),
    answer: { kind: 'number', value: round(p * 100, 1), tolerance: twoCards ? 3 : 2, unit: '%' },
    explain: twoCards ? (
      <>
        Rule of 4: {outs} × 4 ≈ {outs * 4}%. Exactly: 1 − ({47 - outs}/47 × {46 - outs}/46) ={' '}
        <strong>{pct(p)}</strong>. The rule overshoots a little when you have many outs.
      </>
    ) : (
      <>
        Rule of 2: {outs} × 2 ≈ {outs * 2}%. Exactly: {outs} ÷ 46 = <strong>{pct(p)}</strong>.
      </>
    ),
  }
}

const impliedOdds: QuestionGenerator = (rng) => {
  const outs = pick([4, 8, 9], rng)
  const pot = pick([60, 80, 100, 120], rng)
  const bet = pick([0.75, 1], rng) * pot
  const e = outs / 46
  const need = impliedOddsNeeded(pot, bet, e)
  return {
    id: 'm1-implied-odds',
    prompt: (
      <>
        On the turn the pot is {pot} and your opponent bets {bet}. You have {outs} outs ({outs}/46 to hit) and no chance
        otherwise. How many <em>extra</em> chips must you win on the river, each time you hit, for the call to break
        even?
      </>
    ),
    answer: { kind: 'number', value: Math.round(need), tolerance: Math.max(6, need * 0.04) },
    explain: (
      <>
        Misses cost {bet} and happen {46 - outs} times for every {outs} hits, so each hit must win{' '}
        {46 - outs} × {bet} ÷ {outs} = {round(((46 - outs) * bet) / outs, 0)} in total. The pot and bet already offer{' '}
        {pot + bet}, leaving <strong>{Math.round(need)}</strong> still to come from the river.
      </>
    ),
  }
}

export const gate: QuestionGenerator[] = [
  reqEquity,
  evOfCall,
  callOrFold,
  bluffBreakeven,
  bluffEV,
  namedOuts,
  outsToPercent,
  impliedOdds,
  reqEquity,
  callOrFold,
]

export const generators = { reqEquity, evOfCall, callOrFold, bluffBreakeven, bluffEV, namedOuts, outsToPercent, impliedOdds }

export function Lesson() {
  return (
    <div className="lesson">
      <Section title="Equity">
        <p>
          Your <strong>equity</strong> is the share of the pot you would win on average if the remaining cards were dealt
          with no more betting. If you would win 30 times in 100, you have 30% equity. Ties count as half a win.
        </p>
        <p>
          Equity depends on what you are up against. <Cards cards="AhKh" size="sm" /> has about 53% against{' '}
          <Cards cards="QsJd" size="sm" /> on a flop of <Cards cards="Qh7h2c" size="sm" />, but far less against a set.
          Since you rarely know the exact hand you face, later modules replace “their hand” with “their range”.
        </p>
      </Section>

      <Section title="Expected value">
        <p>
          <strong>Expected value (EV)</strong> is the average result of a decision if you could repeat it many times.
          Good poker is choosing the highest-EV option, again and again. Folding always has an EV of zero from this
          point on: chips already in the pot are no longer yours.
        </p>
        <Formula>EV(call) = equity × (pot + bet) − (1 − equity) × bet</Formula>
        <Worked
          title="Should you call?"
          steps={[
            <>The pot is 100 and your opponent bets 50. You have 30% equity.</>,
            <>If you win, you collect the pot plus the bet: 100 + 50 = 150.</>,
            <>If you lose, you lose your call of 50.</>,
            <>
              EV = 0.30 × 150 − 0.70 × 50 = 45 − 35 = <strong>+10</strong>. Calling earns 10 chips on average, so call.
            </>,
          ]}
        />
      </Section>

      <Section title="Pot odds">
        <p>
          Setting that EV to zero gives the break-even point. The equity you need is simply your call as a share of the
          final pot:
        </p>
        <Formula>equity needed = call ÷ (pot + bet + call)</Formula>
        <Panel>
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>Bet size</th>
                  <th>¼ pot</th>
                  <th>⅓ pot</th>
                  <th>½ pot</th>
                  <th>⅔ pot</th>
                  <th>Pot</th>
                  <th>2× pot</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Equity needed</td>
                  <td>16.7%</td>
                  <td>20%</td>
                  <td>25%</td>
                  <td>28.6%</td>
                  <td>33.3%</td>
                  <td>40%</td>
                </tr>
              </tbody>
            </table>
          </div>
        </Panel>
        <p>These six numbers come up constantly. They are worth knowing by heart.</p>
        <PriceExplorer />
        <TryIt generators={[reqEquity, callOrFold, evOfCall]} />
      </Section>

      <Section title="Outs and the rule of 2 and 4">
        <p>
          When you are behind, your <strong>outs</strong> are the cards that would put you ahead. A flush draw has 9 (13
          of the suit minus the 4 you can see). To turn outs into a percentage:
        </p>
        <ul>
          <li>
            <strong>One card to come:</strong> multiply outs by 2.
          </li>
          <li>
            <strong>Two cards to come:</strong> multiply outs by 4.
          </li>
        </ul>
        <p>
          A flush draw hits about 19% of the time on the next card and 35% by the river. The rule gives 18% and 36%,
          close enough at the table.
        </p>
        <Callout kind="warn" title="Use the right number">
          <p>
            The two-card figure only applies if you are certain to see both cards, which means someone is all-in. Facing
            a flop bet with more betting to come, you are paying for one card, so use the one-card number.
          </p>
        </Callout>
        <OutsCounter />
        <TryIt generators={[namedOuts, outsToPercent]} />
      </Section>

      <Section title="The EV of a bluff">
        <p>
          A pure bluff has no equity when called, so it lives or dies on how often your opponent folds. You risk the bet
          to win the pot:
        </p>
        <Formula>EV(bluff) = fold% × pot − (1 − fold%) × bet &nbsp;&nbsp;·&nbsp;&nbsp; folds needed = bet ÷ (pot + bet)</Formula>
        <p>
          Betting 75 into 100 needs folds 42.9% of the time. A half-pot bluff needs only 33.3%. A bluff does not have to
          work most of the time to be profitable.
        </p>
        <BluffExplorer />
        <TryIt generators={[bluffBreakeven, bluffEV]} />
      </Section>

      <Section title="Implied odds">
        <p>
          Sometimes a call does not have the price right now, but you expect to win more on later streets when you hit.
          Those future winnings are <strong>implied odds</strong>. The extra you need, on each hit, is:
        </p>
        <Formula>extra needed = (1 − hit%) × call ÷ hit% − (pot + bet)</Formula>
        <Worked
          title="Is a gutshot worth a call?"
          steps={[
            <>On the turn the pot is 100 and your opponent bets 50. You have a gutshot: 4 outs from 46 unseen cards.</>,
            <>You miss 42 times for every 4 hits, losing 50 each time: 42 × 50 = 2,100 lost per 4 hits.</>,
            <>So each hit must win 2,100 ÷ 4 = 525 in total.</>,
            <>
              The pot and bet already offer 150. You need another <strong>375</strong> on the river every time you hit,
              more than three times the current pot. Usually a fold.
            </>,
          ]}
        />
        <Callout kind="warn" title="Implied odds are easy to overestimate">
          <p>
            Your opponent does not always pay you off, the card that completes your draw is often obvious, and sometimes
            you hit and still lose. Treat implied odds as a small adjustment, not a reason to call anything.
          </p>
        </Callout>
        <TryIt generators={[impliedOdds]} />
      </Section>

      <Section title="Before the quiz">
        <Misconceptions
          items={[
            {
              claim: 'A hand with 40% equity is worth 40% of the pot.',
              truth: false,
              why: 'Equity assumes no more betting. With betting still to come, a hand can earn more or less than its equity share. Module 6 is about exactly this gap.',
            },
            {
              claim: 'A bluff has to work more than half the time to make money.',
              truth: false,
              why: 'A half-pot bluff breaks even at 33% folds. Only a bet larger than the pot needs to work more than half the time.',
            },
            {
              claim: 'Facing a flop bet with a flush draw, you should compare the price to your 35% chance of hitting by the river.',
              truth: false,
              why: 'The 35% assumes you see both cards for one price. If there is betting on the turn you may have to pay again, so the one-card figure (about 19%) is the honest comparison, adjusted for implied odds.',
            },
            {
              claim: 'Calling can be correct even when you expect to lose the pot most of the time.',
              truth: true,
              why: 'Against a half-pot bet you only need to win 25% of the time. Winning often and maximising EV are different things.',
            },
          ]}
        />
        <div style={{ marginTop: 14 }}>
          <GateQuiz moduleId="m1" generators={gate} />
        </div>
      </Section>
    </div>
  )
}
