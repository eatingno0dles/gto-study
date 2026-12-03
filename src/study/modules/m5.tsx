import { useState, type CSSProperties, type ReactNode } from 'react'
import { pick, randInt, type Rng } from '../../poker/cards'
import {
  alpha,
  alphaRaise,
  bluffShare,
  bluffsPerValue,
  evCall,
  mdf,
  pct,
  requiredEquity,
  round,
  valueShareMultiStreet,
} from '../../poker/math'
import { GateQuiz, Misconceptions, TryIt } from '../../quiz/Quizzes'
import { choice, type QuestionGenerator } from '../../quiz/types'
import { Cards } from '../../ui/cards'
import { Segmented, Slider, Stat } from '../../ui/controls'
import { Callout, Formula, Panel, Section, Worked } from '../../ui/lesson'

// P = pot before the bet, B = the bet, s = B / P.

interface Size {
  /** Bet as a fraction of the pot. */
  s: number
  /** Whole-number percentage used in the table and on the slider. */
  percent: number
  name: string
}

const SIZES: Size[] = [
  { s: 0.25, percent: 25, name: 'a quarter of the pot' },
  { s: 1 / 3, percent: 33, name: 'one third of the pot' },
  { s: 0.5, percent: 50, name: 'half the pot' },
  { s: 2 / 3, percent: 67, name: 'two thirds of the pot' },
  { s: 0.75, percent: 75, name: 'three quarters of the pot' },
  { s: 1, percent: 100, name: 'the full pot' },
  { s: 1.5, percent: 150, name: '1.5 times the pot' },
  { s: 2, percent: 200, name: 'twice the pot' },
]

/** Slider positions are whole percentages; 33 and 67 stand for exact thirds. */
const fractionOf = (percent: number): number => SIZES.find((x) => x.percent === percent)?.s ?? percent / 100

const sign = (x: number, digits = 1): string => `${x >= 0 ? '+' : ''}${round(x, digits)}`

// ---------- Widgets ----------

/** Value share on the left, bluff share on the right, with an optional marker for the balanced split. */
function SplitBar({ value, mark }: { value: number; mark?: number }) {
  const bluffs = 1 - value
  return (
    <div style={{ position: 'relative' }}>
      <div
        className="bar-split"
        style={{ background: 'var(--surface-2)' }}
        role="img"
        aria-label={`Value ${pct(value)}, bluffs ${pct(bluffs)}`}
      >
        <div style={{ flexGrow: Math.max(value, 0.0001), flexBasis: 0, background: 'var(--act-call)' }}>
          {value >= 0.25 ? `Value ${pct(value)}` : value >= 0.12 ? pct(value, 0) : ''}
        </div>
        <div style={{ flexGrow: Math.max(bluffs, 0.0001), flexBasis: 0, background: 'var(--act-raise)' }}>
          {bluffs >= 0.25 ? `Bluffs ${pct(bluffs)}` : bluffs >= 0.12 ? pct(bluffs, 0) : ''}
        </div>
      </div>
      {mark !== undefined && (
        <div
          aria-hidden
          style={{ position: 'absolute', top: -3, bottom: -3, left: `${mark * 100}%`, width: 2, background: 'var(--text)' }}
        />
      )}
    </div>
  )
}

const ROW_BUTTON: CSSProperties = {
  font: 'inherit',
  color: 'inherit',
  background: 'none',
  border: 0,
  padding: 0,
  cursor: 'pointer',
  textDecoration: 'underline dotted',
}

const ratioText = (s: number): string => `${round(1 / bluffsPerValue(1, s), 2)}:1`

function BetSizeTable() {
  const [percent, setPercent] = useState(75)
  const s = fractionOf(percent)
  return (
    <Panel title="One bet size, five numbers" tag={<span className="tag">Interactive</span>}>
      <div className="grid-2">
        <div className="stack">
          <Slider
            label="Bet size"
            value={percent}
            min={10}
            max={250}
            format={(v) => `${v}% of pot`}
            onChange={setPercent}
          />
          <div>
            <div className="muted small" style={{ marginBottom: 4 }}>
              A balanced river betting range at this size
            </div>
            <SplitBar value={1 - bluffShare(1, s)} />
          </div>
          <p className="muted small" style={{ margin: 0 }}>
            Move the slider, or click a size in the table. Bigger bets need more folds, let the defender fold more, and
            carry more bluffs.
          </p>
        </div>
        <div className="stats">
          <Stat label="Alpha" value={pct(alpha(1, s))} note="a pure bluff must work this often" />
          <Stat label="MDF" value={pct(mdf(1, s))} note="of the defender’s range continues" />
          <Stat label="Caller needs" value={pct(requiredEquity(1, s))} note="equity to call" />
          <Stat label="River bluff share" value={pct(bluffShare(1, s))} note="of a balanced betting range" />
          <Stat label="Value : bluff" value={ratioText(s)} note="combos on the river" />
        </div>
      </div>
      <div className="table-scroll" style={{ marginTop: 14 }}>
        <table className="data">
          <thead>
            <tr>
              <th>Bet (% of pot)</th>
              <th>Caller needs</th>
              <th>MDF</th>
              <th>Alpha</th>
              <th>River bluff share</th>
              <th>Value : bluff</th>
            </tr>
          </thead>
          <tbody>
            {SIZES.map((row) => (
              <tr key={row.percent} className={row.percent === percent ? 'hl' : undefined}>
                <td>
                  <button
                    type="button"
                    style={ROW_BUTTON}
                    aria-label={`Set the bet to ${row.percent}% of the pot`}
                    onClick={() => setPercent(row.percent)}
                  >
                    {row.percent}%
                  </button>
                </td>
                <td>{pct(requiredEquity(1, row.s))}</td>
                <td>{pct(mdf(1, row.s))}</td>
                <td>{pct(alpha(1, row.s))}</td>
                <td>{pct(bluffShare(1, row.s))}</td>
                <td>{ratioText(row.s)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  )
}

// River spot for the range builder. Board K♠ 9♠ 6♦ 3♣ 2♥: the spade draw and every straight draw missed.
const BUILDER_POT = 120
const BUILDER_BOARD = 'Ks9s6d3c2h'
const BUILDER_BETS: { value: number; label: string }[] = [
  { value: 40, label: '40 (⅓ pot)' },
  { value: 60, label: '60 (½ pot)' },
  { value: 120, label: '120 (pot)' },
  { value: 240, label: '240 (2× pot)' },
]
const VALUE_HANDS: { name: string; what: string; combos: number }[] = [
  { name: 'KK, 99, 66', what: 'three of a kind', combos: 9 },
  { name: 'K9s', what: 'top two pair', combos: 3 },
  { name: 'AK', what: 'top pair, best kicker', combos: 12 },
]
const VALUE_COMBOS = VALUE_HANDS.reduce((n, h) => n + h.combos, 0)
const BLUFF_HANDS: { name: string; what: string; combos: number }[] = [
  { name: '87s', what: 'missed open-ended straight draw', combos: 4 },
  { name: 'T8s', what: 'missed gutshot', combos: 4 },
  { name: 'T7s', what: 'missed gutshot', combos: 4 },
  { name: 'QJs', what: 'missed gutshot', combos: 4 },
  { name: 'JTs', what: 'missed gutshot', combos: 4 },
  { name: 'A♠5♠, A♠4♠', what: 'missed nut flush draws', combos: 2 },
]

function RangeBuilder() {
  const [bet, setBet] = useState(120)
  const [chosen, setChosen] = useState<boolean[]>(() => BLUFF_HANDS.map(() => false))
  const pot = BUILDER_POT
  const bluffs = BLUFF_HANDS.reduce((n, h, i) => n + (chosen[i] ? h.combos : 0), 0)
  const target = VALUE_COMBOS * bluffsPerValue(pot, bet)
  const need = bluffShare(pot, bet)
  const share = bluffs / (VALUE_COMBOS + bluffs)
  // The bluff-catcher beats every bluff and loses to every value hand, so its equity is the bluff share.
  const callEV = evCall(pot, bet, share)
  const diff = bluffs - target
  const verdict = Math.abs(diff) < 0.5 ? 'balanced' : diff > 0 ? 'over' : 'under'

  return (
    <Panel title="Build a balanced river range" tag={<span className="tag">Interactive</span>}>
      <p className="muted small" style={{ marginTop: 0 }}>
        You bet the river on <Cards cards={BUILDER_BOARD} size="sm" /> into a pot of {pot}. Your opponent holds a
        bluff-catcher such as <code>KQ</code>: it beats every bluff below and loses to every value hand. Your value
        hands are fixed. Choose which missed draws to bluff with.
      </p>
      <div className="grid-2">
        <div className="stack">
          <div>
            <div className="muted small" style={{ marginBottom: 4 }}>
              Your bet
            </div>
            <Segmented label="Bet size" value={bet} onChange={setBet} options={BUILDER_BETS} />
          </div>
          <div>
            <div className="muted small" style={{ marginBottom: 4 }}>
              Value hands ({VALUE_COMBOS} combos, always bet)
            </div>
            <div className="table-scroll">
              <table className="data">
                <tbody>
                  {VALUE_HANDS.map((h) => (
                    <tr key={h.name}>
                      <td>
                        <code>{h.name}</code> <span className="muted small">{h.what}</span>
                      </td>
                      <td>{h.combos}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <div>
            <div className="muted small" style={{ marginBottom: 4 }}>
              Bluff candidates (click to add or remove)
            </div>
            <div className="stack" style={{ gap: 6 }}>
              {BLUFF_HANDS.map((h, i) => (
                <button
                  key={h.name}
                  type="button"
                  className="btn btn-sm"
                  aria-pressed={chosen[i]}
                  onClick={() => setChosen((c) => c.map((on, j) => (j === i ? !on : on)))}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: 10,
                    textAlign: 'left',
                    ...(chosen[i] ? { borderColor: 'var(--accent)', background: 'var(--accent-soft)' } : {}),
                  }}
                >
                  <span>
                    <code>{h.name}</code> <span className="muted">{h.what}</span>
                  </span>
                  <span>
                    {chosen[i] ? '✓ ' : ''}
                    {h.combos} combos
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="stack">
          <div className="stats">
            <Stat
              label="Bluff combos"
              value={`${bluffs} of ${round(target, 1)}`}
              note="chosen, and the balanced target"
              tone={verdict === 'balanced' ? 'good' : undefined}
            />
            <Stat
              label="Bluff share"
              value={pct(share)}
              note={`balanced: ${pct(need)}`}
              tone={verdict === 'balanced' ? 'good' : 'bad'}
            />
            <Stat
              label="EV of calling"
              value={sign(callEV)}
              note="for the bluff-catcher, in chips"
              tone={verdict === 'balanced' ? undefined : 'bad'}
            />
          </div>
          <div>
            <SplitBar value={1 - share} mark={1 - need} />
            <div className="muted small" style={{ marginTop: 4 }}>
              The marker shows the balanced split for this bet size.
            </div>
          </div>
          <div className={`q-feedback ${verdict === 'balanced' ? 'ok' : 'no'}`}>
            <div className={`q-verdict ${verdict === 'balanced' ? 'good' : 'bad'}`}>
              {verdict === 'balanced' && 'Balanced: your opponent is indifferent'}
              {verdict === 'over' && 'Too many bluffs: your opponent should always call'}
              {verdict === 'under' && 'Too few bluffs: your opponent should always fold'}
            </div>
            <div>
              {verdict === 'balanced' && (
                <>
                  Calling earns 0, the same as folding. No change of strategy helps your opponent.
                </>
              )}
              {verdict === 'over' && (
                <>
                  The bluff-catcher wins more often than its price requires. Every call earns {sign(callEV)} chips on
                  average, and those chips come from you. Remove {round(diff, 1)} bluff combos.
                </>
              )}
              {verdict === 'under' && (
                <>
                  The bluff-catcher wins too rarely to pay the price: a call earns {sign(callEV)} chips on average. Once
                  your opponent folds every time, your value hands stop getting paid. Add {round(-diff, 1)} bluff
                  combos.
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </Panel>
  )
}

const STREET_OPTIONS: { value: number; label: string }[] = [
  { value: 1, label: '1 street' },
  { value: 2, label: '2 streets' },
  { value: 3, label: '3 streets' },
]
const STREET_NAMES = ['Flop', 'Turn', 'River']

function StreetLadder() {
  const [percent, setPercent] = useState(100)
  const [streets, setStreets] = useState(3)
  const s = fractionOf(percent)
  const defend = mdf(1, s)
  const names = STREET_NAMES.slice(3 - streets)
  const rows = names.map((name, i) => ({
    name,
    value: valueShareMultiStreet(s, streets - i),
    reach: Math.pow(defend, i + 1),
  }))
  return (
    <Panel title="Value share, street by street" tag={<span className="tag">Interactive</span>}>
      <div className="grid-2">
        <div className="stack">
          <Slider
            label="Bet on every street"
            value={percent}
            min={25}
            max={200}
            step={5}
            format={(v) => `${v}% of pot`}
            onChange={setPercent}
          />
          <div>
            <div className="muted small" style={{ marginBottom: 4 }}>
              Streets of betting
            </div>
            <Segmented label="Streets of betting" value={streets} onChange={setStreets} options={STREET_OPTIONS} />
          </div>
          <div className="stats">
            <Stat
              label={`Value share on the ${names[0].toLowerCase()}`}
              value={pct(rows[0].value)}
              note={streets === 1 ? 'the last bet' : `${streets} bets still to make`}
            />
            <Stat
              label="Caller reaches showdown with"
              value={pct(rows[rows.length - 1].reach)}
              note={`of their range: ${Array.from({ length: streets }, () => pct(defend, 0)).join(' × ')}`}
            />
          </div>
        </div>
        <div className="stack">
          {rows.map((r) => (
            <div key={r.name}>
              <div className="muted small" style={{ marginBottom: 4 }}>
                {r.name} betting range
              </div>
              <SplitBar value={r.value} />
            </div>
          ))}
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>Street</th>
                  <th>Value share</th>
                  <th>Caller continues</th>
                  <th>Caller’s range left</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.name}>
                    <td>{r.name}</td>
                    <td>{pct(r.value)}</td>
                    <td>{pct(defend)}</td>
                    <td>{pct(r.reach)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
      <div className="notice">
        Toy model: the bettor holds only unbeatable hands and hands with no equity, and nothing changes strength
        between streets. Real flop and turn ranges need more value than this.
      </div>
    </Panel>
  )
}

// ---------- Question generators ----------

const POTS = [40, 60, 80, 90, 100, 120, 150, 180, 200, 240, 300]

/** A pot and a bet at one of the standard sizes, chosen so both are whole numbers. */
function potAndBet(rng: Rng, sizes: readonly Size[] = SIZES) {
  const size = pick(sizes, rng)
  const pots = POTS.filter((p) => Math.abs(p * size.s - Math.round(p * size.s)) < 1e-6)
  const pot = pick(pots, rng)
  return { pot, bet: Math.round(pot * size.s), size }
}

const alphaBet: QuestionGenerator = (rng) => {
  const { pot, bet } = potAndBet(rng)
  const a = alpha(pot, bet)
  return {
    id: 'm5-alpha',
    prompt: (
      <>
        You bet {bet} into a pot of {pot} as a pure bluff. What is alpha: how often must the bet work to break even?
      </>
    ),
    answer: { kind: 'number', value: round(a * 100, 1), tolerance: 1, unit: '%' },
    explain: (
      <>
        Risk {bet} to win {pot}. Alpha = risk ÷ (risk + reward) = {bet} ÷ ({bet} + {pot}) = {bet} ÷ {pot + bet} ={' '}
        <strong>{pct(a)}</strong>.
      </>
    ),
  }
}

const mdfBet: QuestionGenerator = (rng) => {
  const { pot, bet } = potAndBet(rng)
  const m = mdf(pot, bet)
  return {
    id: 'm5-mdf',
    prompt: (
      <>
        Your opponent bets {bet} into a pot of {pot}. What is your minimum defence frequency?
      </>
    ),
    answer: { kind: 'number', value: round(m * 100, 1), tolerance: 1, unit: '%' },
    explain: (
      <>
        MDF = pot ÷ (pot + bet) = {pot} ÷ ({pot} + {bet}) = {pot} ÷ {pot + bet} = <strong>{pct(m)}</strong>. Check: alpha
        is {bet} ÷ {pot + bet} = {pct(alpha(pot, bet))}, and the two add up to 100%.
      </>
    ),
  }
}

const riverBluffShare: QuestionGenerator = (rng) => {
  const { pot, bet } = potAndBet(rng)
  const b = bluffShare(pot, bet)
  return {
    id: 'm5-bluff-share',
    prompt: (
      <>
        On the river you bet {bet} into a pot of {pot} with a polarized range. What share of your betting range should be
        bluffs, so that a bluff-catcher is indifferent between calling and folding?
      </>
    ),
    answer: { kind: 'number', value: round(b * 100, 1), tolerance: 1, unit: '%' },
    explain: (
      <>
        Bluff share = bet ÷ (pot + 2 × bet) = {bet} ÷ ({pot} + {2 * bet}) = {bet} ÷ {pot + 2 * bet} ={' '}
        <strong>{pct(b)}</strong>. That is the equity the caller needs, so a hand that only beats bluffs breaks even.
      </>
    ),
  }
}

/** Sizes whose bluffs-per-value ratio is a simple fraction num / den, so combo counts come out whole. */
const COMBO_SIZES: { size: Size; num: number; den: number }[] = [
  { size: SIZES[0], num: 1, den: 5 },
  { size: SIZES[1], num: 1, den: 4 },
  { size: SIZES[2], num: 1, den: 3 },
  { size: SIZES[3], num: 2, den: 5 },
  { size: SIZES[4], num: 3, den: 7 },
  { size: SIZES[5], num: 1, den: 2 },
  { size: SIZES[6], num: 3, den: 5 },
  { size: SIZES[7], num: 2, den: 3 },
]

/** A river spot with a whole number of value combos and a whole balanced number of bluff combos. */
function comboSpot(rng: Rng) {
  const { size, num, den } = pick(COMBO_SIZES, rng)
  const { pot, bet } = potAndBet(rng, [size])
  const k = randInt(Math.ceil(8 / den), Math.floor(36 / den), rng)
  return { pot, bet, value: k * den, bluffs: k * num }
}

const bluffCombos: QuestionGenerator = (rng) => {
  const { pot, bet, value, bluffs } = comboSpot(rng)
  const perValue = bluffsPerValue(pot, bet)
  return {
    id: 'm5-bluff-combos',
    prompt: (
      <>
        On the river you bet {bet} into a pot of {pot}. Your betting range has {value} value combos. How many bluff combos
        make the range balanced?
      </>
    ),
    answer: { kind: 'number', value: bluffs, tolerance: 0.3 },
    explain: (
      <>
        Bluffs per value combo = bet ÷ (pot + bet) = {bet} ÷ {pot + bet} = {round(perValue, 3)}. {value} ×{' '}
        {round(perValue, 3)} = <strong>{bluffs}</strong> combos. Check: {bluffs} ÷ ({value} + {bluffs}) ={' '}
        {pct(bluffs / (value + bluffs))}, which is {bet} ÷ {pot + 2 * bet}.
      </>
    ),
  }
}

const bestResponse: QuestionGenerator = (rng) => {
  const { pot, bet, value, bluffs: target } = comboSpot(rng)
  const step = Math.max(1, Math.min(Math.round(target * 0.5), target - 1))
  const bluffs = target + pick([-1, 0, 1], rng) * step
  const share = bluffs / (value + bluffs)
  const need = bluffShare(pot, bet)
  const correct = bluffs === target ? 2 : bluffs > target ? 0 : 1
  return {
    id: 'm5-best-response',
    prompt: (
      <>
        River. The pot is {pot} and your opponent bets {bet}. Their betting range holds {value} value combos that beat
        you and {bluffs} bluff combos that you beat. What should your bluff-catcher do?
      </>
    ),
    answer: {
      kind: 'choice',
      options: ['Always call', 'Always fold', 'Either: calling and folding earn the same'],
      correct,
    },
    explain: (
      <>
        You win when they bluff: {bluffs} ÷ ({value} + {bluffs}) = {pct(share)}. A call needs {bet} ÷ {pot + 2 * bet} ={' '}
        {pct(need)}.{' '}
        {correct === 0 && (
          <>
            They bluff more than that, so <strong>always call</strong>.
          </>
        )}
        {correct === 1 && (
          <>
            They bluff less than that, so <strong>always fold</strong>.
          </>
        )}
        {correct === 2 && (
          <>
            The two are equal, so calling earns exactly 0: <strong>you are indifferent</strong>.
          </>
        )}{' '}
        A balanced range would have {target} bluff combos.
      </>
    ),
  }
}

const raiseSpot: QuestionGenerator = (rng) => {
  const pot = pick([100, 200], rng)
  const bet = pot * pick([0.4, 0.5, 0.6, 0.75, 1], rng)
  const raiseTo = Math.round((bet * pick([2.5, 3, 3.5, 4], rng)) / 10) * 10
  const a = alphaRaise(pot, bet, raiseTo)
  const askMdf = rng() < 0.5
  const working = (
    <>
      The raiser risks {raiseTo} to win the pot plus the bet: {pot} + {bet} = {pot + bet}. Alpha = {raiseTo} ÷ (
      {raiseTo} + {pot + bet}) = {raiseTo} ÷ {raiseTo + pot + bet} = {askMdf ? pct(a) : <strong>{pct(a)}</strong>}.
    </>
  )
  return {
    id: 'm5-raise',
    prompt: askMdf ? (
      <>
        The pot is {pot}. You bet {bet} and your opponent raises to {raiseTo}. What share of your betting range must
        continue, so that raising with any two cards is not automatically profitable?
      </>
    ) : (
      <>
        The pot is {pot}. Your opponent bets {bet} and you raise to {raiseTo} as a pure bluff. How often must your
        opponent fold for the raise to break even?
      </>
    ),
    answer: { kind: 'number', value: round((askMdf ? 1 - a : a) * 100, 1), tolerance: 1, unit: '%' },
    explain: askMdf ? (
      <>
        {working} Your MDF against the raise is 1 − alpha = <strong>{pct(1 - a)}</strong>.
      </>
    ) : (
      working
    ),
  }
}

/** Sizes where one street keeps a round share of the range: 80%, 75%, 70%, 66.7%, 60%. */
const LADDER_SIZES = [SIZES[1], SIZES[2], SIZES[4], SIZES[5], SIZES[7]]
const STREET_WORDS = ['', 'river', 'turn', 'flop']

const valueShareStreets: QuestionGenerator = (rng) => {
  const size = pick(LADDER_SIZES, rng)
  const streets = pick([1, 2, 2, 3, 3], rng)
  const keep = 1 - bluffShare(1, size.s)
  const v = valueShareMultiStreet(size.s, streets)
  return {
    id: 'm5-value-share-streets',
    prompt: (
      <>
        Toy model: a polarized bettor bets {size.name} on every street, and the caller holds only bluff-catchers. On the{' '}
        {STREET_WORDS[streets]}, with {streets === 1 ? 'this one bet' : `${streets} bets`} still to make, what share of
        the betting range should be value hands?
      </>
    ),
    answer: { kind: 'number', value: round(v * 100, 1), tolerance: 1, unit: '%' },
    explain: (
      <>
        Each street multiplies by 1 − B ÷ (P + 2B) = 1 − {pct(bluffShare(1, size.s))} = {pct(keep)}.{' '}
        {streets === 1 ? (
          <>
            With one street left that is the answer: <strong>{pct(v)}</strong>.
          </>
        ) : (
          <>
            With {streets} streets left: {Array.from({ length: streets }, () => pct(keep)).join(' × ')} ={' '}
            <strong>{pct(v)}</strong>.
          </>
        )}
      </>
    ),
  }
}

/** Sizes with a round MDF: 80%, 75%, 66.7%, 60%, 50%, 40%, 33.3%. */
const SHOWDOWN_SIZES = [SIZES[0], SIZES[1], SIZES[2], SIZES[3], SIZES[5], SIZES[6], SIZES[7]]

const showdownShare: QuestionGenerator = (rng) => {
  const size = pick(SHOWDOWN_SIZES, rng)
  const streets = pick([2, 3], rng)
  const m = mdf(1, size.s)
  const reach = Math.pow(m, streets)
  return {
    id: 'm5-showdown-share',
    prompt: (
      <>
        The bettor bets {size.name} on {streets === 3 ? 'the flop, the turn and the river' : 'the turn and the river'}.
        The caller continues with exactly MDF each time. What share of the range the caller started with calls the last
        bet and reaches showdown?
      </>
    ),
    answer: { kind: 'number', value: round(reach * 100, 1), tolerance: reach < 0.1 ? 0.5 : 1, unit: '%' },
    explain: (
      <>
        MDF at this size is P ÷ (P + B) = {pct(m)}. The caller keeps that share on each of {streets} streets:{' '}
        {Array.from({ length: streets }, () => pct(m)).join(' × ')} = <strong>{pct(reach)}</strong>.
      </>
    ),
  }
}

type BankItem =
  | { kind: 'choice'; q: ReactNode; right: string; wrong: string[]; why: ReactNode }
  | { kind: 'boolean'; q: ReactNode; truth: boolean; why: ReactNode }

/** A generator that draws one item from a fixed bank and shuffles its options. */
function fromBank(id: string, bank: readonly BankItem[]): QuestionGenerator {
  return (rng) => {
    const item = pick(bank, rng)
    return {
      id,
      prompt: item.q,
      answer: item.kind === 'choice' ? choice(rng, item.right, item.wrong) : { kind: 'boolean', correct: item.truth },
      explain: item.why,
    }
  }
}

const LIMITS_BANK: BankItem[] = [
  {
    kind: 'choice',
    q: <>Your opponent almost never bluffs the river. Facing a pot-sized bet with a bluff-catcher, you should…</>,
    right: 'Fold more often than MDF says',
    wrong: [
      'Call with exactly 50% of your range, as MDF says',
      'Call more often than MDF says',
      'Raise, because MDF says you must defend',
    ],
    why: (
      <>
        <strong>Fold more than MDF.</strong> MDF protects you from an opponent who bluffs enough. A bluff-catcher only
        wins against bluffs. If the bluffs are missing, calling loses money, whatever the formula says.
      </>
    ),
  },
  {
    kind: 'choice',
    q: <>Your opponent bluffs the river far too often. Facing a pot-sized bet with a bluff-catcher, you should…</>,
    right: 'Call more often than MDF says',
    wrong: [
      'Call with exactly 50% of your range, as MDF says',
      'Fold more often than MDF says',
      'It makes no difference what you do',
    ],
    why: (
      <>
        <strong>Call more than MDF.</strong> A pot-sized bet needs 33.3% equity. If more than a third of the bets are
        bluffs, every bluff-catcher call makes money, so call with all of them.
      </>
    ),
  },
  {
    kind: 'choice',
    q: (
      <>
        On the flop the big blind faces a continuation bet from the button. Compared with MDF, solvers show the big blind
        folding…
      </>
    ),
    right: 'More than MDF, because the button has the stronger range and position',
    wrong: [
      'Exactly MDF on every board',
      'Less than MDF, because flop bets are usually small',
      'Never, because the price is too good',
    ],
    why: (
      <>
        <strong>More than MDF.</strong> The button’s range is stronger and the button acts last on every later street.
        The big blind’s weakest hands cannot continue profitably, so the equilibrium has the big blind giving up more
        than the formula suggests.
      </>
    ),
  },
  {
    kind: 'choice',
    q: <>Why is MDF less reliable on the flop than on the river?</>,
    right: 'Flop bets are made with draws that have equity, and MDF assumes bluffs with none',
    wrong: [
      'The pot is smaller on the flop',
      'MDF only works for pot-sized bets',
      'The formula uses a different pot on each street',
    ],
    why: (
      <>
        MDF comes from making a <strong>zero-equity</strong> bluff break even. On the flop the “bluffs” are draws that
        still win some of the time when called, so the calculation no longer describes the real spot.
      </>
    ),
  },
  {
    kind: 'boolean',
    q: <>True or false: MDF is the right guide even against an opponent who never bluffs.</>,
    truth: false,
    why: (
      <>
        <strong>False.</strong> MDF is a defence against bluffs. Against someone who never bluffs, there is nothing to
        defend against: fold your bluff-catchers and continue only with hands that beat value bets.
      </>
    ),
  },
  {
    kind: 'choice',
    q: <>It is the river and you know nothing about your opponent. What is MDF good for?</>,
    right: 'A starting point: continue with about that share of your range, then adjust as you learn',
    wrong: [
      'A rule that every hand in your range must follow',
      'Nothing: it only works against weak players',
      'Working out the equity your hand needs to call',
    ],
    why: (
      <>
        With no information, defending about MDF means your opponent cannot profit by bluffing any two cards. It is a{' '}
        <strong>starting point</strong>. Once you see that they bluff too little or too much, fold more or call more.
      </>
    ),
  },
]

const MEANING_BANK: BankItem[] = [
  {
    kind: 'choice',
    q: <>Against a half-pot bet, MDF is 66.7%. What does that number describe?</>,
    right: 'The share of your whole range that continues, by calling or raising',
    wrong: [
      'How often each bluff-catcher in your range must call',
      'The equity your hand needs to call',
      'The share of the bettor’s range that should be bluffs',
    ],
    why: (
      <>
        MDF is about your <strong>whole range</strong>: two thirds of it continues and one third folds. The equity you
        need against a half-pot bet is a different number, 25%.
      </>
    ),
  },
  {
    kind: 'choice',
    q: <>You face a river bet and MDF is 60%. You hold the very worst hand in your range. Must this hand call?</>,
    right: 'No. MDF counts the range: your best 60% continue and this hand folds',
    wrong: [
      'Yes. Every hand must call 60% of the time',
      'Yes. Folding any hand makes you exploitable',
      'Only if the bet is smaller than the pot',
    ],
    why: (
      <>
        <strong>No.</strong> MDF says how much of the range continues. It never says a particular hand must call. You
        reach 60% with your strongest hands, and the weakest 40% fold.
      </>
    ),
  },
  {
    kind: 'choice',
    q: <>You raise as a pure bluff. Which amounts go into alpha?</>,
    right: 'Risk: your whole raise. Reward: the pot plus the opponent’s bet',
    wrong: [
      'Risk: only the part of the raise above the bet. Reward: the pot',
      'Risk: your whole raise. Reward: the pot before the bet',
      'The same as for a bet of the same percentage of the pot',
    ],
    why: (
      <>
        Every chip you put in is at risk, including the part that matches the bet. If the bluff works you win what is
        already out there: <strong>the pot plus the bet</strong>.
      </>
    ),
  },
  {
    kind: 'boolean',
    q: <>True or false: MDF tells you that a specific hand, such as second pair, must call.</>,
    truth: false,
    why: (
      <>
        <strong>False.</strong> MDF is a share of the range. Whether second pair is inside that share depends on what
        else is in the range.
      </>
    ),
  },
  {
    kind: 'boolean',
    q: <>True or false: a pot-sized raise must work as often as a pot-sized bet.</>,
    truth: false,
    why: (
      <>
        <strong>False.</strong> Pot 100, opponent bets 50. A pot-sized raise is 250 in total and wins 150: alpha = 250 ÷
        400 = 62.5%. A pot-sized bet has an alpha of 50%.
      </>
    ),
  },
  {
    kind: 'boolean',
    q: <>True or false: the bigger the bet, the smaller the MDF.</>,
    truth: true,
    why: (
      <>
        <strong>True.</strong> MDF = P ÷ (P + B). A bigger bet risks more to win the same pot, so it needs more folds to
        break even, and the defender may fold more: 66.7% MDF against half pot, 50% against pot, 33.3% against twice
        the pot.
      </>
    ),
  },
]

const mdfLimits = fromBank('m5-mdf-limits', LIMITS_BANK)
const mdfMeaning = fromBank('m5-mdf-meaning', MEANING_BANK)

/** Quick recall of the table: one size, one of the three numbers. */
const flash: QuestionGenerator = (rng) => {
  const size = pick(SIZES, rng)
  const pot = Number.isInteger(size.s * 100) ? 100 : 300
  const bet = Math.round(pot * size.s)
  const ask = pick(['alpha', 'mdf', 'bluffs'] as const, rng)
  const x = ask === 'alpha' ? alpha(pot, bet) : ask === 'mdf' ? mdf(pot, bet) : bluffShare(pot, bet)
  return {
    id: 'm5-flash',
    prompt: (
      <>
        The bet is {size.name}.{' '}
        {ask === 'alpha' && <>What is alpha?</>}
        {ask === 'mdf' && <>What is the MDF?</>}
        {ask === 'bluffs' && <>What share of a balanced river betting range is bluffs?</>}
      </>
    ),
    answer: { kind: 'number', value: round(x * 100, 1), tolerance: 1, unit: '%' },
    explain: (
      <>
        Picture a pot of {pot} and a bet of {bet}.{' '}
        {ask === 'alpha' && (
          <>
            Alpha = B ÷ (P + B) = {bet} ÷ {pot + bet}
          </>
        )}
        {ask === 'mdf' && (
          <>
            MDF = P ÷ (P + B) = {pot} ÷ {pot + bet}
          </>
        )}
        {ask === 'bluffs' && (
          <>
            Bluff share = B ÷ (P + 2B) = {bet} ÷ {pot + 2 * bet}
          </>
        )}{' '}
        = <strong>{pct(x)}</strong>.
      </>
    ),
  }
}

export const gate: QuestionGenerator[] = [
  alphaBet,
  mdfBet,
  riverBluffShare,
  bluffCombos,
  bestResponse,
  raiseSpot,
  valueShareStreets,
  showdownShare,
  mdfLimits,
  mdfMeaning,
]

export const generators = {
  alphaBet,
  mdfBet,
  riverBluffShare,
  bluffCombos,
  bestResponse,
  raiseSpot,
  valueShareStreets,
  showdownShare,
  mdfLimits,
  mdfMeaning,
  flash,
}

export function Lesson() {
  return (
    <div className="lesson">
      <Section title="Alpha: how often a bluff must work">
        <p>
          Module 1 showed that a pure bluff risks the bet to win the pot. The fold frequency at which it breaks even has
          a name: <strong>alpha</strong>. Throughout this module, <strong>P</strong> is the pot before the bet,{' '}
          <strong>B</strong> is the bet, and <strong>s</strong> = B ÷ P is the bet as a fraction of the pot.
        </p>
        <Formula>alpha = risk ÷ (risk + reward) = B ÷ (P + B) = s ÷ (1 + s)</Formula>
        <p>
          Bet 50 into 100 and alpha is 50 ÷ 150 = 33.3%. If the opponent folds more often than that, a hand with no
          equity at all makes money by betting. If they fold less often, it loses money.
        </p>
      </Section>

      <Section title="MDF: how often the defender must continue">
        <p>
          Now sit in the other seat. If you fold more often than alpha, your opponent can bet any two cards and profit.
          To stop that, you must <strong>continue</strong> (call or raise) with at least the rest of your range. That
          share is the <strong>minimum defence frequency</strong>, or <strong>MDF</strong>.
        </p>
        <Formula>MDF = 1 − alpha = P ÷ (P + B) = 1 ÷ (1 + s)</Formula>
        <p>
          Against a half-pot bet, MDF is 100 ÷ 150 = 66.7%. This is the caller’s side of the toy game from Module 4,
          where the bluff-catcher called P ÷ (P + B) of the time to make the bettor’s bluffs break even.
        </p>
        <Callout kind="key" title="MDF is about your range, not your hand">
          <p>
            MDF is a share of <em>all the hands you could hold</em> in this spot. It says how much of that range
            continues. It does not say which hands, and it never says that the hand in front of you must call.
          </p>
        </Callout>
        <p>
          MDF is not the same as the equity you need to call. The equity needed, B ÷ (P + 2B), answers “is this hand
          good enough?”. MDF answers “am I folding so much that any bluff works?”. The table shows both for the common
          bet sizes.
        </p>
        <BetSizeTable />
        <TryIt generators={[alphaBet, mdfBet]} />
      </Section>

      <Section title="Bluff-to-value ratio on the river">
        <p>
          The bettor has a matching question: how many bluffs can my betting range hold? Take the Module 4 set-up again.
          The bettor is <strong>polarized</strong>: every hand is either a value hand that wins when called or a bluff
          that loses when called. The caller holds a <strong>bluff-catcher</strong>, a hand that beats every bluff and
          loses to every value hand.
        </p>
        <p>
          In that game the bettor adds B ÷ (P + B) bluffs for every value hand. As a share of the whole betting range,
          that is:
        </p>
        <Formula>
          bluff share = B ÷ (P + 2B) &nbsp;&nbsp;·&nbsp;&nbsp; bluffs per value combo = B ÷ (P + B) &nbsp;&nbsp;·&nbsp;&nbsp;
          value : bluff = (P + B) : B
        </Formula>
        <p>
          B ÷ (P + 2B) is also the equity the caller needs. That is not a coincidence. The bluff-catcher wins exactly
          when the bettor is bluffing, so its equity <em>is</em> the bluff share. When the bluff share equals the price
          of a call, calling earns zero, the same as folding. The caller is indifferent, and a range with this mix is
          called <strong>balanced</strong>.
        </p>
        <Worked
          title="How many bluffs go with 14 value combos?"
          steps={[
            <>The pot is 100 and you bet 75 on the river. Your betting range has 14 value combos.</>,
            <>Bluffs per value combo = B ÷ (P + B) = 75 ÷ 175 = 0.429.</>,
            <>
              Bluff combos = 14 × 75 ÷ 175 = <strong>6</strong>.
            </>,
            <>
              Check: 6 bluffs out of 20 bets is 30%. The caller needs 75 ÷ 250 = 30% equity. The numbers match, so the
              bluff-catcher is indifferent.
            </>,
          ]}
        />
        <Callout kind="key" title="Bigger bets carry more bluffs">
          <p>
            A bigger bet gives the caller a worse price, so the caller needs to win more often, so the bettor may bluff
            more. A quarter-pot bet supports 1 bluff for every 5 value combos. A pot-sized bet supports 1 for every 2.
          </p>
        </Callout>
        <RangeBuilder />
        <TryIt title="Flash drill: alpha, MDF, bluff share" generators={[flash]} />
        <TryIt title="Try it: count the combos" generators={[riverBluffShare, bluffCombos, bestResponse]} />
      </Section>

      <Section title="Raises">
        <p>
          A raise used as a bluff has an alpha too, but the chips need careful counting. The raiser risks the{' '}
          <strong>whole raise</strong>, including the part that matches the bet. The reward is the pot{' '}
          <strong>plus the opponent’s bet</strong>.
        </p>
        <Formula>
          alpha (raise) = raise ÷ (raise + pot + bet) &nbsp;&nbsp;·&nbsp;&nbsp; MDF against the raise = 1 − alpha (raise)
        </Formula>
        <Worked
          title="A raise on the river"
          steps={[
            <>The pot is 100. Your opponent bets 60 and you raise to 200 as a pure bluff.</>,
            <>You risk 200. If it works you win the pot and the bet: 100 + 60 = 160.</>,
            <>
              Alpha = 200 ÷ (200 + 160) = 200 ÷ 360 = <strong>55.6%</strong>. The raise must work more than half the
              time.
            </>,
            <>
              The original bettor’s MDF against the raise is 1 − 55.6% = <strong>44.4%</strong> of the range that bet.
            </>,
          ]}
        />
        <Callout kind="warn" title="The same percentage is not the same alpha">
          <p>
            Take a pot-sized raise. The pot is 100 and your opponent bets 50. Matching the 50 would make the pot 200, so
            a pot-sized raise adds 200 more: 250 in total. You risk 250 to win 150, so alpha = 250 ÷ 400 = 62.5%. A
            pot-sized <em>bet</em> has an alpha of 50%. Do not read a raise off the bet table. Count risk and reward
            again.
          </p>
        </Callout>
        <TryIt generators={[raiseSpot]} />
      </Section>

      <Section title="More than one street">
        <p>
          On the river the mix is simple. With betting still to come it changes. Here is a toy model. The bettor is
          polarized on every street and bets the same fraction of the pot each time. The caller holds only
          bluff-catchers. No hand changes strength between streets.
        </p>
        <p>
          Work backwards. On the river the value share is 1 − B ÷ (P + 2B): 66.7% for a pot-sized bet. On the turn, a
          hand that bets and then gives up on the river counts as a bluff, because the caller wins the pot against it.
          For the caller to be indifferent on the turn, the hands that will bet again on the river must also be 66.7% of
          the turn bets. Only 66.7% of those are value, so the turn value share is 66.7% × 66.7% = 44.4%. One more step
          back gives the flop.
        </p>
        <Formula>value share with n streets left = (1 − B ÷ (P + 2B))ⁿ</Formula>
        <Panel>
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>Pot-sized bets</th>
                  <th>Flop</th>
                  <th>Turn</th>
                  <th>River</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Value share of the betting range</td>
                  <td>{pct(valueShareMultiStreet(1, 3))}</td>
                  <td>{pct(valueShareMultiStreet(1, 2))}</td>
                  <td>{pct(valueShareMultiStreet(1, 1))}</td>
                </tr>
                <tr>
                  <td>Caller’s range still in after the street</td>
                  <td>{pct(mdf(1, 1))}</td>
                  <td>{pct(Math.pow(mdf(1, 1), 2))}</td>
                  <td>{pct(Math.pow(mdf(1, 1), 3))}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </Panel>
        <p>
          The caller defends MDF on each street. Against three pot-sized bets that is 50% each time, so only 0.5 × 0.5 ×
          0.5 = 12.5% of the caller’s range reaches showdown. Early bets can hold many bluffs because the caller has
          to pay again, and again, to find out.
        </p>
        <StreetLadder />
        <Callout kind="warn" title="This is a toy model">
          <p>
            Real flop and turn “bluffs” are mostly draws. They have equity when called and some of them become value
            hands. Pure air is rare. So real ranges need more value and less pure air than the toy numbers suggest. A
            common rough guide for pot-sized bets is about 1/3 value on the flop, 1/2 on the turn and 2/3 on the river.
          </p>
        </Callout>
        <TryIt generators={[valueShareStreets, showdownShare]} />
      </Section>

      <Section title="When MDF does not apply">
        <p>
          MDF is easy to compute, which makes it easy to overuse. It is the answer to one narrow question: how much must
          I continue so that a bluff with no equity cannot profit? Outside that question it can mislead you.
        </p>
        <Callout kind="warn" title="Five limits to remember">
          <ul>
            <li>
              <strong>It defends against an opponent who can bluff well.</strong> Do not use it if the opponent is not
              bluffing enough. Against someone who under-bluffs, fold more than MDF. Against someone who over-bluffs,
              call more.
            </li>
            <li>
              <strong>It assumes the bluffs have zero equity.</strong> Before the river, bets are made with draws that
              can still win. The break-even maths behind MDF no longer holds, so treat flop and turn MDF as a loose
              reference only.
            </li>
            <li>
              <strong>Solvers fold more than MDF in some spots.</strong> The big blind folds more than MDF against
              button continuation bets, because the button has the stronger range and position.
            </li>
            <li>
              <strong>It is range-wide.</strong> It never says a particular hand must call. Your strongest hands make up
              the defending share. Your weakest hands fold.
            </li>
            <li>
              <strong>A raise is not a bet.</strong> A raise of the same percentage has a different alpha, so it has a
              different MDF.
            </li>
          </ul>
        </Callout>
        <p>
          A good use of MDF is as a check on your own play on the river. If you fold far more than MDF in a spot, a
          thinking opponent can bluff you with anything. Whether you should care depends on whether this opponent
          actually does.
        </p>
        <TryIt generators={[mdfLimits, mdfMeaning]} />
      </Section>

      <Section title="Before the quiz">
        <Misconceptions
          items={[
            {
              claim: 'MDF tells you how often you must call with each bluff-catcher.',
              truth: false,
              why: 'MDF is a share of your whole range, not a frequency for any one hand. And it only matters against a bettor who is balanced: against someone who bluffs too little, folding more is better.',
            },
            {
              claim: 'If you bet pot on the river, a balanced range has two value hands for every bluff.',
              truth: true,
              why: 'Bluffs per value combo = B ÷ (P + B) = 1/2 for a pot-sized bet. Two value combos to one bluff makes the range one-third bluffs, which is exactly the 33.3% equity the caller needs.',
            },
            {
              claim: 'Bigger bets let you bluff a larger share of the time.',
              truth: true,
              why: 'The balanced bluff share is B ÷ (P + 2B): 25% at half pot, 33.3% at pot, 40% at twice the pot. A bigger bet gives the caller a worse price, so more bluffs are needed to keep the caller indifferent.',
            },
            {
              claim: 'A pot-sized raise has the same alpha as a pot-sized bet.',
              truth: false,
              why: 'A raiser risks the whole raise to win the pot plus the bet. Pot 100, bet 50, pot-sized raise to 250: alpha = 250 ÷ 400 = 62.5%, against 50% for a pot-sized bet.',
            },
          ]}
        />
        <div style={{ marginTop: 14 }}>
          <GateQuiz moduleId="m5" generators={gate} />
        </div>
      </Section>
    </div>
  )
}
