import { useState } from 'react'
import { pick } from '../../poker/cards'
import { bluffShare, bluffsPerValue, mdf, pct, round } from '../../poker/math'
import {
  akqDeals,
  akqEV,
  akqEquilibrium,
  bestBluffResponse,
  bestCallResponse,
  bluffFractionOfBets,
  clairvoyanceEV,
  clairvoyanceEquilibrium,
  clairvoyanceExploitability,
} from '../../poker/toygames'
import { GateQuiz, Misconceptions, TryIt } from '../../quiz/Quizzes'
import { type QuestionGenerator } from '../../quiz/types'
import { Slider, Stat } from '../../ui/controls'
import { Callout, Formula, Panel, Section, Worked } from '../../ui/lesson'

const POT = 100

// ---------- Widgets ----------

function ClairvoyanceExplorer() {
  const [betPct, setBetPct] = useState(100)
  const [valuePct, setValuePct] = useState(50)
  const [bluffPct, setBluffPct] = useState(20)
  const [callPct, setCallPct] = useState(80)
  const g = { pot: POT, bet: betPct, valueFraction: valuePct / 100 }
  const s = { bluffFreq: bluffPct / 100, callFreq: callPct / 100 }
  const ev = clairvoyanceEV(g, s)
  const eq = clairvoyanceEquilibrium(g)
  const x = clairvoyanceExploitability(g, s)
  const share = bluffFractionOfBets(g, s.bluffFreq)
  const need = bluffShare(g.pot, g.bet)
  const callResp = bestCallResponse(g, s.bluffFreq)
  const bluffResp = bestBluffResponse(g, s.callFreq)
  const snap = () => {
    setBluffPct(Math.round(eq.bluffFreq * 100))
    setCallPct(Math.round(eq.callFreq * 100))
  }
  return (
    <Panel title="Clairvoyance game explorer" tag={<span className="tag">Interactive</span>}>
      <div className="grid-2">
        <div className="stack">
          <div className="muted small">The game (pot is 100)</div>
          <Slider label="Bet size" value={betPct} min={25} max={300} step={5} format={(v) => `${v}% of pot`} onChange={setBetPct} />
          <Slider
            label="Bettor holds the nuts"
            value={valuePct}
            min={10}
            max={90}
            step={5}
            format={(v) => `${v}% of the time`}
            onChange={setValuePct}
          />
          <div className="muted small" style={{ marginTop: 6 }}>
            The strategies
          </div>
          <Slider
            label="Bettor bluffs with air"
            value={bluffPct}
            min={0}
            max={100}
            format={(v) => `${v}% of air hands`}
            onChange={setBluffPct}
          />
          <Slider
            label="Caller calls a bet"
            value={callPct}
            min={0}
            max={100}
            format={(v) => `${v}%`}
            onChange={setCallPct}
          />
          <div className="btn-row">
            <button className="btn btn-sm" onClick={snap}>
              Snap to equilibrium
            </button>
            <span className="muted small">
              Equilibrium: bluff {pct(eq.bluffFreq, 0)} of air, call {pct(eq.callFreq, 0)}
            </span>
          </div>
        </div>
        <div className="stack">
          <div className="stats">
            <Stat label="Bettor's EV" value={round(ev.bettor, 1)} note={`equilibrium ${round(eq.bettorEV, 1)}`} />
            <Stat label="Caller's EV" value={round(ev.caller, 1)} note={`equilibrium ${round(POT - eq.bettorEV, 1)}`} />
          </div>
          <div>
            <div className="slider-head">
              <span>Bluffs as a share of all bets</span>
              <span>
                {pct(share)} <span className="muted">· balanced at {pct(need)}</span>
              </span>
            </div>
            <div className="meter">
              <span style={{ width: `${share * 100}%`, background: 'var(--act-raise)' }} />
              <div className="meter-mark" style={{ left: `${need * 100}%` }} />
            </div>
          </div>
          <div className="callout" style={{ margin: 0 }}>
            <div className="callout-title">If the caller adapts</div>
            <p className="small" style={{ margin: 0 }}>
              {callResp.indifferent ? (
                <>The bluffing rate is balanced: calling and folding earn the same, so the caller has nothing to exploit.</>
              ) : callResp.callFreq === 1 ? (
                <>
                  There are too many bluffs. The caller should <strong>always call</strong>, and the bettor ends up{' '}
                  <strong className="bad">{round(x.bettorLoss, 1)}</strong> chips per hand below equilibrium.
                </>
              ) : (
                <>
                  There are too few bluffs. The caller should <strong>always fold</strong>, and the bettor ends up{' '}
                  <strong className="bad">{round(x.bettorLoss, 1)}</strong> chips per hand below equilibrium.
                </>
              )}
            </p>
          </div>
          <div className="callout" style={{ margin: 0 }}>
            <div className="callout-title">If the bettor adapts</div>
            <p className="small" style={{ margin: 0 }}>
              {bluffResp.indifferent ? (
                <>The calling rate is balanced: a bluff earns exactly as much as giving up.</>
              ) : bluffResp.bluffFreq === 1 ? (
                <>
                  The caller folds too much. The bettor should <strong>bluff every air hand</strong>, costing the caller{' '}
                  <strong className="bad">{round(x.callerLoss, 1)}</strong> chips per hand.
                </>
              ) : (
                <>
                  The caller calls too much. The bettor should <strong>never bluff</strong> and just get paid, costing
                  the caller <strong className="bad">{round(x.callerLoss, 1)}</strong> chips per hand.
                </>
              )}
            </p>
          </div>
        </div>
      </div>
    </Panel>
  )
}

type BotHand = 'nuts' | 'air'
interface Dealt {
  hand: BotHand
  bets: boolean
  action?: 'call' | 'fold'
}

function PlayTheCaller() {
  const g = { pot: POT, bet: 100, valueFraction: 0.5 }
  const [botBluff, setBotBluff] = useState(() => pick([0.15, 0.5, 0.85]))
  const deal = (bluff: number): Dealt => {
    const hand: BotHand = Math.random() < g.valueFraction ? 'nuts' : 'air'
    return { hand, bets: hand === 'nuts' || Math.random() < bluff }
  }
  const [hand, setHand] = useState<Dealt>(() => deal(botBluff))
  const [history, setHistory] = useState<Dealt[]>([])
  const [revealed, setRevealed] = useState(false)

  const resolved = !hand.bets || hand.action !== undefined
  const result = (d: Dealt) => (!d.bets ? POT : d.action === 'fold' ? 0 : d.hand === 'air' ? POT + g.bet : -g.bet)
  const act = (action: 'call' | 'fold') => setHand({ ...hand, action })
  const next = () => {
    setHistory((h) => [...h, hand])
    setHand(deal(botBluff))
  }
  const restart = () => {
    const b = pick([0.15, 0.5, 0.85])
    setBotBluff(b)
    setHistory([])
    setHand(deal(b))
    setRevealed(false)
  }

  const all = resolved ? [...history, hand] : history
  const faced = all.filter((d) => d.bets)
  const calls = faced.filter((d) => d.action === 'call').length
  const net = all.reduce((sum, d) => sum + result(d), 0)
  const alwaysCall = clairvoyanceEV(g, { bluffFreq: botBluff, callFreq: 1 }).caller
  const alwaysFold = clairvoyanceEV(g, { bluffFreq: botBluff, callFreq: 0 }).caller
  const best = bestCallResponse(g, botBluff)

  return (
    <Panel title="Play it: you hold the bluff-catcher" tag={<span className="tag">Interactive</span>}>
      <p className="muted small" style={{ marginTop: 0 }}>
        Pot 100. The bot holds the nuts half the time and nothing the other half. It always bets 100 with the nuts, and
        bluffs with nothing at a rate you do not know. Work out its leak from what you see.
      </p>
      <div className="grid-2">
        <div>
          <div className="panel" style={{ background: 'var(--surface-2)', textAlign: 'center' }}>
            {!hand.bets ? (
              <>
                <div style={{ fontSize: '1.1rem', fontWeight: 650 }}>The bot checks.</div>
                <div className="good">It had nothing. You win the pot: +100</div>
              </>
            ) : hand.action === undefined ? (
              <>
                <div style={{ fontSize: '1.1rem', fontWeight: 650 }}>The bot bets 100 into 100.</div>
                <div className="btn-row" style={{ justifyContent: 'center', marginTop: 10 }}>
                  <button className="btn" style={{ borderColor: 'var(--act-call)' }} onClick={() => act('call')}>
                    Call 100
                  </button>
                  <button className="btn" style={{ borderColor: 'var(--act-fold)' }} onClick={() => act('fold')}>
                    Fold
                  </button>
                </div>
              </>
            ) : (
              <>
                <div style={{ fontSize: '1.1rem', fontWeight: 650 }}>
                  The bot had {hand.hand === 'nuts' ? 'the nuts' : 'nothing'}.
                </div>
                <div className={result(hand) > 0 ? 'good' : result(hand) < 0 ? 'bad' : 'muted'}>
                  You {hand.action === 'call' ? 'called' : 'folded'}: {result(hand) > 0 ? '+' : ''}
                  {result(hand)}
                </div>
              </>
            )}
            {resolved && (
              <div style={{ marginTop: 10 }}>
                <button className="btn btn-primary" autoFocus onClick={next}>
                  Next hand
                </button>
              </div>
            )}
          </div>
        </div>
        <div className="stack">
          <div className="stats">
            <Stat label="Hands" value={all.length} />
            <Stat label="Bets faced" value={faced.length} note={faced.length ? `you called ${pct(calls / faced.length, 0)}` : undefined} />
            <Stat
              label="Chips per hand"
              value={all.length ? round(net / all.length, 1) : '–'}
              note="equilibrium earns 25"
            />
          </div>
          {!revealed ? (
            <button className="btn" disabled={faced.length < 12} onClick={() => setRevealed(true)}>
              {faced.length < 12 ? `Reveal the bot (after ${12 - faced.length} more bets)` : 'Reveal the bot'}
            </button>
          ) : (
            <div className="q-feedback ok">
              <div className="q-verdict">The bot bluffed {pct(botBluff, 0)} of its air hands.</div>
              <div>
                A balanced bot would bluff 50% here.{' '}
                {best.indifferent ? (
                  <>This one was balanced, so calling and folding earn the same 25 per hand. Nothing to exploit.</>
                ) : best.callFreq === 1 ? (
                  <>
                    It bluffs too much: <strong>always call</strong> earns {round(alwaysCall, 1)} per hand, against{' '}
                    {round(alwaysFold, 1)} for always folding.
                  </>
                ) : (
                  <>
                    It bluffs too little: <strong>always fold</strong> earns {round(alwaysFold, 1)} per hand, against{' '}
                    {round(alwaysCall, 1)} for always calling.
                  </>
                )}
              </div>
              <div className="btn-row" style={{ marginTop: 8 }}>
                <button className="btn btn-sm" onClick={restart}>
                  New bot
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </Panel>
  )
}

function AkqExplorer() {
  const [betPct, setBetPct] = useState(50)
  const [bluff, setBluff] = useState(10)
  const [call, setCall] = useState(60)
  const g = { pot: POT, bet: betPct }
  const s = { bluffQ: bluff / 100, callK: call / 100 }
  const eq = akqEquilibrium(g)
  const deals = akqDeals(g, s)
  const ev = akqEV(g, s)
  const eqEV = akqEV(g, eq)
  const p2Best = Math.min(akqEV(g, { ...s, callK: 0 }), akqEV(g, { ...s, callK: 1 }))
  const p1Best = Math.max(akqEV(g, { ...s, bluffQ: 0 }), akqEV(g, { ...s, bluffQ: 1 }))
  return (
    <Panel title="AKQ game explorer" tag={<span className="tag">Interactive</span>}>
      <div className="grid-2">
        <div className="stack">
          <Slider label="Bet size (pot is 100)" value={betPct} min={10} max={100} step={5} format={(v) => `${v}`} onChange={setBetPct} />
          <Slider label="Player 1 bluffs a Queen" value={bluff} min={0} max={100} format={(v) => `${v}%`} onChange={setBluff} />
          <Slider label="Player 2 calls with a King" value={call} min={0} max={100} format={(v) => `${v}%`} onChange={setCall} />
          <div className="btn-row">
            <button
              className="btn btn-sm"
              onClick={() => {
                setBluff(Math.round(eq.bluffQ * 100))
                setCall(Math.round(eq.callK * 100))
              }}
            >
              Snap to equilibrium
            </button>
            <span className="muted small">
              Equilibrium: bluff {pct(eq.bluffQ, 0)}, call {pct(eq.callK, 0)}
            </span>
          </div>
          <div className="stats">
            <Stat label="Player 1's EV" value={round(ev, 1)} note={`equilibrium ${round(eqEV, 1)}`} />
            <Stat
              label="If player 2 adapts"
              value={round(p2Best, 1)}
              tone={p2Best < eqEV - 0.05 ? 'bad' : undefined}
              note="player 1's EV"
            />
            <Stat
              label="If player 1 adapts"
              value={round(p1Best, 1)}
              tone={p1Best > eqEV + 0.05 ? 'good' : undefined}
              note="player 1's EV"
            />
          </div>
        </div>
        <div className="table-scroll">
          <table className="data">
            <thead>
              <tr>
                <th>P1</th>
                <th>P2</th>
                <th style={{ textAlign: 'left' }}>What happens</th>
                <th>P1's EV</th>
              </tr>
            </thead>
            <tbody>
              {deals.map((d) => (
                <tr key={d.p1 + d.p2}>
                  <td>{d.p1}</td>
                  <td style={{ textAlign: 'left' }}>{d.p2}</td>
                  <td style={{ textAlign: 'left' }} className="muted">
                    {d.line}
                  </td>
                  <td>{round(d.p1EV, 1)}</td>
                </tr>
              ))}
              <tr className="hl">
                <td colSpan={3}>Average over the six deals</td>
                <td>{round(ev, 1)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </Panel>
  )
}

function PolarEvTable() {
  const rows = [0, 33, 50, 100, 200, 500]
  return (
    <Panel>
      <div className="table-scroll">
        <table className="data">
          <thead>
            <tr>
              <th>Bet size</th>
              {rows.map((b) => (
                <th key={b}>{b === 0 ? 'Check' : `${b}% pot`}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Bettor's EV (pot 100, nuts half the time)</td>
              {rows.map((b) => (
                <td key={b}>
                  {b === 0
                    ? '50.0'
                    : clairvoyanceEquilibrium({ pot: POT, bet: (b === 33 ? 100 / 3 : b), valueFraction: 0.5 }).bettorEV.toFixed(1)}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
    </Panel>
  )
}

// ---------- Question generators ----------

const SIZES: { pot: number; bet: number; ns: number[] }[] = [
  { pot: 100, bet: 50, ns: [6, 9, 12, 15, 18] },
  { pot: 100, bet: 100, ns: [6, 8, 10, 12, 20] },
  { pot: 100, bet: 200, ns: [6, 9, 12, 15] },
  { pot: 150, bet: 50, ns: [8, 12, 16, 20] },
  { pot: 60, bet: 90, ns: [5, 10, 15, 20] },
]

const bluffCombos: QuestionGenerator = (rng) => {
  const sz = pick(SIZES, rng)
  const n = pick(sz.ns, rng)
  const bluffs = n * bluffsPerValue(sz.pot, sz.bet)
  return {
    id: 'm4-bluff-combos',
    prompt: (
      <>
        On the river you bet {sz.bet} into {sz.pot} with a polarized range that has {n} value combos. How many bluff
        combos keep you balanced?
      </>
    ),
    answer: { kind: 'number', value: round(bluffs, 1), tolerance: 0.3 },
    explain: (
      <>
        Bluffs per value hand = bet ÷ (pot + bet) = {sz.bet} ÷ {sz.pot + sz.bet} = {round(bluffsPerValue(sz.pot, sz.bet), 3)}.
        Times {n} value combos = <strong>{round(bluffs, 1)}</strong>.
      </>
    ),
  }
}

const callFrequency: QuestionGenerator = (rng) => {
  const sz = pick(SIZES, rng)
  const c = mdf(sz.pot, sz.bet)
  return {
    id: 'm4-call-frequency',
    prompt: (
      <>
        In the clairvoyance game the bettor bets {sz.bet} into {sz.pot}. How often must the bluff-catcher call to make
        the bettor indifferent to bluffing?
      </>
    ),
    answer: { kind: 'number', value: round(c * 100, 1), tolerance: 1, unit: '%' },
    explain: (
      <>
        A bluff risks {sz.bet} to win {sz.pot}, so it breaks even when it gets called pot ÷ (pot + bet) = {sz.pot} ÷{' '}
        {sz.pot + sz.bet} = <strong>{pct(c)}</strong> of the time.
      </>
    ),
  }
}

const bluffShareOfBets: QuestionGenerator = (rng) => {
  const sz = pick(SIZES, rng)
  const share = bluffShare(sz.pot, sz.bet)
  return {
    id: 'm4-bluff-share',
    prompt: (
      <>
        You bet {sz.bet} into {sz.pot} on the river with a balanced polarized range. What share of your betting range is
        bluffs?
      </>
    ),
    answer: { kind: 'number', value: round(share * 100, 1), tolerance: 1, unit: '%' },
    explain: (
      <>
        The caller is offered {sz.bet} ÷ {sz.pot + 2 * sz.bet} = {pct(share)}. To make them indifferent, exactly that
        share of your bets must be bluffs: <strong>{pct(share)}</strong>.
      </>
    ),
  }
}

const polarEV: QuestionGenerator = (rng) => {
  const bet = pick([50, 100, 200], rng)
  const v = pick([0.3, 0.4, 0.5], rng)
  const ev = clairvoyanceEquilibrium({ pot: POT, bet, valueFraction: v }).bettorEV
  return {
    id: 'm4-polar-ev',
    prompt: (
      <>
        Clairvoyance game, pot 100. The bettor holds the nuts {v * 100}% of the time and bets {bet}. Both players play
        the equilibrium. What is the bettor’s EV, in chips?
      </>
    ),
    answer: { kind: 'number', value: round(ev, 1), tolerance: 1 },
    explain: (
      <>
        Bluffs break even, so all the profit comes from value hands: each wins the pot plus a call {pct(mdf(POT, bet), 0)}{' '}
        of the time. {v} × (100 + {round(mdf(POT, bet), 3)} × {bet}) = <strong>{round(ev, 1)}</strong>. Checking would
        earn only {v * 100}.
      </>
    ),
  }
}

const callerResponse: QuestionGenerator = (rng) => {
  const sz = pick(SIZES, rng)
  const need = bluffShare(sz.pot, sz.bet) * 100
  const off = pick([-12, -8, 8, 12], rng)
  const actual = Math.max(2, Math.round(need + off))
  const tooMany = actual > need
  return {
    id: 'm4-caller-response',
    prompt: (
      <>
        Your opponent bets {sz.bet} into {sz.pot} on the river. You hold a bluff-catcher and know that {actual}% of
        their betting range is bluffs. What is your best play?
      </>
    ),
    answer: {
      kind: 'choice',
      options: ['Always call', 'Always fold', `Call exactly ${pct(mdf(sz.pot, sz.bet), 0)} of the time`],
      correct: tooMany ? 0 : 1,
    },
    explain: (
      <>
        You need to win {round(need, 1)}% of the time. With {actual}% bluffs, calling is{' '}
        {tooMany ? 'profitable every time' : 'a loser every time'}, so <strong>{tooMany ? 'always call' : 'always fold'}</strong>.
        Mixing is only right when the bettor is exactly balanced.
      </>
    ),
  }
}

const bettorResponse: QuestionGenerator = (rng) => {
  const sz = pick(SIZES, rng)
  const need = mdf(sz.pot, sz.bet) * 100
  const off = pick([-15, -10, 10, 15], rng)
  const actual = Math.min(98, Math.max(2, Math.round(need + off)))
  const overfold = actual < need
  return {
    id: 'm4-bettor-response',
    prompt: (
      <>
        You can bet {sz.bet} into {sz.pot} on the river. Your opponent calls such bets {actual}% of the time. You hold a
        hand that cannot win at showdown. What is your best play?
      </>
    ),
    answer: { kind: 'choice', options: ['Always bluff', 'Never bluff', 'Bluff half the time'], correct: overfold ? 0 : 1 },
    explain: (
      <>
        A bluff breaks even when called {round(need, 1)}% of the time. At {actual}% they call{' '}
        {overfold ? 'too rarely, so every bluff profits' : 'too often, so every bluff loses'}:{' '}
        <strong>{overfold ? 'always bluff' : 'never bluff'}</strong>, and against a caller like this, bet your value
        hands {overfold ? 'knowing you will be paid less often' : 'for as much as they will pay'}.
      </>
    ),
  }
}

const akqNumbers: QuestionGenerator = (rng) => {
  const bet = pick([25, 50, 100], rng)
  const eq = akqEquilibrium({ pot: POT, bet })
  const askBluff = rng() < 0.5
  return {
    id: 'm4-akq',
    prompt: askBluff ? (
      <>AKQ game, pot 100, bet {bet}. At equilibrium, how often does player 1 bluff with a Queen?</>
    ) : (
      <>AKQ game, pot 100, bet {bet}. At equilibrium, how often does player 2 call with a King?</>
    ),
    answer: { kind: 'number', value: round((askBluff ? eq.bluffQ : eq.callK) * 100, 1), tolerance: 1, unit: '%' },
    explain: askBluff ? (
      <>
        The Queen bluffs so that the King is indifferent to calling: bet ÷ (pot + bet) = {bet} ÷ {POT + bet} ={' '}
        <strong>{pct(eq.bluffQ)}</strong>. That is one bluff for every (pot + bet) ÷ bet Aces.
      </>
    ) : (
      <>
        A bluffing Queen must be called pot ÷ (pot + bet) = {pct(mdf(POT, bet))} of the time. Against a Queen, player
        2 holds an Ace half the time and always calls with it, so Kings only need to call (pot − bet) ÷ (pot + bet) ={' '}
        <strong>{pct(eq.callK)}</strong>.
      </>
    ),
  }
}

const CLAIMS: { claim: string; truth: boolean; why: string }[] = [
  {
    claim: 'At equilibrium, a river bluff makes a profit compared with giving up.',
    truth: false,
    why: 'The caller defends just often enough that a bluff earns exactly the same as checking. Bluffs exist to get your value hands paid.',
  },
  {
    claim: 'At equilibrium, a pure bluff-catcher earns the same by calling as by folding.',
    truth: true,
    why: 'The bettor bluffs just often enough to make the call break even. A bluff-catcher’s profit comes from the times the bettor checks.',
  },
  {
    claim: 'The bigger the bet, the larger the share of bluffs a balanced betting range contains.',
    truth: true,
    why: 'Bluff share = bet ÷ (pot + 2 × bet): 25% for a half-pot bet, 33% for a pot bet, 40% for twice the pot.',
  },
  {
    claim: 'The bigger the bet, the more often the bluff-catcher should call.',
    truth: false,
    why: 'Calling frequency = pot ÷ (pot + bet), which falls as the bet grows: 67% against half pot, 50% against pot, 33% against twice the pot.',
  },
  {
    claim: 'In the AKQ game, the King calls less often than pot ÷ (pot + bet) because the Aces already do some of the calling.',
    truth: true,
    why: 'The defence frequency applies to the whole range facing the bet. Aces always call, so Kings only need to make up the difference.',
  },
  {
    claim: 'A perfectly polarized range earns more by betting bigger, as long as it has enough bluffs.',
    truth: true,
    why: 'Bluffs always break even, and value hands get paid a larger bet. The caller calls less often, but not enough less to offset the bigger bet.',
  },
]

const claim: QuestionGenerator = (rng) => {
  const c = pick(CLAIMS, rng)
  return {
    id: 'm4-claim',
    prompt: (
      <>
        True or false? <em>{c.claim}</em>
      </>
    ),
    answer: { kind: 'boolean', correct: c.truth },
    explain: c.why,
  }
}

export const gate: QuestionGenerator[] = [
  bluffCombos,
  callFrequency,
  bluffShareOfBets,
  polarEV,
  callerResponse,
  bettorResponse,
  akqNumbers,
  claim,
  claim,
  bluffCombos,
]

export const generators = {
  bluffCombos,
  callFrequency,
  bluffShareOfBets,
  polarEV,
  callerResponse,
  bettorResponse,
  akqNumbers,
  claim,
}

export function Lesson() {
  return (
    <div className="lesson">
      <Section title="Why play toy games?">
        <p>
          Real poker is too big to reason about directly. A <strong>toy game</strong> strips it down to one decision so
          you can solve it by hand and see <em>why</em> the answer is what it is. The patterns you find here (how often
          to bluff, how often to call, why some ranges bet big) are the same ones solvers produce in full-size spots.
        </p>
      </Section>

      <Section title="The clairvoyance game">
        <p>It is the river. The pot is P, and one bet of size B is allowed.</p>
        <ul>
          <li>
            The <strong>bettor</strong> knows exactly where they stand: they hold either the nuts or air (a hand that
            always loses). Their range is perfectly <strong>polarized</strong>.
          </li>
          <li>
            The <strong>caller</strong> always holds a <strong>bluff-catcher</strong>: it beats air and loses to the
            nuts. The caller can only call or fold.
          </li>
        </ul>
        <p>
          The bettor always bets the nuts. The questions are how often to bluff with air, and how often the caller
          should call. Each side’s answer comes from making the <em>other</em> side indifferent.
        </p>
        <h3>How often to bluff</h3>
        <p>
          If the bettor never bluffs, the caller folds every time and the nuts never get paid. If the bettor always
          bluffs, the caller calls every time. In between is the rate where the caller’s call exactly breaks even. The
          caller risks B to win P + B, so a call breaks even when bluffs make up B ÷ (P + 2B) of the bets:
        </p>
        <Formula>bluffs per value hand = B ÷ (P + B) &nbsp;&nbsp;·&nbsp;&nbsp; bluff share of all bets = B ÷ (P + 2B)</Formula>
        <h3>How often to call</h3>
        <p>
          If the caller always folds, every bluff wins. If the caller always calls, no bluff does. The caller’s
          equilibrium rate makes a bluff break even. A bluff risks B to win P:
        </p>
        <Formula>calling frequency = P ÷ (P + B)</Formula>
        <Worked
          title="A pot-sized bet"
          steps={[
            <>The pot is 100 and the bet is 100. The bettor has 10 value combos.</>,
            <>Bluffs per value hand = 100 ÷ (100 + 100) = 0.5, so the bettor adds 5 bluff combos.</>,
            <>Check: 5 bluffs out of 15 bets is 33.3%, exactly the equity a caller needs against a pot-sized bet.</>,
            <>
              The caller calls 100 ÷ (100 + 100) = <strong>50%</strong> of the time. A bluff then wins 100 half the time
              and loses 100 half the time: break-even, as intended.
            </>,
          ]}
        />
        <ClairvoyanceExplorer />
        <p className="muted small">
          Try pushing one slider away from equilibrium and watch the two “adapts” boxes. Any imbalance hands the other
          player a simple, extreme counter: always call, always fold, always bluff or never bluff.
        </p>
        <TryIt generators={[bluffCombos, callFrequency, bluffShareOfBets]} />
      </Section>

      <Section title="Find the leak">
        <p>
          Now sit in the caller’s seat against a bot. One version of the bot is balanced; the others bluff far too
          rarely or far too often. Your result against a balanced bot does not depend on what you do. Against the
          others, one of “always call” or “always fold” is clearly best.
        </p>
        <PlayTheCaller />
        <TryIt generators={[callerResponse, bettorResponse]} />
      </Section>

      <Section title="Why polarized ranges bet big">
        <p>
          At equilibrium the bluffs break even, so the bettor’s whole profit comes from value hands being called. A
          bigger bet is called less often, but the extra size more than makes up for it:
        </p>
        <Formula>bettor's EV = nuts% × P × (P + 2B) ÷ (P + B)</Formula>
        <PolarEvTable />
        <p>
          With the nuts half the time, checking earns 50, a pot-sized bet 75, and a bet of twice the pot 83.3. In this
          game the best size is all-in.
        </p>
        <Callout kind="warn" title="What stops this in real poker">
          <p>
            The caller in this game can never hold a hand that beats the bettor’s value. Real callers sometimes do (a{' '}
            <strong>trap</strong>). The more traps the caller may have, the smaller the best bet becomes, because huge
            bets with second-best “value” hands start losing to them. Who holds more of the very strongest hands is
            called the <strong>nut advantage</strong>, and it is the main driver of bet size. Module 9 returns to it.
          </p>
        </Callout>
        <TryIt generators={[polarEV]} />
      </Section>

      <Section title="The AKQ game">
        <p>
          A three-card deck: one Ace, one King, one Queen. Each player gets one card. Player 1 may bet or check; player
          2 may only call or fold. Several plays are obvious:
        </p>
        <ul>
          <li>Player 1 always bets an Ace (the nuts) and always checks a King (a bet only gets called by better).</li>
          <li>Player 2 always calls with an Ace and always folds a Queen.</li>
        </ul>
        <p>
          That leaves two real decisions: how often player 1 bluffs a <strong>Queen</strong>, and how often player 2
          calls with a <strong>King</strong>. It is the clairvoyance game again, with one twist.
        </p>
        <Formula>Queen bluffs B ÷ (P + B) &nbsp;&nbsp;·&nbsp;&nbsp; King calls (P − B) ÷ (P + B)</Formula>
        <p>
          The King calls <em>less</em> than P ÷ (P + B). When player 1 holds a Queen, player 2 holds an Ace or a King
          equally often, and the Aces always call. Add the two together and a bluffing Queen still gets called exactly
          P ÷ (P + B) of the time.
        </p>
        <Callout kind="key" title="Defence is a property of the range">
          <p>
            No single hand has to call at the “required” frequency. Your strongest hands call first, and bluff-catchers
            fill in only what is left. Module 5 builds this into the idea of minimum defence frequency.
          </p>
        </Callout>
        <AkqExplorer />
        <TryIt generators={[akqNumbers]} />
      </Section>

      <Section title="Before the quiz">
        <Misconceptions items={CLAIMS.slice(0, 4)} />
        <div style={{ marginTop: 14 }}>
          <GateQuiz moduleId="m4" generators={gate} />
        </div>
      </Section>
    </div>
  )
}
