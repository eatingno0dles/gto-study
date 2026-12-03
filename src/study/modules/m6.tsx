import { useMemo, useState } from 'react'
import { mulberry32, pick } from '../../poker/cards'
import { handVsRange } from '../../poker/equity'
import { pct, realisedValue, round } from '../../poker/math'
import { classCombos, handClass, parseRange, rangeCombos, rangeFraction, type HandClass } from '../../poker/range'
import { GateQuiz, Misconceptions, TryIt } from '../../quiz/Quizzes'
import { choice, type QuestionGenerator } from '../../quiz/types'
import { Cards } from '../../ui/cards'
import { Segmented, Slider, Stat } from '../../ui/controls'
import { Callout, Formula, Panel, Section, Worked } from '../../ui/lesson'
import { RangeGrid } from '../../ui/RangeGrid'

// ---------- The big-blind spot ----------

type OpenSize = 2 | 2.5 | 3
const OPEN_SIZES: readonly OpenSize[] = [2, 2.5, 3]
const OPEN_OPTIONS: readonly { value: OpenSize; label: string }[] = OPEN_SIZES.map((v) => ({ value: v, label: `${v}bb` }))

/**
 * The button opens to `open` big blinds, the small blind folds, and the big blind calls.
 * The big blind has 1bb posted, so the call is open − 1. The final pot is the open, the
 * dead small blind, the big blind and the call: 2 × open + 0.5. Rake is ignored.
 */
function bbSpot(open: number): { open: number; call: number; pot: number } {
  return { open, call: round(open - 1, 2), pot: round(2 * open + 0.5, 2) }
}

/** Raw equity needed to break even on a call when the hand realizes `eqr` of its equity. */
const equityNeeded = (call: number, pot: number, eqr: number): number => call / (eqr * pot)

const bb = (x: number): string => `${round(x, 2)}bb`
const signed = (x: number): string => {
  const r = round(x, 2)
  return `${r >= 0 ? '+' : '−'}${Math.abs(r)}`
}

// ---------- Example range and illustrative EQR model ----------

// An EXAMPLE button opening range. It is a placeholder until this site's solved ranges exist.
const BTN_RANGE = parseRange(
  '22+,A2s+,K2s+,Q5s+,J7s+,T7s+,96s+,86s+,75s+,65s,54s,A2o+,K5o+,Q8o+,J9o+,T9o,98o',
)
const BTN_COMBOS = rangeCombos(BTN_RANGE)
const BTN_SHARE = rangeFraction(BTN_RANGE)

/** How many of the ten five-card straights (A-5 up to T-A) can use both cards of the hand. */
function straightsUsingBoth(h: HandClass): number {
  if (h.kind === 'pair') return 0
  let n = 0
  // The wheel, A-2-3-4-5, uses the ace as a low card.
  if (h.hi === 12 && h.lo <= 3) n++
  for (let low = 0; low <= 8; low++) if (h.lo >= low && h.hi <= low + 4) n++
  return n
}

interface EqrPart {
  label: string
  points: number
}

/**
 * An ILLUSTRATIVE model of equity realization for a big blind that calls a button open
 * and plays out of position. It is a hand-written heuristic, not solver output: a base
 * value plus or minus a few points for each feature of the hand. Solved values will
 * replace it later.
 */
function illustrativeEqr(h: HandClass): { eqr: number; parts: EqrPart[] } {
  const parts: EqrPart[] = []
  if (h.kind === 'pair') {
    parts.push({ label: 'Base: a pocket pair, out of position', points: 64 })
    if (h.hi > 0) parts.push({ label: 'Size of the pair (3 points per rank above twos)', points: 3 * h.hi })
  } else {
    parts.push({ label: 'Base: any two unpaired cards, out of position', points: 56 })
    if (h.kind === 'suited') parts.push({ label: 'Suited: flushes and flush draws', points: 17 })
    const straights = straightsUsingBoth(h)
    if (straights > 0) {
      parts.push({
        label: `Connected: ${straights} straight${straights === 1 ? '' : 's'} use both cards`,
        points: 2.5 * straights,
      })
    }
    const high = 1.5 * Math.max(0, h.hi - 6) + 3 * Math.max(0, h.lo - 6)
    if (high > 0) parts.push({ label: 'High cards: stronger pairs', points: high })
    if (h.hi >= 9 && h.lo <= 7) parts.push({ label: 'Weak kicker under a high card: often dominated', points: -3 })
  }
  return { eqr: parts.reduce((s, p) => s + p.points, 0) / 100, parts }
}

// Hands chosen to be instructive, not a complete defending range.
const HAND_POOL = [
  'K4o', '87s', '94o', '22', 'A5s', 'Q6o', '65s', '72o', 'K2s', 'T9o', 'JTs', '44', 'A2o', '94s',
  'T9s', 'K7o', '54s', 'Q8o', '87o', 'KQs', 'A8o', '66', 'Q4s', '65o', '86s', 'QJo', '72s', 'A2s',
] as const

const KIND_TEXT: Record<HandClass['kind'], string> = { pair: 'pocket pair', suited: 'suited', offsuit: 'offsuit' }

// ---------- Widgets ----------

function RealizationExplorer() {
  const [open, setOpen] = useState<OpenSize>(2.5)
  const [equity, setEquity] = useState(35)
  const [eqr, setEqr] = useState(70)
  const spot = bbSpot(open)
  const captured = realisedValue(equity / 100, eqr / 100, spot.pot)
  const net = captured - spot.call
  const need = equityNeeded(spot.call, spot.pot, eqr / 100)
  const tone = net > 0.005 ? 'good' : net < -0.005 ? 'bad' : undefined
  return (
    <Panel title="Realized value against the price" tag={<span className="tag">Interactive</span>}>
      <div className="grid-2">
        <div className="stack">
          <div>
            <div className="muted small" style={{ marginBottom: 4 }}>
              The button opens to
            </div>
            <Segmented label="Open size" value={open} onChange={setOpen} options={OPEN_OPTIONS} />
          </div>
          <Slider label="Your raw equity" value={equity} min={15} max={65} format={(v) => `${v}%`} onChange={setEquity} />
          <Slider
            label="Equity realization (EQR)"
            value={eqr}
            min={50}
            max={120}
            step={5}
            format={(v) => `${v}%`}
            onChange={setEqr}
          />
        </div>
        <div className="stack">
          <div className="stats">
            <Stat
              label="Your hand captures"
              value={bb(captured)}
              note={`${equity}% × ${eqr}% × ${spot.pot}bb`}
            />
            <Stat label="The call costs" value={bb(spot.call)} note={`final pot ${spot.pot}bb`} />
            <Stat
              label="Result of calling"
              value={`${signed(net)}bb`}
              tone={tone}
              note={tone === 'good' ? 'Call' : tone === 'bad' ? 'Fold' : 'Break-even'}
            />
            <Stat label="Raw equity needed" value={pct(need)} note={`pot odds alone: ${pct(spot.call / spot.pot)}`} />
          </div>
          <div>
            <div className="meter" aria-hidden>
              <span
                style={{ width: `${equity}%`, background: equity / 100 >= need ? 'var(--good)' : 'var(--bad)' }}
              />
              <div className="meter-mark" style={{ left: `${Math.min(100, need * 100)}%` }} />
            </div>
            <div className="muted small" style={{ marginTop: 4 }}>
              The marker is the raw equity you need. Lower the realization and it moves right: the same price demands a
              stronger hand.
            </div>
          </div>
        </div>
      </div>
    </Panel>
  )
}

function BigBlindDefence() {
  const [open, setOpen] = useState<OpenSize>(2.5)
  const [name, setName] = useState<string>(HAND_POOL[0])
  const [guess, setGuess] = useState<'call' | 'fold' | null>(null)

  const h = handClass(name)
  const hero = classCombos(h)[0]
  // Sampled once per hand, with a fixed seed so the same hand always shows the same number.
  const equity = useMemo(() => {
    const c = handClass(name)
    return handVsRange(classCombos(c)[0], BTN_COMBOS, [], { samples: 15000, rng: mulberry32(6000 + c.index) }).equity
  }, [name])
  const model = illustrativeEqr(h)

  const outcome = (size: number) => {
    const spot = bbSpot(size)
    const captured = realisedValue(equity, model.eqr, spot.pot)
    const net = captured - spot.call
    // Within 0.05bb of break-even the model is far too rough to call it either way.
    const verdict: 'call' | 'fold' | 'close' = net > 0.05 ? 'call' : net < -0.05 ? 'fold' : 'close'
    return { ...spot, captured, net, verdict, price: spot.call / spot.pot }
  }
  const now = outcome(open)
  const right = guess !== null && (now.verdict === 'close' || now.verdict === guess)
  const oddsSayCall = equity >= now.price

  const newHand = () => {
    let next: string = pick(HAND_POOL)
    while (next === name) next = pick(HAND_POOL)
    setName(next)
    setGuess(null)
  }

  return (
    <Panel title="Call or fold from the big blind?" tag={<span className="tag">Interactive</span>}>
      <p className="muted small" style={{ marginTop: 0 }}>
        The button raises, the small blind folds, and you are in the big blind. Decide first, then see the numbers. The
        only choices here are call and fold; re-raising and rake are ignored.
      </p>
      <div className="grid-2">
        <div className="stack">
          <div>
            <div className="muted small" style={{ marginBottom: 4 }}>
              The button opens to
            </div>
            <Segmented
              label="Open size"
              value={open}
              onChange={(v) => {
                setOpen(v)
                setGuess(null)
              }}
              options={OPEN_OPTIONS}
            />
          </div>
          <div className="btn-row" style={{ gap: 14 }}>
            <Cards cards={hero} size="lg" />
            <div>
              <div style={{ fontWeight: 700, fontSize: '1.15rem' }}>
                <code>{h.name}</code>
              </div>
              <div className="muted small">Your hand ({KIND_TEXT[h.kind]})</div>
            </div>
          </div>
          <div className="stats">
            <Stat label="Raw equity" value={pct(equity)} note="against the example range" />
            <Stat label="You must call" value={bb(now.call)} note={`final pot ${now.pot}bb`} />
            <Stat label="Pot odds ask for" value={pct(now.price)} note="call ÷ final pot" />
          </div>
        </div>
        <div>
          <RangeGrid range={BTN_RANGE} mini label="Example button opening range" />
          <p className="muted small" style={{ margin: '8px 0 0' }}>
            The opener’s range here ({pct(BTN_SHARE, 0)} of all hands) is an example button opening range, a placeholder
            until this site’s solved ranges are generated.
          </p>
        </div>
      </div>

      {guess === null ? (
        <div className="btn-row" style={{ marginTop: 14 }}>
          <button className="btn btn-primary" onClick={() => setGuess('call')}>
            Call
          </button>
          <button className="btn" onClick={() => setGuess('fold')}>
            Fold
          </button>
          <button className="btn btn-ghost" onClick={newHand}>
            Skip to another hand
          </button>
        </div>
      ) : (
        <div style={{ marginTop: 14 }}>
          <div className={`q-feedback ${right ? 'ok' : 'no'}`} role="status">
            <div className={`q-verdict ${right ? 'good' : 'bad'}`}>
              You said {guess} ·{' '}
              {now.verdict === 'close'
                ? 'the model has this close to break-even, so either answer is fine'
                : `the model says ${now.verdict}`}
            </div>
            <div className="stats" style={{ margin: '8px 0' }}>
              <Stat label="Illustrative EQR" value={pct(model.eqr)} note="a model, not solver output" />
              <Stat
                label="Realized value"
                value={bb(now.captured)}
                note={`${pct(equity)} × ${pct(model.eqr)} × ${now.pot}bb`}
              />
              <Stat label="Cost of calling" value={bb(now.call)} />
              <Stat
                label="Result of calling"
                value={`${signed(now.net)}bb`}
                tone={now.verdict === 'call' ? 'good' : now.verdict === 'fold' ? 'bad' : 'warn'}
                note={now.verdict === 'close' ? 'Close' : now.verdict === 'call' ? 'Call' : 'Fold'}
              />
            </div>
            <p style={{ margin: '8px 0' }}>
              {now.verdict === 'fold' && oddsSayCall && (
                <>
                  Pot odds alone say call: {pct(equity)} is above the {pct(now.price)} price. But at this realization
                  the hand captures only {bb(now.captured)} for a {bb(now.call)} call. This is the trap the module is
                  about.
                </>
              )}
              {now.verdict === 'fold' && !oddsSayCall && (
                <>
                  The hand does not even meet the raw price of {pct(now.price)}, and it realizes less than its equity on
                  top of that.
                </>
              )}
              {now.verdict === 'call' && (
                <>
                  The hand captures {bb(now.captured)} for a {bb(now.call)} call, so it keeps a profit after losing some
                  of its equity to being out of position.
                </>
              )}
              {now.verdict === 'close' && (
                <>
                  The hand captures {bb(now.captured)} for a {bb(now.call)} call. A gap this small is well inside the
                  error of a rough model.
                </>
              )}
            </p>
            <div className="grid-2">
              <div>
                <div className="muted small" style={{ marginBottom: 4 }}>
                  How the model built this EQR
                </div>
                <table className="data">
                  <tbody>
                    {model.parts.map((p, i) => (
                      <tr key={p.label}>
                        <td>{p.label}</td>
                        <td>{i === 0 ? `${p.points}%` : `${p.points > 0 ? '+' : '−'}${Math.abs(p.points)}`}</td>
                      </tr>
                    ))}
                    <tr className="hl">
                      <td>Illustrative EQR</td>
                      <td>{pct(model.eqr)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <div>
                <div className="muted small" style={{ marginBottom: 4 }}>
                  The same hand against each open size
                </div>
                <div className="table-scroll">
                  <table className="data">
                    <thead>
                      <tr>
                        <th>Open</th>
                        <th>Call</th>
                        <th>Final pot</th>
                        <th>Captures</th>
                        <th>Model says</th>
                      </tr>
                    </thead>
                    <tbody>
                      {OPEN_SIZES.map((size) => {
                        const o = outcome(size)
                        return (
                          <tr key={size} className={size === open ? 'hl' : undefined}>
                            <td>{size}bb</td>
                            <td>{bb(o.call)}</td>
                            <td>{bb(o.pot)}</td>
                            <td>{bb(o.captured)}</td>
                            <td className={o.verdict === 'call' ? 'good' : o.verdict === 'fold' ? 'bad' : 'warn'}>
                              {o.verdict === 'close' ? 'Close' : o.verdict === 'call' ? 'Call' : 'Fold'}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
          <div className="btn-row" style={{ marginTop: 12 }}>
            <button className="btn" onClick={newHand}>
              New hand
            </button>
          </div>
        </div>
      )}

      <p className="notice">
        The EQR figures in this panel come from a small illustrative model written for this lesson. It starts from a
        base value for playing out of position and adds or subtracts a few points for being suited, connected,
        high-carded or easily dominated. It is not solver output, and its verdicts are not GTO facts. Solved values
        will replace it later. The raw equity is real: it is computed against the example range shown.
      </p>
    </Panel>
  )
}

// ---------- Question generators ----------

const realizedValueQ: QuestionGenerator = (rng) => {
  const eq = pick([25, 30, 35, 40, 45, 50, 55], rng)
  const eqr = pick([60, 70, 80, 90, 110, 120], rng)
  const pot = pick([4.5, 5.5, 6.5, 8, 10, 12, 20], rng)
  const value = (eq * eqr * pot) / 10000
  const share = (eq * pot) / 100
  return {
    id: 'm6-realized-value',
    prompt: (
      <>
        A hand has {eq}% raw equity and realizes {eqr}% of it. The pot is {pot}bb. How many big blinds does the hand
        capture on average?
      </>
    ),
    answer: { kind: 'number', value: round(value, 2), tolerance: 0.05, unit: 'bb' },
    explain: (
      <>
        Equity × EQR × pot = {eq / 100} × {eqr / 100} × {pot} = <strong>{bb(value)}</strong>. Its raw share would be{' '}
        {eq / 100} × {pot} = {bb(share)}, so it wins {eqr > 100 ? 'more' : 'less'} than its share.
      </>
    ),
  }
}

const eqrFromValue: QuestionGenerator = (rng) => {
  const eq = pick([30, 40, 50, 60], rng)
  const eqr = pick([60, 70, 80, 90, 110, 120], rng)
  const pot = pick([5, 6, 8, 10, 12, 20], rng)
  const share = round((eq * pot) / 100, 2)
  const value = round((eq * eqr * pot) / 10000, 2)
  return {
    id: 'm6-eqr-from-value',
    prompt: (
      <>
        A hand has {eq}% raw equity in a {pot}bb pot. Over many hands it captures {value}bb of that pot on average.
        What is its equity realization?
      </>
    ),
    answer: { kind: 'number', value: eqr, tolerance: 1, unit: '%' },
    explain: (
      <>
        Its raw share is {eq / 100} × {pot} = {share}bb. It actually captures {value}bb. EQR = {value} ÷ {share} ={' '}
        <strong>{eqr}%</strong>, which is {eqr > 100 ? 'more' : 'less'} than its share.
      </>
    ),
  }
}

const NEED_SPOTS: { call: number; pot: number; text: string }[] = [
  {
    call: 1,
    pot: 4.5,
    text: 'The button opens to 2bb and the small blind folds. In the big blind you must call 1bb, making a final pot of 4.5bb.',
  },
  {
    call: 1.5,
    pot: 5.5,
    text: 'The button opens to 2.5bb and the small blind folds. In the big blind you must call 1.5bb, making a final pot of 5.5bb.',
  },
  {
    call: 2,
    pot: 6.5,
    text: 'The button opens to 3bb and the small blind folds. In the big blind you must call 2bb, making a final pot of 6.5bb.',
  },
  { call: 3, pot: 10, text: 'You must call 3bb, and the final pot after your call will be 10bb.' },
  { call: 4, pot: 12, text: 'You must call 4bb, and the final pot after your call will be 12bb.' },
  { call: 5, pot: 20, text: 'You must call 5bb, and the final pot after your call will be 20bb.' },
]

const equityNeededQ: QuestionGenerator = (rng) => {
  const spot = pick(NEED_SPOTS, rng)
  const eqr = pick([60, 70, 80, 90, 110], rng)
  const need = equityNeeded(spot.call, spot.pot, eqr / 100)
  return {
    id: 'm6-equity-needed',
    prompt: (
      <>
        {spot.text} You expect your hand to realize {eqr}% of its equity. Ignoring rake, what raw equity do you need for
        the call to break even?
      </>
    ),
    answer: { kind: 'number', value: round(need * 100, 1), tolerance: 1, unit: '%' },
    explain: (
      <>
        Call ÷ (EQR × final pot) = {spot.call} ÷ ({eqr / 100} × {spot.pot}) = {spot.call} ÷{' '}
        {round((eqr / 100) * spot.pot, 3)} = <strong>{pct(need)}</strong>. Pot odds alone would ask for{' '}
        {pct(spot.call / spot.pot)}.
      </>
    ),
  }
}

const bbPrice: QuestionGenerator = (rng) => {
  const spot = bbSpot(pick([2, 2.2, 2.5, 3, 3.5, 4], rng))
  const price = spot.call / spot.pot
  return {
    id: 'm6-bb-price',
    prompt: (
      <>
        The button opens to {spot.open}bb and the small blind folds. You are in the big blind with 1bb already posted.
        Going by pot odds alone, what raw equity do you need to call?
      </>
    ),
    answer: { kind: 'number', value: round(price * 100, 1), tolerance: 1, unit: '%' },
    explain: (
      <>
        You call {spot.call}bb more. The final pot is {spot.open} (the open) + 0.5 (small blind) + 1 (your blind) +{' '}
        {spot.call} (your call) = {spot.pot}bb. {spot.call} ÷ {spot.pot} = <strong>{pct(price)}</strong>. This is the
        price before equity realization is taken into account.
      </>
    ),
  }
}

const callOrFold: QuestionGenerator = (rng) => {
  const spot = bbSpot(pick(OPEN_SIZES, rng))
  const eqr = pick([60, 70, 80, 90, 100, 110], rng)
  const need = equityNeeded(spot.call, spot.pot, eqr / 100) * 100
  // At least five points clear of break-even, so rounding never decides the answer.
  const eq = Math.round(need + pick([-8, -6, -5, 5, 6, 8], rng))
  const captured = (eq * eqr * spot.pot) / 10000
  const call = captured > spot.call
  const price = (spot.call / spot.pot) * 100
  return {
    id: 'm6-call-or-fold',
    prompt: (
      <>
        The button opens to {spot.open}bb and the small blind folds. In the big blind you must call {spot.call}bb,
        making a final pot of {spot.pot}bb. Your hand has {eq}% raw equity and you expect it to realize {eqr}%. Ignoring
        rake, call or fold?
      </>
    ),
    answer: { kind: 'choice', options: ['Call', 'Fold'], correct: call ? 0 : 1 },
    explain: (
      <>
        Realized value = {eq / 100} × {eqr / 100} × {spot.pot} = {bb(captured)}. The call costs {bb(spot.call)}, so{' '}
        <strong>{call ? 'call' : 'fold'}</strong>.{' '}
        {!call && eq > price
          ? `Pot odds alone ask for only ${round(price, 1)}%, which ${eq}% beats. That is why raw equity misleads here.`
          : `At ${eqr}% realization you need ${spot.call} ÷ (${eqr / 100} × ${spot.pot}) = ${round(need, 1)}% raw equity.`}
      </>
    ),
  }
}

const SAME_SHARE = 'They realize the same share'

const realizesMore: QuestionGenerator = (rng) => {
  const kind = pick(['position', 'suited', 'dominated'] as const, rng)
  if (kind === 'position') {
    const hand = pick(['KJs', '98s', '66', 'ATo', 'QTs', '76s', 'A5s'], rng)
    return {
      id: 'm6-realizes-more',
      prompt: (
        <>
          The same hand, <code>{hand}</code>, in the same pot and with the same raw equity. Which realizes more of its
          equity?
        </>
      ),
      answer: choice(rng, `${hand} in position (acting last after the flop)`, [
        `${hand} out of position (acting first after the flop)`,
        SAME_SHARE,
      ]),
      explain: (
        <>
          <strong>In position.</strong> Acting last, you see what your opponent does before you decide. You can take
          free cards, keep the pot small with medium hands and bet when they show weakness. Out of position you get
          bluffed off hands that had equity. The raw equity is identical; only the realization changes.
        </>
      ),
    }
  }
  if (kind === 'suited') {
    const base = pick(['87', 'T9', '65', 'QJ', 'A5', 'K9', 'J8'], rng)
    return {
      id: 'm6-realizes-more',
      prompt: <>Both hands are in the big blind facing the same button open. Which realizes more of its equity?</>,
      answer: choice(rng, `${base}s (suited)`, [`${base}o (offsuit)`, SAME_SHARE]),
      explain: (
        <>
          <strong>{base}s.</strong> The suited hand makes flushes and flush draws. Those are strong enough to keep
          calling or to bet, so the hand reaches the river far more often. In raw equity the two are only about three
          points apart, but the suited hand realizes much more of it.
        </>
      ),
    }
  }
  const [good, weak] = pick(
    [
      ['87s', 'K4o'],
      ['76s', 'K3o'],
      ['98s', 'K5o'],
      ['65s', 'Q6o'],
    ] as const,
    rng,
  )
  return {
    id: 'm6-realizes-more',
    prompt: (
      <>
        Both hands are in the big blind facing a button open, and both have about the same raw equity against the
        opener’s range. Which realizes more of its equity?
      </>
    ),
    answer: choice(rng, `${good} (a suited connector)`, [`${weak} (a weak offsuit ${weak[0] === 'K' ? 'king' : 'queen'})`, SAME_SHARE]),
    explain: (
      <>
        <strong>{good}.</strong> It makes straights, flushes and strong draws that can continue against bets. {weak}{' '}
        mostly makes one pair with a weak kicker. That pair is often dominated, meaning the opponent holds the same pair
        with a better kicker, and it cannot stand pressure. Similar raw equity, very different realization.
      </>
    ),
  }
}

const FACTORS: { factor: string; raises: boolean; why: string }[] = [
  {
    factor: 'being out of position',
    raises: false,
    why: 'You act first on every street with less information. You get bluffed off hands that had equity and you cannot control the size of the pot.',
  },
  {
    factor: 'being in position',
    raises: true,
    why: 'You act last, so you see your opponent’s action first. You can take free cards, keep pots small with medium hands and bet when they show weakness.',
  },
  {
    factor: 'your hand being suited rather than offsuit',
    raises: true,
    why: 'Suited hands make flushes and flush draws, which are strong enough to continue against bets and to win big pots.',
  },
  {
    factor: 'your two cards being close in rank rather than far apart',
    raises: true,
    why: 'Connected cards make straights and straight draws, so the hand can continue on more boards.',
  },
  {
    factor: 'holding a dominated hand, such as a weak offsuit king',
    raises: false,
    why: 'When it pairs, a better kicker often has it beaten. It wins small pots and loses big ones.',
  },
  {
    factor: 'holding the stronger range of the two players',
    raises: true,
    why: 'The player with the stronger range can bet more often, and the other player has to fold hands that had equity.',
  },
  {
    factor: 'holding a medium-strength hand that cannot stand up to big bets',
    raises: false,
    why: 'It often has to fold before the river, giving up the equity it had.',
  },
  {
    factor: 'having only a weak draw, such as a gutshot with nothing else',
    raises: false,
    why: 'It rarely gets the right price to continue, so it usually folds before its outs can arrive.',
  },
  {
    factor: 'being able to make the nuts, the best possible hand',
    raises: true,
    why: 'Hands that can make the nuts win large pots when they hit and can continue with confidence as draws.',
  },
  {
    factor: 'a hand that connects with many different boards',
    raises: true,
    why: 'The more flops it can continue on, the less often it is forced to fold and give up its equity.',
  },
]

const factorDirection: QuestionGenerator = (rng) => {
  const f = pick(FACTORS, rng)
  return {
    id: 'm6-factor-direction',
    prompt: <>Does {f.factor} raise or lower equity realization?</>,
    answer: { kind: 'choice', options: ['Raises it', 'Lowers it'], correct: f.raises ? 0 : 1 },
    explain: (
      <>
        <strong>{f.raises ? 'Raises it' : 'Lowers it'}.</strong> {f.why}
      </>
    ),
  }
}

export const gate: QuestionGenerator[] = [
  realizedValueQ,
  equityNeededQ,
  bbPrice,
  callOrFold,
  realizesMore,
  factorDirection,
  eqrFromValue,
  equityNeededQ,
  callOrFold,
  realizesMore,
]

export const generators = {
  realizedValueQ,
  eqrFromValue,
  equityNeededQ,
  bbPrice,
  callOrFold,
  realizesMore,
  factorDirection,
}

// ---------- Lesson ----------

const TABLE_SPOTS = OPEN_SIZES.map(bbSpot)

export function Lesson() {
  return (
    <div className="lesson">
      <Section title="The problem with raw equity">
        <p>
          Module 1 defined <strong>equity</strong> as your share of the pot if all five board cards were dealt with no
          more betting. From here on we call that <strong>raw equity</strong>.
        </p>
        <p>
          Real hands are not played that way. After the first round there are three more betting rounds: the flop, the
          turn and the river. On each one you can be bet out of the pot before you see the next card, or you can win
          extra chips from a worse hand. So a hand can win more or less than its raw equity share.
        </p>
        <p>
          <strong>Equity realization</strong>, written <strong>EQR</strong>, measures the gap. It is the share of its
          raw equity that a hand actually turns into chips.
        </p>
        <Formula>EV = raw equity × EQR × pot</Formula>
        <p>
          Here EV means the chips the hand takes out of the pot on average. To see whether a call makes money, compare
          that number with what the call costs.
        </p>
        <ul>
          <li>
            <strong>EQR of 100%:</strong> the hand wins exactly its equity share.
          </li>
          <li>
            <strong>EQR below 100%:</strong> the hand wins less than its share. It is said to under-realize.
          </li>
          <li>
            <strong>EQR above 100%:</strong> the hand wins more than its share. It is said to over-realize.
          </li>
        </ul>
        <Callout kind="key" title="How can a hand win more than its share?">
          <p>
            Raw equity only counts who wins at showdown. A strong hand in a good spot also wins bets on later streets,
            and it makes opponents fold hands that would sometimes have won. Both add chips that raw equity does not
            count.
          </p>
        </Callout>
        <TryIt generators={[realizedValueQ, eqrFromValue]} />
      </Section>

      <Section title="The big-blind example">
        <p>
          The clearest case is the big blind facing an <strong>open</strong>, the first raise before the flop. You have
          already posted 1bb, so you get a discount on the call. Pot odds make calling look cheap. The catch is that you
          will be out of position for the rest of the hand.
        </p>
        <Worked
          title="Is 35% equity enough?"
          steps={[
            <>
              The button opens to 2.5bb and the small blind folds. You are in the big blind with 1bb posted, so you must
              call 1.5bb more.
            </>,
            <>If you call, the final pot is 2.5 + 0.5 + 1 + 1.5 = 5.5bb.</>,
            <>
              Pot odds say you need 1.5 ÷ 5.5 = <strong>27.3%</strong> raw equity.
            </>,
            <>Suppose your hand has 35% raw equity against the button’s range. That is above 27.3%. It looks like a call.</>,
            <>
              Now suppose the hand realizes only 70% of its equity. It captures 0.35 × 0.70 × 5.5 ={' '}
              <strong>1.35bb</strong>.
            </>,
            <>
              The call costs 1.5bb and wins back 1.35bb. That loses 0.15bb on average, so the hand is a{' '}
              <strong>fold</strong>.
            </>,
            <>
              At 70% realization you need 1.5 ÷ (0.70 × 5.5) = <strong>39.0%</strong> raw equity to break even, not
              27.3%.
            </>,
          ]}
        />
        <p>Setting realized value equal to the cost of the call gives the general rule:</p>
        <Formula>raw equity needed = call ÷ (EQR × final pot)</Formula>
        <Panel>
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>Button opens to</th>
                  {TABLE_SPOTS.map((s) => (
                    <th key={s.open}>{s.open}bb</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>You call</td>
                  {TABLE_SPOTS.map((s) => (
                    <td key={s.open}>{bb(s.call)}</td>
                  ))}
                </tr>
                <tr>
                  <td>Final pot</td>
                  {TABLE_SPOTS.map((s) => (
                    <td key={s.open}>{bb(s.pot)}</td>
                  ))}
                </tr>
                <tr>
                  <td>Raw equity needed by pot odds (EQR 100%)</td>
                  {TABLE_SPOTS.map((s) => (
                    <td key={s.open}>{pct(s.call / s.pot)}</td>
                  ))}
                </tr>
                <tr>
                  <td>Needed if the hand realizes 90%</td>
                  {TABLE_SPOTS.map((s) => (
                    <td key={s.open}>{pct(equityNeeded(s.call, s.pot, 0.9))}</td>
                  ))}
                </tr>
                <tr className="hl">
                  <td>Needed if the hand realizes 70%</td>
                  {TABLE_SPOTS.map((s) => (
                    <td key={s.open}>{pct(equityNeeded(s.call, s.pot, 0.7))}</td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
        </Panel>
        <p>
          The 70% and 90% rows are examples to show the arithmetic, not measured values. All of these numbers also
          ignore <strong>rake</strong>, the fee the house takes from the pot. Rake makes calling slightly worse again.
        </p>
        <RealizationExplorer />
        <TryIt generators={[bbPrice, equityNeededQ, callOrFold]} />
      </Section>

      <Section title="What raises and lowers realization">
        <p>
          EQR is not a fixed property of two cards. It depends on the situation and on how well the hand plays after
          the flop. These push it up:
        </p>
        <ul>
          <li>
            <strong>Being in position.</strong> You act last, so you see your opponent’s action before you choose. You
            can take a free card, keep the pot small with a medium hand, or bet when they show weakness.
          </li>
          <li>
            <strong>Being able to make the nuts.</strong> The nuts is the best possible hand on a given board. Suited
            cards make flushes, connected cards make straights, and high cards make the top pair. These hands win big
            pots when they hit, and as draws they are strong enough to continue against bets.
          </li>
          <li>
            <strong>Holding the stronger range.</strong> The player whose range is stronger overall can bet more often.
            The other player then has to fold hands that had equity.
          </li>
          <li>
            <strong>Playability on many boards.</strong> A hand that often flops a pair, a draw or both can continue on
            most flops. A hand that can stay in the pot gets to see more cards.
          </li>
        </ul>
        <p>These push it down:</p>
        <ul>
          <li>
            <strong>Being out of position.</strong> You act first with less information. You get bluffed off hands that
            had equity, and you cannot control the size of the pot.
          </li>
          <li>
            <strong>Offsuit and disconnected cards.</strong> With no flush or straight to make, the hand usually ends
            up with one pair or nothing. It has to fold to bets on most boards.
          </li>
          <li>
            <strong>Dominated hands.</strong> A hand is dominated when the opponent often holds the same top card with
            a better kicker. <code>K4o</code> that pairs its king is often behind a better king. It wins small pots
            when it is ahead and loses big ones when it is behind.
          </li>
          <li>
            <strong>Medium-strength hands that cannot stand pressure.</strong> Second pair may be the best hand on the
            flop, but it often has to fold to a turn or river bet. The equity it had is given up.
          </li>
          <li>
            <strong>Weak draws.</strong> A gutshot with nothing else rarely gets the right price to continue. It folds
            before its outs can arrive.
          </li>
        </ul>
        <Callout kind="note" title="Raw equity does not see any of this">
          <p>
            Against the example button range used below, <code>87s</code> and <code>K4o</code> both have about 40% raw
            equity. Raw equity treats them as the same hand. They are not: one makes straights and flushes, the other
            makes a weak pair of kings.
          </p>
        </Callout>
        <TryIt generators={[realizesMore, factorDirection]} />
      </Section>

      <Section title="Try it: defending the big blind">
        <p>
          Pick the opener’s size, look at your hand and its raw equity, and decide. Then compare your answer with the
          realized value. Watch for hands where pot odds say call and realized value says fold.
        </p>
        <BigBlindDefence />
      </Section>

      <Section title="What this means in practice">
        <ul>
          <li>
            <strong>Defend the big blind by realized value, not raw pot odds.</strong> Almost any two cards beat the
            raw price. Many of them still lose money, because out of position they realize too little.
          </li>
          <li>
            <strong>Suitedness matters more than it looks.</strong> Being suited adds only about three points of raw
            equity. It adds much more realized value, because flushes and flush draws can keep going when bets come.
          </li>
          <li>
            <strong>Position is worth real money.</strong> The same two cards are worth more on the button than in the
            blinds. That is why ranges get wider as position improves.
          </li>
          <li>
            <strong>This is a first pass.</strong> The EQR numbers in this module are illustrative. Module 12 comes back
            to equity realization with EVs taken from solver output.
          </li>
        </ul>
      </Section>

      <Section title="Before the quiz">
        <Misconceptions
          items={[
            {
              claim: 'If I have the pot odds, calling is correct.',
              truth: false,
              why: 'Pot odds compare the price with raw equity, which assumes no more betting. With betting still to come, a hand that under-realizes can meet the price and still lose money. Compare realized value (equity × EQR × pot) with the cost of the call.',
            },
            {
              claim: 'Raw equity changes depending on whether you are in or out of position.',
              truth: false,
              why: 'Raw equity only depends on the cards: your hand, the opponent’s range and the board. It is the same in or out of position. What changes is how much of it you realize.',
            },
            {
              claim: 'A hand can realize more than 100% of its equity.',
              truth: true,
              why: 'Strong hands played in position win extra bets on later streets and make opponents fold hands that had equity. Both add chips beyond the raw equity share.',
            },
            {
              claim: 'Suited hands are only about 2-3% better in raw equity, so being suited barely matters.',
              truth: false,
              why: 'The raw gap is small, but suited hands realize much more of their equity. Flushes and flush draws can continue against bets and win big pots, where the offsuit version has to fold.',
            },
          ]}
        />
        <div style={{ marginTop: 14 }}>
          <GateQuiz moduleId="m6" generators={gate} />
        </div>
      </Section>
    </div>
  )
}
