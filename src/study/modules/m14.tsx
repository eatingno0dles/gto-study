import { useMemo, useState, type ReactNode } from 'react'
import { pick } from '../../poker/cards'
import { icm, icmRequiredEquity } from '../../poker/icm'
import { decodeEquity, decodeFreq, equityVsRange, type PushFoldSummary } from '../../poker/pushfold'
import { HAND_CLASSES, combosInClass } from '../../poker/range'
import { GateQuiz, Misconceptions, TryIt } from '../../quiz/Quizzes'
import { choice, type QuestionGenerator } from '../../quiz/types'
import { Segmented, Slider } from '../../ui/controls'
import { Callout, Formula, Panel, Section, Worked } from '../../ui/lesson'
import { RangeGrid } from '../../ui/RangeGrid'
import pfJson from '../data/pushfold-summary.json'

// Push/fold ranges are solved for this module from a preflop all-in equity table (Monte Carlo,
// src/study/data/pushfold-summary.json, built by src/poker/pushfold.test.ts). ICM is computed in
// the browser (src/poker/icm.ts).

const PF = pfJson as unknown as PushFoldSummary
const p0 = (x: number) => `${Math.round(x * 100)}%`
const p1 = (x: number) => `${(x * 100).toFixed(1)}%`
const STACKS = PF.stacks.map((s) => s.bb)
const share = (f: ArrayLike<number>) => HAND_CLASSES.reduce((a, h) => a + f[h.index] * combosInClass(h.kind), 0) / 1326
const stackAt = (bb: number) => PF.stacks.find((s) => s.bb === bb)!
const pushAt = (bb: number) => decodeFreq(stackAt(bb).push)
const callAt = (bb: number) => decodeFreq(stackAt(bb).call)
let eqCache: Float32Array | null = null
const EQ = () => (eqCache ??= decodeEquity(PF.equity))

const PAYOUTS = [50, 30, 20]

// ---------- The bubble: four left, three paid ----------

interface Bubble {
  label: string
  /** Stacks in bb before the blinds: you (big blind), the shover (small blind), then the other two. */
  stacks: [number, number, number, number]
}
const BUBBLES: Bubble[] = [
  { label: 'Equal stacks', stacks: [15, 15, 15, 15] },
  { label: 'A short stack is about to bust', stacks: [15, 15, 26, 4] },
  { label: 'The shover covers you', stacks: [12, 30, 12, 6] },
  { label: 'You cover the shover', stacks: [30, 12, 12, 6] },
]

/** Calling a shove on the bubble: what each outcome does to the stacks, and the equity needed in chips and in prize money. */
function bubbleMath(b: Bubble) {
  const [you, opp, a, c] = b.stacks
  const e = Math.min(you, opp)
  const fold: number[] = [you - 1, opp + 1, a, c]
  const win: number[] = [you + e, opp - e, a, c]
  const lose: number[] = [you - e, opp + e, a, c]
  const chip = (e - 1) / (2 * e)
  const prize = icmRequiredEquity(0, { win, lose, fold }, PAYOUTS)
  return { e, fold, win, lose, chip, prize }
}

/** Hands the big blind calls with against the small blind's chip-EV shoving range at `e` bb, needing `need` equity. */
function callingRange(e: number, need: number): number[] {
  const nearest = STACKS.reduce((best, s) => (Math.abs(s - e) < Math.abs(best - e) ? s : best), STACKS[0])
  const push = pushAt(nearest)
  return HAND_CLASSES.map((h) => (equityVsRange(h.index, push, EQ()) >= need ? 1 : 0))
}

// ---------- Widgets ----------

function IcmCalculator() {
  const [stacks, setStacks] = useState([5000, 3000, 1500, 500])
  const total = stacks.reduce((a, b) => a + b, 0)
  const eq = icm(stacks, PAYOUTS)
  const pool = PAYOUTS.reduce((a, b) => a + b, 0)
  return (
    <Panel title="ICM calculator" tag={<span className="tag">Paid 50 / 30 / 20</span>}>
      <div className="table-scroll">
        <table className="data">
          <thead>
            <tr>
              <th>Player</th>
              <th>Chips</th>
              <th>Share of chips</th>
              <th>Share of the prizes</th>
            </tr>
          </thead>
          <tbody>
            {stacks.map((s, i) => (
              <tr key={i}>
                <td>{String.fromCharCode(65 + i)}</td>
                <td>
                  <input
                    className="field"
                    style={{ width: 90 }}
                    inputMode="numeric"
                    value={s}
                    aria-label={`Player ${String.fromCharCode(65 + i)} chips`}
                    onChange={(e) => {
                      const v = Math.max(0, Math.min(1e7, Math.round(Number(e.target.value) || 0)))
                      setStacks(stacks.map((x, j) => (j === i ? v : x)))
                    }}
                  />
                </td>
                <td className="num">{total ? p1(s / total) : '–'}</td>
                <td className="num">
                  <strong>{total ? p1(eq[i] / pool) : '–'}</strong>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small" style={{ marginBottom: 0 }}>
        The chip leader’s prize share is below its chip share and the short stack’s is above it: chips you add are worth less than
        chips you already have.
      </p>
    </Panel>
  )
}

function BubbleCall() {
  const [bi, setBi] = useState(1)
  const b = BUBBLES[bi]
  const m = bubbleMath(b)
  const chipRange = useMemo(() => callingRange(m.e, m.chip), [m.e, m.chip])
  const prizeRange = useMemo(() => callingRange(m.e, m.prize), [m.e, m.prize])
  const names = ['You (BB)', 'Shover (SB)', 'C', 'D']
  return (
    <Panel title="Calling a shove on the bubble" tag={<span className="tag">Four left, three paid</span>}>
      <div className="stack">
        <select className="field" style={{ width: 'auto', maxWidth: '100%' }} value={bi} onChange={(e) => setBi(Number(e.target.value))} aria-label="Situation">
          {BUBBLES.map((x, i) => (
            <option key={i} value={i}>
              {x.label}
            </option>
          ))}
        </select>
        <p className="small" style={{ margin: 0 }}>
          Stacks (bb): {b.stacks.map((s, i) => `${names[i]} ${s}`).join(' · ')}. The small blind shoves; you are in the big blind with{' '}
          {m.e}bb at risk.
        </p>
        <div className="table-scroll">
          <table className="data">
            <tbody>
              <tr>
                <td>Equity needed to call, counting chips</td>
                <td className="num">
                  <strong>{p1(m.chip)}</strong>
                </td>
              </tr>
              <tr>
                <td>Equity needed to call, counting prize money (ICM)</td>
                <td className="num">
                  <strong>{p1(m.prize)}</strong>
                </td>
              </tr>
              <tr>
                <td>Hands that call the shover’s range: chips → prize money</td>
                <td className="num">
                  {p0(share(chipRange))} → <strong>{p0(share(prizeRange))}</strong>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div className="grid-2">
          <div className="stack" style={{ gap: 4 }}>
            <span className="small muted">Calls counting chips</span>
            <RangeGrid range={Float32Array.from(chipRange)} mini label="Calling range counting chips" />
          </div>
          <div className="stack" style={{ gap: 4 }}>
            <span className="small muted">Calls counting prize money</span>
            <RangeGrid range={Float32Array.from(prizeRange)} mini label="Calling range counting prize money" />
          </div>
        </div>
        <p className="muted small" style={{ margin: 0 }}>
          The shover uses the heads-up push/fold range for {m.e}bb. Blinds 0.5/1, no antes; the other players’ blinds are left out.
        </p>
      </div>
    </Panel>
  )
}

function PushFoldChart() {
  const [bb, setBb] = useState(10)
  const [side, setSide] = useState<'push' | 'call'>('push')
  const f = side === 'push' ? pushAt(bb) : callAt(bb)
  const i = STACKS.indexOf(bb)
  return (
    <Panel title="Heads-up push/fold" tag={<span className="tag">Solved for this module</span>}>
      <div className="stack">
        <Segmented
          value={side}
          onChange={setSide}
          options={[
            { value: 'push', label: 'Small blind shoves' },
            { value: 'call', label: 'Big blind calls' },
          ]}
        />
        <Slider label="Effective stack" value={i} min={0} max={STACKS.length - 1} format={(v) => `${STACKS[v]}bb`} onChange={(v) => setBb(STACKS[v])} />
        <div className="grid-2" style={{ alignItems: 'start' }}>
          <RangeGrid range={Float32Array.from(f)} label={side === 'push' ? `Shoving range at ${bb}bb` : `Calling range at ${bb}bb`} />
          <div className="stack" style={{ gap: 8 }}>
            <p style={{ margin: 0 }}>
              At <strong>{bb}bb</strong> the small blind shoves <strong>{p0(share(pushAt(bb)))}</strong> of hands and the big blind calls{' '}
              <strong>{p0(share(callAt(bb)))}</strong>.
            </p>
            <p className="muted small" style={{ margin: 0 }}>
              The small blind either shoves or folds; the big blind calls or folds. Each range is the best response to the other, counting
              chips. Shallower stacks shove and call wider: there is less to lose and the blinds are a bigger share of the stack.
            </p>
          </div>
        </div>
      </div>
    </Panel>
  )
}

// ---------- Question generators ----------

const icmQ: QuestionGenerator = (rng) => {
  const sets = [
    [50, 30, 20],
    [60, 25, 15],
    [40, 40, 20],
    [70, 20, 10],
  ]
  const stacks = pick(sets, rng)
  const who = pick([0, 1, 2], rng)
  const pay = [65, 35]
  const v = Math.round(icm(stacks, pay)[who] * 10) / 10
  const T = stacks.reduce((a, b) => a + b, 0)
  return {
    id: 'm14-icm',
    prompt: (
      <>
        Three players are left with {stacks.join(', ')} thousand chips; first pays 65, second 35, third nothing. What is the{' '}
        {['first', 'second', 'third'][who]} player’s prize equity under ICM? (To one decimal.)
      </>
    ),
    answer: { kind: 'number', value: v, tolerance: 0.6 },
    explain: (
      <>
        First place: {stacks[who]}/{T} × 65. Second place: for each other player j winning first, ({stacks.filter((_, j) => j !== who).map((s) => `${s}/${T}`).join(' or ')}) ×{' '}
        {stacks[who]}/({T} − that player’s stack) × 35. Adding up gives <strong>{v}</strong>, against a chip share of {p1(stacks[who] / T)}{' '}
        of 100.
      </>
    ),
  }
}

const riskQ: QuestionGenerator = (rng) => {
  const lose = pick([8, 10, 12, 15], rng)
  const win = pick([4, 5, 6, 8], rng)
  const need = Math.round((lose / (lose + win)) * 1000) / 10
  return {
    id: 'm14-risk',
    prompt: (
      <>
        Calling an all-in on the bubble, you would lose {lose}% of the prize pool in prize equity if you lose and gain {win}% if you win (folding
        changes nothing). What equity do you need to call, in percent?
      </>
    ),
    answer: { kind: 'number', value: need, tolerance: 1, unit: '%' },
    explain: (
      <>
        Break even when equity × {win} = (1 − equity) × {lose}, so equity = {lose} ÷ ({lose} + {win}) = <strong>{need}%</strong>. Counting chips, a
        call for the whole stack needs close to 50%.
      </>
    ),
  }
}

/** Hands with a clear answer (never mixed) at a stack, so a yes/no question is fair. */
function clearHand(rng: () => number, freqs: number[]): { h: (typeof HAND_CLASSES)[number]; yes: boolean } {
  for (let t = 0; t < 200; t++) {
    const h = pick(HAND_CLASSES, rng)
    const f = freqs[h.index]
    if (f === 0 || f === 1) return { h, yes: f === 1 }
  }
  return { h: HAND_CLASSES[0], yes: freqs[0] === 1 }
}

const pushQ: QuestionGenerator = (rng) => {
  const bb = pick([5, 8, 10, 12, 15, 20], rng)
  const { h, yes } = clearHand(rng, pushAt(bb))
  return {
    id: 'm14-push',
    prompt: (
      <>
        Heads-up push/fold at {bb}bb (no antes). Does the small blind shove <strong>{h.name}</strong>?
      </>
    ),
    answer: { kind: 'boolean', correct: yes },
    explain: (
      <>
        {yes ? 'Yes' : 'No'}: at {bb}bb the small blind shoves {p0(share(pushAt(bb)))} of hands{yes ? ', and ' : ', and '}
        {h.name} is {yes ? 'inside' : 'outside'} that range.
      </>
    ),
  }
}

const callQ: QuestionGenerator = (rng) => {
  const bb = pick([5, 8, 10, 12, 15, 20], rng)
  const { h, yes } = clearHand(rng, callAt(bb))
  return {
    id: 'm14-call',
    prompt: (
      <>
        Heads-up push/fold at {bb}bb (no antes), counting chips. The small blind shoves. Does the big blind call with <strong>{h.name}</strong>?
      </>
    ),
    answer: { kind: 'boolean', correct: yes },
    explain: (
      <>
        {yes ? 'Yes' : 'No'}: the big blind calls {p0(share(callAt(bb)))} of hands at {bb}bb. It only needs (S − 1) ÷ 2S ={' '}
        {p1((bb - 1) / (2 * bb))} equity, because 1bb is already in.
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
    q: 'On the bubble, whose calls does ICM tighten the most?',
    right: 'Medium stacks facing a shove from a player who covers them',
    wrong: ['The chip leader’s', 'The shortest stack’s'],
    why: 'They have the most prize equity to lose by busting, and a short stack is about to bust anyway.',
  },
  {
    q: 'Why is push/fold close to optimal at very short stacks?',
    right: 'A raise commits so much of the stack that folding to a shove is no longer an option',
    wrong: ['Postflop play is not allowed below 15bb', 'Shoving always has fold equity of 100%'],
    why: 'Opening for a smaller amount leaves too little behind to play postflop, so shoving loses little and denies the opponent the chance to see a flop cheaply.',
  },
  {
    q: 'What does ICM assume?',
    right: 'Each player’s chance of finishing in each place depends only on the chip stacks',
    wrong: ['Better players always win', 'Every player has the same chance of winning'],
    why: 'It ignores skill, position and the blinds: a useful model, but only a model.',
  },
  {
    q: 'Why does the chip leader shove so often on the bubble?',
    right: 'The others risk more prize equity by calling than the leader does by shoving',
    wrong: ['The leader always has the best hand', 'Chips are worth more to the leader'],
    why: 'Calls need far more equity than in a cash game, so the leader’s shoves win the blinds very often.',
  },
]
const conceptQ: QuestionGenerator = (rng) => {
  const c = pick(CONCEPTS, rng)
  return {
    id: 'm14-concept',
    prompt: <>{c.q}</>,
    answer: choice(rng, c.right, c.wrong),
    explain: (
      <>
        <strong>{c.right}.</strong> {c.why}
      </>
    ),
  }
}

export const gate: QuestionGenerator[] = [icmQ, riskQ, pushQ, callQ, conceptQ, riskQ, pushQ, callQ, conceptQ, icmQ]
export const generators = { icmQ, riskQ, pushQ, callQ, conceptQ }

// ---------- Lesson ----------

function Num({ children }: { children: ReactNode }) {
  return <strong className="num">{children}</strong>
}

export function Lesson() {
  const short = bubbleMath(BUBBLES[1])
  const equal = bubbleMath(BUBBLES[0])
  const s10 = { push: share(pushAt(10)), call: share(callAt(10)) }
  const s20 = { push: share(pushAt(20)), call: share(callAt(20)) }
  const s5 = { push: share(pushAt(5)), call: share(callAt(5)) }
  const eqDouble = icm([20, 10, 10, 10], PAYOUTS)[0]
  const eqBase = icm([10, 10, 10, 10], PAYOUTS)[0]
  return (
    <div className="lesson">
      <Section title="Chips are not money">
        <p>
          In a cash game a chip is worth its face value: win 10bb and you are 10bb richer. In a tournament you are paid by finishing place,
          not by chips. Once players get paid, chips stop being worth their face value.
        </p>
        <p>
          With four players left and three paid (50%, 30%, 20% of the pool), four equal stacks are each worth 25% of the pool. Double one
          stack by busting a player, and its owner’s share rises to <Num>{p1(eqDouble / 100)}</Num>, not 50%: the chips doubled but the
          prize equity went up by {p0(eqDouble / eqBase - 1)}.
        </p>
        <Formula>P(1st) = your chips ÷ all chips</Formula>
        <p>Later places follow the same rule among the players left, and your prize equity adds up each place’s chance times its prize.</p>
        <IcmCalculator />
        <TryIt generators={[icmQ]} />
      </Section>

      <Section title="Risk premium: calling for your tournament life">
        <p>
          Because chips you lose cost more prize equity than chips you win add, calls need more equity than the pot odds say. The
          difference is the <strong>risk premium</strong>:
        </p>
        <Formula>Equity needed = lose ÷ (lose + win)</Formula>
        <p className="small muted">Here “lose” and “win” are the prize equity you lose or gain by calling, compared with folding.</p>
        <BubbleCall />
        <ul>
          <li>
            With equal stacks, a call for {equal.e}bb needs {p1(equal.chip)} equity counting chips, and <Num>{p1(equal.prize)}</Num> counting
            prize money.
          </li>
          <li>
            When a short stack is about to bust, calling with a medium stack needs <Num>{p1(short.prize)}</Num>: busting just before the short
            stack throws away the prize it was about to hand you.
          </li>
          <li>The player who covers the shover risks much less: losing leaves them with chips, so their premium is small.</li>
        </ul>
        <Callout kind="key" title="Who is under pressure">
          <p>
            Medium stacks facing a bigger stack suffer most. Big stacks can shove wide because nobody wants to call them, and short stacks have
            little to lose.
          </p>
        </Callout>
        <TryIt generators={[riskQ, conceptQ]} />
      </Section>

      <Section title="Short stacks: push or fold">
        <p>
          With a very short stack, a normal raise commits too much of it to play postflop well. At about 10–12bb and below, shoving or
          folding is close to the best you can do; up to 15–20bb solvers still mix in small raises, but shove-or-fold remains a simple
          strategy that gives up little. Heads-up (small blind against big blind) it can be solved exactly, counting chips:
        </p>
        <PushFoldChart />
        <ul>
          <li>
            At <strong>20bb</strong> the small blind shoves {p0(s20.push)} of hands and the big blind calls {p0(s20.call)}.
          </li>
          <li>
            At <strong>10bb</strong>: {p0(s10.push)} and {p0(s10.call)}. At <strong>5bb</strong>: {p0(s5.push)} and {p0(s5.call)}.
          </li>
          <li>
            The caller needs less than 50%, because part of the pot is already in: (S − 1) ÷ 2S, or {p1(9 / 20)} at 10bb. The shover wins the
            blinds whenever the big blind folds, so its range is much wider than the caller’s.
          </li>
        </ul>
        <Worked
          title="Why T8s shoves at 10bb but does not call"
          steps={[
            <>Folding the small blind costs 0.5bb. Shoving wins 1.5bb whenever the big blind folds.</>,
            <>The big blind calls about {p0(s10.call)} of hands, so it folds about {p0(1 - s10.call)} of the time.</>,
            <>
              When called, T8s has about {p0(equityVsRange(HAND_CLASSES.find((h) => h.name === 'T8s')!.index, callAt(10), EQ()))} equity
              against the calling range: it loses the big pot more often than not, but the blinds it wins make shoving worth more than folding.
            </>,
            <>
              In the big blind there are no blinds to win by folding the opponent out: T8s has only{' '}
              {p0(equityVsRange(HAND_CLASSES.find((h) => h.name === 'T8s')!.index, pushAt(10), EQ()))} against the shoving range and needs{' '}
              {p1(9 / 20)}, so it folds.
            </>,
          ]}
        />
        <TryIt generators={[pushQ, callQ]} />
        <p className="muted small">
          These are heads-up ranges without antes. With antes there is more to win, so both players shove and call wider; with more players
          left to act, the shover needs a tighter range. Near the money, ICM tightens the caller far more than the shover.
        </p>
      </Section>

      <Section title="Before the quiz">
        <Misconceptions
          items={[
            {
              claim: 'Doubling your stack doubles your share of the prize pool.',
              truth: false,
              why: `In the four-player example it goes from 25% to ${p1(eqDouble / 100)}.`,
            },
            {
              claim: 'On the bubble a call for your stack still needs only the pot odds.',
              truth: false,
              why: `With equal stacks the pot odds ask for ${p1(equal.chip)}, ICM for ${p1(equal.prize)}.`,
            },
            {
              claim: 'At 10bb heads-up, the small blind should shove more hands than the big blind calls.',
              truth: true,
              why: `It shoves ${p0(s10.push)} and the big blind calls ${p0(s10.call)}: the shover also wins when the big blind folds.`,
            },
            {
              claim: 'ICM accounts for who the better player is.',
              truth: false,
              why: 'It only uses the stacks. Skill edges are a reason to avoid marginal all-ins, not part of the model.',
            },
          ]}
        />
        <div style={{ marginTop: 14 }}>
          <GateQuiz moduleId="m14" generators={gate} />
        </div>
      </Section>
    </div>
  )
}
