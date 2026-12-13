import { useState, type ReactNode } from 'react'
import { RANKS, SUIT_SYMBOLS, parseCards, pick } from '../../poker/cards'
import { evBluff, requiredEquity, wilson } from '../../poker/math'
import { BLUFF_FACTORS, type ExploitCase, type ExploitSummary } from '../../postflop/exploit'
import type { RiverStudy } from '../../postflop/riverStudy'
import { Link } from '../../lib/router'
import { GateQuiz, Misconceptions, TryIt } from '../../quiz/Quizzes'
import { choice, type QuestionGenerator } from '../../quiz/types'
import { Segmented, Slider } from '../../ui/controls'
import { Callout, Formula, Panel, Section, Worked } from '../../ui/lesson'
import exploitJson from '../data/exploit-summary.json'
import riverJson from '../data/river-summary.json'

// Numbers come from river solves run with the site's WebAssembly solver: the button barrels flop,
// turn and river against the big blind, and its bluffs are then scaled up and down to find the big
// blind's best response (src/study/data/exploit-summary.json, built by src/postflop/exploit.test.ts).

const X = exploitJson as unknown as ExploitSummary
const R = riverJson as unknown as RiverStudy
const p0 = (x: number) => `${Math.round(x * 100)}%`
const bb = (x: number) => `${x >= 0 ? '' : '−'}${Math.abs(x).toFixed(1)}bb`
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
const F = (k: number) => BLUFF_FACTORS.indexOf(k as (typeof BLUFF_FACTORS)[number])
const FACTOR_LABEL: Record<number, string> = { 0: 'Never', 0.25: '¼', 0.5: '½', 0.75: '¾', 1: 'Solver', 1.5: '1.5×', 2: '2×', 3: '3×' }

const boardText = (c: ExploitCase) =>
  [c.flop, c.turn, c.river]
    .map((s) =>
      parseCards(s)
        .map((card) => RANKS[card >> 2] + SUIT_SYMBOLS[card & 3])
        .join(''),
    )
    .join(' · ')

/** Pooled over the solved rivers. */
const pooled = {
  call: (k: number) => mean(X.cases.map((c) => c.brCall[F(k)])),
  gain: (k: number) => mean(X.cases.map((c) => c.brEv[F(k)] - c.gtoEv[F(k)])),
  /** Lost by using the best response to `assumed` when the button really plays `real`. */
  wrong: (assumed: number, real: number) => mean(X.cases.map((c) => c.brEv[F(real)] - c.cross[F(assumed)][F(real)])),
  gtoCall: mean(X.cases.map((c) => c.gtoCall)),
  bluffs: mean(X.cases.map((c) => c.bluffShare[F(1)])),
}
const barrel = R.cases.filter((c) => c.line === 'barrel')
const riverFold = mean(barrel.map((c) => c.bbFold))
const riverMdf = mean(barrel.map((c) => c.mdf))

// ---------- Widgets ----------

function ExploitExplorer() {
  const [ci, setCi] = useState(0)
  const [k, setK] = useState(0.5)
  const c = X.cases[ci]
  const i = F(k)
  const gain = c.brEv[i] - c.gtoEv[i]
  return (
    <Panel title="Best response to the button’s bluffing" tag={<span className="tag">{X.cases.length} rivers solved for this module</span>}>
      <div className="stack">
        <label className="stack small" style={{ gap: 2 }}>
          <span className="muted">Board (flop · turn · river). The button bet all three streets; the big blind checks the river and faces a 75% bet.</span>
          <select className="field" style={{ width: 'auto', maxWidth: '100%' }} value={ci} onChange={(e) => setCi(Number(e.target.value))}>
            {X.cases.map((x, j) => (
              <option key={j} value={j}>
                {boardText(x)}
              </option>
            ))}
          </select>
        </label>
        <div>
          <div className="muted small" style={{ marginBottom: 4 }}>
            How often the button bluffs, compared with the solver
          </div>
          <Segmented label="Bluff factor" value={k} onChange={setK} options={BLUFF_FACTORS.map((f) => ({ value: f, label: FACTOR_LABEL[f] }))} />
        </div>
        <div className="table-scroll">
          <table className="data">
            <tbody>
              <tr>
                <td>Bluffs in the button’s betting range</td>
                <td className="num">
                  <strong>{p0(c.bluffShare[i])}</strong> <span className="muted small">(solver {p0(c.bluffShare[F(1)])})</span>
                </td>
              </tr>
              <tr>
                <td>Big blind calls: solver’s strategy → best response</td>
                <td className="num">
                  {p0(c.gtoCall)} → <strong>{p0(c.brCall[i])}</strong>
                </td>
              </tr>
              <tr>
                <td>Big blind’s EV facing the bet: solver’s strategy → best response</td>
                <td className="num">
                  {bb(c.gtoEv[i])} → <strong>{bb(c.brEv[i])}</strong>
                </td>
              </tr>
              <tr>
                <td>Extra won by exploiting, each time</td>
                <td className="num">
                  <strong>{bb(gain)}</strong> <span className="muted small">({p0(gain / c.potBb)} of the pot)</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div>
          <div className="muted small" style={{ marginBottom: 4 }}>
            Best-response calling frequency at each bluff factor
          </div>
          <div className="col-chart" role="img" aria-label="Best response calling frequency by bluff factor">
            {BLUFF_FACTORS.map((f, j) => (
              <div key={f} className="col" title={`${FACTOR_LABEL[f]}: calls ${p0(c.brCall[j])}`}>
                <span className="faint">{p0(c.brCall[j])}</span>
                <i style={{ height: `${c.brCall[j] * 80}%`, opacity: f === k ? 1 : 0.4 }} />
                <span className={f === k ? '' : 'muted'}>{FACTOR_LABEL[f]}</span>
              </div>
            ))}
          </div>
        </div>
        <p className="muted small" style={{ margin: 0 }}>
          EV is measured from the moment the big blind faces the bet, folding = 0, over its whole checking range. Call or raise in the
          solution is counted as a call. More bluffs than the solver’s are taken from the air the button checks back, so the share stops
          growing once it bets all of it.
        </p>
      </div>
    </Panel>
  )
}

function CostTable() {
  const ks = [0.5, 1, 2]
  return (
    <Panel title="The cost of being wrong" tag={<span className="tag">Averaged over the rivers</span>}>
      <div className="table-scroll">
        <table className="data">
          <thead>
            <tr>
              <th>You play the best response to…</th>
              {ks.map((r) => (
                <th key={r}>The button really bluffs {FACTOR_LABEL[r] === 'Solver' ? 'like the solver' : FACTOR_LABEL[r]}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ks.map((a) => (
              <tr key={a}>
                <td>{a === 1 ? 'the solver (balanced)' : `${FACTOR_LABEL[a]} the solver’s bluffs`}</td>
                {ks.map((r) => {
                  const loss = pooled.wrong(a, r)
                  return (
                    <td key={r} className="num">
                      {a === r ? <strong>best</strong> : `−${loss.toFixed(2)}bb`}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small" style={{ marginBottom: 0 }}>
        Each cell is what you give up, compared with the best response to what the button really does. The pot is {X.cases[0].potBb}bb and the
        bet {X.cases[0].betBb}bb.
      </p>
    </Panel>
  )
}

function SampleSize() {
  const [n, setN] = useState(20)
  const [k, setK] = useState(13)
  const kk = Math.min(k, n)
  const [lo, hi] = wilson(kk, n)
  const base = riverMdf
  const verdict = lo > 1 - base ? 'folds too much' : hi < 1 - base ? 'folds too little' : 'could still be playing about right'
  return (
    <Panel title="How sure are you?" tag={<span className="tag">Interactive</span>}>
      <div className="stack">
        <Slider label="Times you saw them face a river bet" value={n} min={5} max={300} step={5} onChange={setN} />
        <Slider label="Times they folded" value={kk} min={0} max={n} onChange={setK} />
        <p style={{ margin: 0 }}>
          They folded <strong>{p0(kk / n)}</strong>. The true frequency is probably (95%) between <strong>{p0(lo)}</strong> and{' '}
          <strong>{p0(hi)}</strong>. Against a 75% bet the balanced fold rate is about {p0(1 - base)}, so on this evidence they{' '}
          <strong>{verdict}</strong>.
        </p>
      </div>
    </Panel>
  )
}

// ---------- Question generators ----------

interface Leak {
  leak: string
  right: string
  wrong: string[]
  why: string
}
const LEAKS: Leak[] = [
  {
    leak: 'rarely bluffs the river',
    right: 'Fold more of your bluff-catchers',
    wrong: ['Call more of your bluff-catchers', 'Bluff them more often'],
    why: 'Their river bets are mostly value, so a hand that only beats bluffs loses money by calling.',
  },
  {
    leak: 'bluffs the river too often',
    right: 'Call more of your bluff-catchers',
    wrong: ['Fold more of your bluff-catchers', 'Value bet thinner'],
    why: 'Bluff-catchers win more often than the price requires, so calling with all of them earns more.',
  },
  {
    leak: 'folds too often to bets',
    right: 'Bluff more, with hands that have no showdown value',
    wrong: ['Value bet thinner', 'Call their bets more often'],
    why: 'Every bluff wins the pot more often than the break-even rate, so bets with air become profitable.',
  },
  {
    leak: 'calls too often and rarely folds',
    right: 'Value bet thinner and bluff less',
    wrong: ['Bluff more often', 'Check your strong hands to trap them'],
    why: 'Medium hands get paid by worse, and bluffs rarely work, so shift your bets toward value.',
  },
  {
    leak: 'only raises with very strong hands',
    right: 'Fold your medium hands to their raises',
    wrong: ['Call their raises more often', 'Re-raise as a bluff more often'],
    why: 'Their raising range is all value, so hands that only beat bluffs should fold to a raise.',
  },
]

const dirQ: QuestionGenerator = (rng) => {
  const l = pick(LEAKS, rng)
  return {
    id: 'm13-direction',
    prompt: <>An opponent {l.leak}. What is the right adjustment?</>,
    answer: choice(rng, l.right, l.wrong),
    explain: (
      <>
        <strong>{l.right}.</strong> {l.why}
      </>
    ),
  }
}

const catchQ: QuestionGenerator = (rng) => {
  const pot = pick([10, 20, 30], rng)
  const frac = pick([0.5, 0.75, 1], rng)
  const bet = pot * frac
  const bluffs = pick([0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4], rng)
  const need = requiredEquity(pot, bet)
  const call = bluffs > need
  return {
    id: 'm13-catch',
    prompt: (
      <>
        On the river your opponent bets {bet}bb into {pot}bb. From what you have seen, about {p0(bluffs)} of their bets here are bluffs. You hold a pure
        bluff-catcher: it beats every bluff and loses to every value bet. Should you call?
      </>
    ),
    answer: { kind: 'boolean', correct: call },
    explain: (
      <>
        Calling needs {bet} ÷ ({pot} + {2 * bet}) = <strong>{p0(need)}</strong> equity, and a pure bluff-catcher’s equity is the bluff share,{' '}
        {p0(bluffs)}. {call ? 'That is more, so call.' : 'That is less, so fold.'} The balanced bluff share for this size is exactly {p0(need)}.
      </>
    ),
  }
}

const bluffQ: QuestionGenerator = (rng) => {
  const pot = pick([10, 12, 20], rng)
  const bet = pot * pick([0.5, 0.75, 1], rng)
  const fold = pick([0.4, 0.5, 0.6, 0.7], rng)
  const ev = Math.round(evBluff(pot, bet, fold) * 100) / 100
  return {
    id: 'm13-bluff',
    prompt: (
      <>
        Your opponent folds {p0(fold)} of the time to a {bet}bb bet into {pot}bb. What does a bluff with no chance of winning at showdown
        earn on average, in big blinds?
      </>
    ),
    answer: { kind: 'number', value: ev, tolerance: 0.1, unit: 'bb' },
    explain: (
      <>
        EV = fold × pot − call × bet = {fold} × {pot} − {Math.round((1 - fold) * 100) / 100} × {bet} = <strong>{ev}bb</strong>. It breaks even at a
        fold rate of {bet} ÷ ({pot} + {bet}) = {p0(bet / (pot + bet))}.
      </>
    ),
  }
}

const dataQ: QuestionGenerator = (rng) => {
  const k = pick([0.5, 2], rng)
  const br = pooled.call(k)
  const alt = k < 1 ? [pooled.gtoCall, Math.min(0.95, pooled.gtoCall + 0.3)] : [pooled.gtoCall - 0.3, pooled.call(0.5)]
  return {
    id: 'm13-data',
    prompt: (
      <>
        The button barrels three streets and bets 75% of the pot on the river. In the solution the big blind calls about {p0(pooled.gtoCall)} of
        its checking range. If the button bluffed {k < 1 ? 'half as often' : 'twice as often'} as the solver, about how often should the big
        blind call?
      </>
    ),
    answer: choice(rng, p0(br), alt.map(p0)),
    explain: (
      <>
        About <strong>{p0(br)}</strong>. {k < 1 ? 'With fewer bluffs, bluff-catchers lose money, and only hands that beat some value bets still call.' : 'With more bluffs, nearly every bluff-catcher becomes a profitable call.'}{' '}
        Small changes in the button’s bluffing move the best response a long way.
      </>
    ),
  }
}

const sampleQ: QuestionGenerator = (rng) => {
  const n = pick([10, 20, 50, 200], rng)
  const rate = pick([0.6, 0.65, 0.7], rng)
  const k = Math.round(n * rate)
  const [lo, hi] = wilson(k, n)
  const sure = lo > 0.5
  return {
    id: 'm13-sample',
    prompt: (
      <>
        A player folded to {k} of {n} c-bets ({p0(k / n)}). Is that enough evidence, at 95% confidence, that they fold more than half the time?
      </>
    ),
    answer: { kind: 'boolean', correct: sure },
    explain: (
      <>
        The 95% interval for {k} out of {n} is {p0(lo)} to {p0(hi)}. {sure ? 'All of it is above 50%, so yes.' : 'It still includes 50%, so not yet: a balanced player could produce this sample.'}
      </>
    ),
  }
}

export const gate: QuestionGenerator[] = [dirQ, catchQ, bluffQ, dataQ, sampleQ, dirQ, catchQ, sampleQ, bluffQ, dirQ]
export const generators = { dirQ, catchQ, bluffQ, dataQ, sampleQ }

// ---------- Lesson ----------

function Num({ children }: { children: ReactNode }) {
  return <strong className="num">{children}</strong>
}

export function Lesson() {
  const half = { call: pooled.call(0.5), gain: pooled.gain(0.5), wrong: pooled.wrong(0.5, 1) }
  const three4 = { call: pooled.call(0.75), gain: pooled.gain(0.75), wrong: pooled.wrong(0.75, 1) }
  const two = { call: pooled.call(2), gain: pooled.gain(2), wrong: pooled.wrong(2, 1) }
  const pot = X.cases[0].potBb
  return (
    <div className="lesson">
      <Section title="Why deviate from GTO">
        <p>
          A GTO strategy is the one that cannot be exploited: whatever the opponent does, it does at least as well as against a perfect
          opponent. That is a floor, not a ceiling. Against a player who makes mistakes, the strategy that wins the most is the{' '}
          <strong>best response</strong> to their actual play, which is usually not GTO.
        </p>
        <p>Exploiting has three steps, and this module takes them in order:</p>
        <ol>
          <li>
            <strong>Diagnose</strong> the leak: which frequency is off, compared with the solution.
          </li>
          <li>
            <strong>Pick the direction</strong>: which of your own frequencies to move, and which way.
          </li>
          <li>
            <strong>Decide how far</strong>: how much to move, given how sure you are and what it costs if you are wrong.
          </li>
        </ol>
        <Callout kind="key" title="The trade">
          <p>
            Exploiting earns more against the player you are exploiting, and gives up the safety of GTO: a counter-adjustment can make you
            the one being exploited.
          </p>
        </Callout>
      </Section>

      <Section title="Diagnose the leak">
        <p>
          A leak is a frequency that differs from the solution. You need a baseline, and the earlier modules give you most of them:
        </p>
        <ul>
          <li>
            <strong>Folding to bets:</strong> the minimum defence frequency (Module 5) for a 75% bet is {p0(riverMdf)}. In the solved river
            spots the big blind folds about <Num>{p0(riverFold)}</Num> to the button’s third barrel, close to the{' '}
            {p0(1 - riverMdf)} the formula allows.
          </li>
          <li>
            <strong>Bluffing:</strong> a balanced river bet of 75% is about {p0(requiredEquity(1, 0.75))} bluffs. In these rivers the button’s
            betting range is <Num>{p0(pooled.bluffs)}</Num> bluffs.
          </li>
          <li>
            <strong>C-betting and defending:</strong> Module 8 has the solver’s c-bet rates by board, Module 7 the preflop ranges.
          </li>
        </ul>
        <p>
          Real opponents’ leaks are usually simple: they bluff too little in big pots, call too much with medium hands, or fold too much
          to aggression. Compare what you see with the baseline before you decide anything.
        </p>
      </Section>

      <Section title="Pick the direction">
        <p>Each leak points to one adjustment. Work it out from the opponent’s mistake, not from your own hand:</p>
        <Panel>
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>The opponent…</th>
                  <th>You…</th>
                </tr>
              </thead>
              <tbody>
                {LEAKS.map((l) => (
                  <tr key={l.leak}>
                    <td>{l.leak}</td>
                    <td>{l.right.toLowerCase()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        <Formula>Call if bluff share &gt; bet ÷ (pot + 2 × bet)</Formula>
        <p className="small muted">For a pure bluff-catcher: a hand that beats every bluff and loses to every value bet.</p>
        <TryIt generators={[dirQ, catchQ, bluffQ]} />
      </Section>

      <Section title="How far: a river under the microscope">
        <p>
          To see how strongly a best response reacts, take real river spots and change only how often the button bluffs. The big blind’s
          best response then calls exactly the hands that beat the button’s new betting range often enough.
        </p>
        <ExploitExplorer />
        <ul>
          <li>
            <strong>Small leaks, big swings.</strong> If the button bluffs a quarter less than the solver, the best response calls only{' '}
            <Num>{p0(three4.call)}</Num> instead of {p0(pooled.gtoCall)}: almost every bluff-catcher becomes a fold. At half the bluffs it calls{' '}
            {p0(half.call)}.
          </li>
          <li>
            <strong>Indifference breaks.</strong> In the solution the big blind’s bluff-catchers break even, which is why a balanced button
            makes calling and folding worth the same. Push the bluff share either way and they stop breaking even, so the best response
            jumps to calling or folding nearly all of them.
          </li>
          <li>
            <strong>Under-bluffing is worth more to punish.</strong> Against half the bluffs, exploiting earns <Num>{bb(half.gain)}</Num> each
            time ({p0(half.gain / pot)} of the pot); against twice the bluffs, {bb(two.gain)}. The solution already calls with a lot, so
            there is less to add.
          </li>
        </ul>
        <TryIt generators={[dataQ]} />
      </Section>

      <Section title="The cost of being wrong">
        <p>
          The same jump that makes exploits profitable makes them risky. If you fold all your bluff-catchers and the button was balanced
          after all, you lose what those calls were worth.
        </p>
        <CostTable />
        <ul>
          <li>
            Treating a balanced button as if it bluffs half as often costs <Num>{half.wrong.toFixed(2)}bb</Num> a time; exploiting a real
            half-bluffer earns {half.gain.toFixed(2)}bb. The bet is good if you are right more than about{' '}
            {p0(half.wrong / (half.wrong + half.gain))} of the time.
          </li>
          <li>
            Assuming twice the bluffs when the button is balanced costs {two.wrong.toFixed(2)}bb: calling too much near the indifference point is
            cheap, because those calls were close to break-even anyway.
          </li>
          <li>Guessing badly in the other direction is expensive: the far corners of the table cost several big blinds.</li>
        </ul>
        <p>How sure you are depends on how many times you have seen the spot, and small samples prove less than they seem to:</p>
        <SampleSize />
        <Callout kind="key" title="How far to go">
          <p>
            Move as far as your evidence supports. With a few hands, make small changes in spots where being wrong is cheap. With a large,
            clear sample, move all the way to the best response, and watch for the opponent adjusting back.
          </p>
        </Callout>
        <TryIt generators={[sampleQ]} />
      </Section>

      <Section title="Modelling an opponent">
        <p>
          Solvers can <strong>node-lock</strong>: fix one player’s strategy at a point in the tree and solve for the other player’s best
          response. This site’s solver doesn’t lock nodes, but you can model the most common leak, ranges that are too wide or too narrow,
          directly.
        </p>
        <Worked
          title="A big blind who defends too wide"
          steps={[
            <>
              Open <Link to="/solver/build">Build a spot</Link> and start from “BTN opens, BB calls”.
            </>,
            <>Paint extra weak hands into the big blind’s range (for example, more offsuit hands), keep the button’s range as it is.</>,
            <>Solve a turn, and compare the button’s betting frequency and sizes with the library’s spot: wider, weaker defence gets bet into more.</>,
          ]}
        />
        <p>Because both players adjust in the solve, this shows the solver’s answer to a weaker range, not a full exploit of a fixed strategy.</p>
      </Section>

      <Section title="Before the quiz">
        <Misconceptions
          items={[
            {
              claim: 'GTO is always the most profitable strategy.',
              truth: false,
              why: `Against a button that bluffs half as often, the best response wins ${bb(half.gain)} more each time in these rivers.`,
            },
            {
              claim: 'A small leak only needs a small adjustment.',
              truth: false,
              why: `A quarter fewer bluffs moves the best response from calling ${p0(pooled.gtoCall)} to calling ${p0(three4.call)}.`,
            },
            {
              claim: 'Avoiding a player who folds a lot is the way to exploit them.',
              truth: false,
              why: 'Exploit the leak they have: a player who folds too much should be bluffed more, not avoided.',
            },
            {
              claim: 'Ten hands are enough to label a player.',
              truth: false,
              why: `Six folds in ten is consistent with a true rate anywhere from ${p0(wilson(6, 10)[0])} to ${p0(wilson(6, 10)[1])}.`,
            },
          ]}
        />
        <div style={{ marginTop: 14 }}>
          <GateQuiz moduleId="m13" generators={gate} />
        </div>
      </Section>
    </div>
  )
}
