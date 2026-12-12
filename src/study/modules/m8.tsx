import { useState, type ReactNode } from 'react'
import { pick, type Rng } from '../../poker/cards'
import { PF_SPOTS } from '../../postflop/load'
import { HAND_TYPES, HAND_TYPE_LABEL, type FlopSummary, type HandType, type NodeSummary, type PostflopSummary, type SpotSummaryPf } from '../../postflop/summary'
import { GateQuiz, Misconceptions, TryIt } from '../../quiz/Quizzes'
import { choice, type QuestionGenerator } from '../../quiz/types'
import { Cards } from '../../ui/cards'
import { Segmented } from '../../ui/controls'
import { Callout, Formula, Panel, Section, Worked } from '../../ui/lesson'
import summaryJson from '../data/postflop-summary.json'

// Every number in this module comes from the solved flop library, summarised in
// src/study/data/postflop-summary.json (built by src/postflop/summary.test.ts).

const S = summaryJson as unknown as PostflopSummary
const spotOf = (id: string) => S.spots.find((s) => s.id === id)!
const BTN = spotOf('srp-btn-bb')
const p0 = (x: number) => `${Math.round(x * 100)}%`

// ---------- Data helpers ----------

const RANKS = '23456789TJQKA'
const rankAt = (flop: string, i: number) => RANKS.indexOf(flop[i * 2])
const suitAt = (flop: string, i: number) => flop[i * 2 + 1]

export type Texture = 'ace' | 'broadway' | 'middle' | 'low' | 'paired' | 'monotone'
const TEXTURES: Texture[] = ['ace', 'broadway', 'middle', 'low', 'paired', 'monotone']
const TEXTURE_LABEL: Record<Texture, string> = {
  ace: 'Ace-high',
  broadway: 'King- or queen-high',
  middle: 'Jack- to nine-high',
  low: 'Eight-high or lower',
  paired: 'Paired',
  monotone: 'Monotone (one suit)',
}

export function textureOf(flop: string): Texture {
  const ranks = [0, 1, 2].map((i) => rankAt(flop, i))
  const suits = new Set([0, 1, 2].map((i) => suitAt(flop, i)))
  if (suits.size === 1) return 'monotone'
  if (new Set(ranks).size < 3) return 'paired'
  const high = Math.max(...ranks)
  if (high === 12) return 'ace'
  if (high >= 10) return 'broadway'
  if (high >= 7) return 'middle'
  return 'low'
}

/** The parts of a node summary every node has. */
type Acts = Pick<NodeSummary, 'actions' | 'freq'>
const checkIdx = (n: Acts) => n.actions.indexOf('check')
const betShare = (n: Acts) => 1 - (checkIdx(n) >= 0 ? n.freq[checkIdx(n)] : 0)
/** Share of the range using each bet size, by label ("bet 33" → 33). */
function sizes(n: Acts): { size: number; freq: number }[] {
  return n.actions.map((a, i) => ({ a, f: n.freq[i] })).filter((x) => x.a.startsWith('bet')).map((x) => ({ size: Number(x.a.split(' ')[1]), freq: x.f }))
}
const smallBet = (n: Acts) => sizes(n).sort((a, b) => a.size - b.size)[0]
const bigBet = (n: Acts) => sizes(n).sort((a, b) => b.size - a.size)[0]
const foldShare = (n: Acts) => (n.actions.indexOf('fold') >= 0 ? n.freq[n.actions.indexOf('fold')] : 0)
const raiseShare = (n: Acts) => n.actions.reduce((s, a, i) => s + (a.startsWith('raise') || a === 'allin' ? n.freq[i] : 0), 0)

/** Share-weighted average of a per-flop number over some flops. */
function avg(flops: FlopSummary[], f: (x: FlopSummary) => number): number {
  const w = flops.reduce((s, x) => s + x.share, 0)
  return flops.reduce((s, x) => s + x.share * f(x), 0) / w
}
const byTexture = (spot: SpotSummaryPf, t: Texture) => spot.flops.filter((f) => textureOf(f.flop) === t)

/** How a hand type plays when checked to, averaged over flops by how much of the range it is. */
function typePlay(spot: SpotSummaryPf, t: HandType): { share: number; bet: number } {
  let w = 0
  let bet = 0
  let share = 0
  let sw = 0
  for (const f of spot.flops) {
    const n = f.ipVsCheck
    const x = n.byType[t]
    sw += f.share
    share += f.share * x.share
    const weight = f.share * x.share
    w += weight
    bet += weight * (1 - (checkIdx(n) >= 0 ? x.freq[checkIdx(n)] : 0))
  }
  return { share: share / sw, bet: w ? bet / w : 0 }
}

const BAND = (x: number) => (x < 0.4 ? 'Less than 40% of the time' : x <= 0.7 ? 'Between 40% and 70%' : 'More than 70% of the time')
const BANDS = ['Less than 40% of the time', 'Between 40% and 70%', 'More than 70% of the time']

// ---------- Interactive: flop explorer ----------

const SPOT_IDS = S.spots.map((s) => s.id)

function Bar({ parts }: { parts: { label: string; value: number; colour: string }[] }) {
  return (
    <div className="pf-bar" role="img" aria-label={parts.map((p) => `${p.label} ${p0(p.value)}`).join(', ')}>
      {parts
        .filter((p) => p.value > 0.005)
        .map((p) => (
          <span key={p.label} style={{ width: `${p.value * 100}%`, background: p.colour }} title={`${p.label} ${p0(p.value)}`}>
            {p.value >= 0.12 ? `${p.label} ${p0(p.value)}` : ''}
          </span>
        ))}
    </div>
  )
}

function nodeParts(n: Acts) {
  const bets = n.actions.map((a, i) => ({ a, i })).filter((x) => x.a.startsWith('bet') || x.a.startsWith('raise'))
  const shades = ['var(--act-raise)', 'color-mix(in srgb, var(--act-raise) 65%, #5a0f12)']
  return n.actions.map((a, i) => ({
    label: a === 'check' ? 'Check' : a === 'call' ? 'Call' : a === 'fold' ? 'Fold' : a === 'allin' ? 'All-in' : a.startsWith('bet') ? `Bet ${a.split(' ')[1]}%` : `Raise`,
    value: n.freq[i],
    colour:
      a === 'check' || a === 'call'
        ? 'var(--act-call)'
        : a === 'fold'
          ? 'var(--act-fold)'
          : a === 'allin'
            ? 'var(--act-allin)'
            : shades[Math.min(1, bets.findIndex((b) => b.i === i))],
  }))
}

function FlopExplorer() {
  const [spotId, setSpotId] = useState(BTN.id)
  const spot = spotOf(spotId)
  const [flop, setFlop] = useState('AsKh7d')
  const f = spot.flops.find((x) => x.flop === flop) ?? spot.flops[0]
  const n = f.ipVsCheck
  const link = `#/solver?${new URLSearchParams({ pf: spot.id, f: f.flop, pl: 'x' }).toString()}`
  return (
    <Panel title="Flop explorer" tag={<span className="tag">{spot.flops.length} solved flops</span>}>
      <div className="stack">
        <Segmented
          value={spotId}
          onChange={setSpotId}
          options={SPOT_IDS.map((id) => ({ value: id, label: PF_SPOTS.find((s) => s.id === id)?.label ?? id }))}
        />
        <div className="btn-row">
          <select className="field" value={f.flop} onChange={(e) => setFlop(e.target.value)} aria-label="Flop">
            {TEXTURES.map((t) => (
              <optgroup key={t} label={TEXTURE_LABEL[t]}>
                {byTexture(spot, t).map((x) => (
                  <option key={x.flop} value={x.flop}>
                    {x.flop.match(/../g)!.join(' ')}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          <button className="btn btn-sm" onClick={() => setFlop(pick(spot.flops).flop)}>
            Random flop
          </button>
          <Cards cards={f.flop} />
        </div>
        <div className="small">
          <div className="muted">
            {spot.oop} acts first: <strong>{p0(betShare(f.oop))}</strong> bets.
          </div>
          <Bar parts={nodeParts(f.oop)} />
        </div>
        <div className="small">
          <div className="muted">
            {spot.ip} when {spot.oop} checks: <strong>{p0(betShare(n))}</strong> bets.
          </div>
          <Bar parts={nodeParts(n)} />
        </div>
        {f.oopVsBet && (
          <div className="small">
            <div className="muted">
              {spot.oop} facing the smallest bet: folds <strong>{p0(foldShare(f.oopVsBet))}</strong>.
            </div>
            <Bar parts={nodeParts(f.oopVsBet)} />
          </div>
        )}
        <div className="table-scroll">
          <table className="data">
            <thead>
              <tr>
                <th />
                <th>Equity</th>
                <th>Two pair or better</th>
                <th>Top pair or better</th>
              </tr>
            </thead>
            <tbody>
              {[spot.oop, spot.ip].map((name, p) => (
                <tr key={name}>
                  <td>{name}</td>
                  <td>{p0(f.equity[p])}</td>
                  <td>{p0(f.strong[p])}</td>
                  <td>{p0(f.topPlus[p])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="table-scroll">
          <table className="data">
            <thead>
              <tr>
                <th>{spot.ip}’s hands when checked to</th>
                <th>Share of range</th>
                <th>Bets</th>
              </tr>
            </thead>
            <tbody>
              {HAND_TYPES.map((t) => {
                const x = n.byType[t]
                return (
                  <tr key={t}>
                    <td>{HAND_TYPE_LABEL[t]}</td>
                    <td>{p0(x.share)}</td>
                    <td>{x.share > 0.002 ? p0(1 - x.freq[checkIdx(n)]) : '–'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        <div>
          <a className="btn btn-sm" href={link}>
            Open this flop in the solver
          </a>
        </div>
      </div>
    </Panel>
  )
}

// ---------- Question generators ----------

const flopCards = (f: string) => <Cards cards={f} />

function cbetQ(spot: SpotSummaryPf, f: FlopSummary, rng: Rng): ReturnType<QuestionGenerator> {
  const b = betShare(f.ipVsCheck)
  const s = smallBet(f.ipVsCheck)
  const g = bigBet(f.ipVsCheck)
  return {
    id: 'm8-cbet-band',
    prompt: (
      <>
        {spot.label}. The flop is {flopCards(f.flop)} and {spot.oop} checks. How often does {spot.ip} bet?
      </>
    ),
    answer: choice(rng, BAND(b), BANDS.filter((x) => x !== BAND(b))),
    explain: (
      <>
        {spot.ip} bets <strong>{p0(b)}</strong> of its range here
        {s && g && s.size !== g.size ? ` (${s.size}% pot ${p0(s.freq)}, ${g.size}% pot ${p0(g.freq)})` : ''}. {spot.ip} has{' '}
        {p0(f.equity[1])} equity and {p0(f.topPlus[1])} of its range is top pair or better, against {p0(f.topPlus[0])} for{' '}
        {spot.oop}. {b > 0.7 ? 'A big range advantage lets it bet almost everything, usually small.' : b < 0.4 ? 'With little or no range advantage it checks much of its range.' : 'A middling advantage: it bets some of the range and checks the rest.'}
      </>
    ),
  }
}

const cbetBandQ: QuestionGenerator = (rng) => {
  const spot = pick(S.spots.filter((s) => s.id !== 'srp-sb-bb'), rng)
  return cbetQ(spot, pick(spot.flops, rng), rng)
}

const nutAdvantageQ: QuestionGenerator = (rng) => {
  // Flops where one side clearly has more two pair or better.
  const cands = BTN.flops.filter((f) => Math.abs(f.strong[0] - f.strong[1]) >= 0.015)
  const f = pick(cands, rng)
  const ipMore = f.strong[1] > f.strong[0]
  return {
    id: 'm8-nut-advantage',
    prompt: (
      <>
        BTN opens, BB calls. The flop is {flopCards(f.flop)}. Whose range holds a larger share of two pair or better (the
        nut advantage)?
      </>
    ),
    answer: choice(rng, ipMore ? 'The button (the preflop raiser)' : 'The big blind (the caller)', [ipMore ? 'The big blind (the caller)' : 'The button (the preflop raiser)']),
    explain: (
      <>
        Two pair or better: BB <strong>{p0(f.strong[0])}</strong>, BTN <strong>{p0(f.strong[1])}</strong>.{' '}
        {ipMore
          ? 'High cards and pairs connect with the hands the button raises but the big blind often folds or 3-bets.'
          : 'Low, connected cards hit the suited and offsuit low hands the big blind defends with, which the button folds or rarely opens.'}
      </>
    ),
  }
}

const SIZE_FLOPS = BTN.flops.filter((f) => {
  const s = smallBet(f.ipVsCheck)
  const g = bigBet(f.ipVsCheck)
  return s && g && Math.abs(s.freq - g.freq) >= 0.1 && betShare(f.ipVsCheck) > 0.25
})

const sizeQ: QuestionGenerator = (rng) => {
  const f = pick(SIZE_FLOPS, rng)
  const s = smallBet(f.ipVsCheck)
  const g = bigBet(f.ipVsCheck)
  const smallWins = s.freq > g.freq
  return {
    id: 'm8-size',
    prompt: (
      <>
        BTN opens, BB calls, the flop is {flopCards(f.flop)} and BB checks. When the button bets, which size does it use
        more?
      </>
    ),
    answer: choice(rng, smallWins ? `Small (${s.size}% of the pot)` : `Large (${g.size}% of the pot)`, [smallWins ? `Large (${g.size}% of the pot)` : `Small (${s.size}% of the pot)`]),
    explain: (
      <>
        Small {p0(s.freq)}, large {p0(g.freq)} of the whole range.{' '}
        {smallWins
          ? 'When the range advantage is wide but there are few nutted hands to protect, many hands bet a little.'
          : 'A larger bet goes with a polarized range: strong hands that want a big pot and bluffs that want folds.'}
      </>
    ),
  }
}

const TYPE_PAIRS: [HandType, HandType][] = [
  ['strong', 'pair'],
  ['top', 'pair'],
  ['draw', 'pair'],
  ['strong', 'air'],
  ['draw', 'air'],
]

const handTypeQ: QuestionGenerator = (rng) => {
  const [a, b] = pick(TYPE_PAIRS, rng)
  const x = typePlay(BTN, a)
  const y = typePlay(BTN, b)
  const first = x.bet >= y.bet ? a : b
  return {
    id: 'm8-hand-type',
    prompt: <>Across all the flops, when BB checks to the button, which hands does the button bet more often?</>,
    answer: choice(rng, HAND_TYPE_LABEL[first], [HAND_TYPE_LABEL[first === a ? b : a]]),
    explain: (
      <>
        {HAND_TYPE_LABEL[a]}: bet {p0(x.bet)}. {HAND_TYPE_LABEL[b]}: bet {p0(y.bet)}.{' '}
        Weaker pairs have showdown value but are rarely worth a bet for value; draws bet as semi-bluffs because they can still improve.
      </>
    ),
  }
}

const mdfQ: QuestionGenerator = (rng) => {
  const size = pick([25, 33, 50, 75, 100], rng)
  const mdf = 1 / (1 + size / 100)
  return {
    id: 'm8-mdf',
    prompt: <>A player c-bets {size}% of the pot. Using Module 5’s minimum defence frequency, what share of the range should the defender continue with (call or raise), to the nearest percent?</>,
    answer: { kind: 'number', value: Math.round(mdf * 100), tolerance: 1, unit: '%' },
    explain: (
      <>
        MDF = pot ÷ (pot + bet) = 1 ÷ (1 + {size / 100}) = <strong>{p0(mdf)}</strong>. Against small bets the defender has to
        continue with most of its range, or the bettor profits by betting any two cards.
      </>
    ),
  }
}

const donkQ: QuestionGenerator = (rng) => {
  const f = pick(BTN.flops, rng)
  const b = betShare(f.oop)
  const right = b < 0.1 ? 'Less than 10% of the time' : b < 0.3 ? '10% to 30%' : 'More than 30% of the time'
  return {
    id: 'm8-donk',
    prompt: <>BTN opens, BB calls. On {flopCards(f.flop)}, how often does BB bet into the preflop raiser (lead, or “donk”) instead of checking?</>,
    answer: choice(rng, right, ['Less than 10% of the time', '10% to 30%', 'More than 30% of the time'].filter((x) => x !== right)),
    explain: (
      <>
        BB leads <strong>{p0(b)}</strong> here. {b < 0.1 ? 'The raiser has the stronger range on most flops, so the caller checks and lets it bet.' : 'Low, connected boards favour the caller’s range enough that it leads with part of it.'}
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
    q: 'What is range advantage?',
    right: 'One player’s whole range has more equity than the other’s on this board',
    wrong: ['One player holds the single best hand right now', 'One player has more chips behind'],
    why: 'Range advantage compares the ranges, not the two actual hands. The player with more equity can usually bet more often.',
  },
  {
    q: 'What is nut advantage?',
    right: 'One range holds more of the very strongest hands (two pair, sets, straights)',
    wrong: ['One player has the best possible hand', 'One range has more draws'],
    why: 'Nut advantage is about the top of the ranges. It lets a player bet large, because the opponent cannot hold enough strong hands to raise back.',
  },
  {
    q: 'Why does the preflop raiser usually c-bet small on dry, high-card boards?',
    right: 'Its whole range is ahead, so it can bet many hands cheaply and the caller has few strong hands to punish it',
    wrong: ['Small bets are always more profitable than large ones', 'The rules limit the flop bet'],
    why: 'On boards like A-7-2 or K-8-3 the raiser has more top pairs and overpairs. A small bet gets value and denies equity with a large part of the range at little risk.',
  },
  {
    q: 'Why does the big blind check nearly every hand to the preflop raiser on most flops?',
    right: 'The raiser’s range is stronger on most flops, so leading gains little and the raiser bets for it',
    wrong: ['Betting out of position is against the rules', 'The big blind has no strong hands'],
    why: 'The big blind does hold strong hands, but the raiser will bet often anyway. Checking lets those hands check-raise or call and keeps the checking range from being weak.',
  },
]

const conceptQ: QuestionGenerator = (rng) => {
  const c = pick(CONCEPTS, rng)
  return {
    id: 'm8-concept',
    prompt: <>{c.q}</>,
    answer: choice(rng, c.right, c.wrong),
    explain: (
      <>
        <strong>{c.right}.</strong> {c.why}
      </>
    ),
  }
}

export const gate: QuestionGenerator[] = [cbetBandQ, nutAdvantageQ, sizeQ, handTypeQ, mdfQ, donkQ, conceptQ, cbetBandQ, nutAdvantageQ, conceptQ]
export const generators = { cbetBandQ, nutAdvantageQ, sizeQ, handTypeQ, mdfQ, donkQ, conceptQ }

// ---------- Drill: how often does the raiser bet? ----------

function CbetDrill() {
  const [q, setQ] = useState(() => cbetBandQ(Math.random))
  const [given, setGiven] = useState<number | null>(null)
  const [tally, setTally] = useState({ right: 0, total: 0 })
  if (q.answer.kind !== 'choice') return null
  const ans = q.answer
  return (
    <Panel title="Drill: how often does the raiser bet?" tag={<span className="tag">{tally.total ? `${tally.right} / ${tally.total} right` : 'Practice · not scored'}</span>}>
      <p style={{ marginTop: 0 }}>{q.prompt}</p>
      <div className="btn-row">
        {ans.options.map((o, i) => (
          <button
            key={i}
            className={`btn${given === i ? (i === ans.correct ? ' btn-primary' : ' chosen') : ''}`}
            disabled={given !== null}
            onClick={() => {
              setGiven(i)
              setTally((t) => ({ right: t.right + (i === ans.correct ? 1 : 0), total: t.total + 1 }))
            }}
          >
            {o}
          </button>
        ))}
      </div>
      {given !== null && (
        <div className={`q-feedback ${given === ans.correct ? 'ok' : 'no'}`} style={{ marginTop: 10 }}>
          <div className={`q-verdict ${given === ans.correct ? 'good' : 'bad'}`}>{given === ans.correct ? 'Right' : `Not quite: ${String(ans.options[ans.correct])}`}</div>
          <p style={{ margin: '6px 0 8px' }}>{q.explain}</p>
          <button
            className="btn btn-primary btn-sm"
            onClick={() => {
              setQ(cbetBandQ(Math.random))
              setGiven(null)
            }}
          >
            Next flop
          </button>
        </div>
      )}
    </Panel>
  )
}

// ---------- Lesson ----------

function Num({ children }: { children: ReactNode }) {
  return <strong className="num">{children}</strong>
}

export function Lesson() {
  const all = BTN.flops
  const cbet = avg(all, (f) => betShare(f.ipVsCheck))
  const lead = avg(all, (f) => betShare(f.oop))
  const fold33 = avg(all.filter((f) => f.oopVsBet), (f) => foldShare(f.oopVsBet!))
  const raise33 = avg(all.filter((f) => f.oopVsBet), (f) => raiseShare(f.oopVsBet!))
  const small = smallBet(all[0].ipVsCheck).size
  const big = bigBet(all[0].ipVsCheck).size
  const mdf = 1 / (1 + small / 100)
  const tex = TEXTURES.map((t) => {
    const fl = byTexture(BTN, t)
    return {
      t,
      n: fl.length,
      eq: avg(fl, (f) => f.equity[1]),
      strong: [avg(fl, (f) => f.strong[0]), avg(fl, (f) => f.strong[1])],
      top: [avg(fl, (f) => f.topPlus[0]), avg(fl, (f) => f.topPlus[1])],
      cbet: avg(fl, (f) => betShare(f.ipVsCheck)),
      small: avg(fl, (f) => smallBet(f.ipVsCheck)?.freq ?? 0),
      big: avg(fl, (f) => bigBet(f.ipVsCheck)?.freq ?? 0),
      lead: avg(fl, (f) => betShare(f.oop)),
    }
  })
  const T = Object.fromEntries(tex.map((r) => [r.t, r])) as Record<Texture, (typeof tex)[number]>
  const best = [...tex].sort((a, b) => b.cbet - a.cbet)[0]
  const worst = [...tex].sort((a, b) => a.cbet - b.cbet)[0]
  const types = HAND_TYPES.map((t) => ({ t, ...typePlay(BTN, t) }))
  const spotsRow = S.spots.map((s) => ({
    s,
    eq: avg(s.flops, (f) => f.equity[1]),
    first: avg(s.flops, (f) => betShare(f.oop)),
    cbet: avg(s.flops, (f) => betShare(f.ipVsCheck)),
  }))
  const sb = spotsRow.find((r) => r.s.id === 'srp-sb-bb')!
  const tbp = spotsRow.find((r) => r.s.id === '3bp-bb-btn')!

  return (
    <div className="lesson">
      <Section title="Where these numbers come from">
        <p>
          Module 7 ended with two players seeing a flop. This module is about the first bets after it, using the site’s
          solved flop library: {S.spots.length} common heads-up pots, each solved on 80 flops chosen to stand for all 1,755 different
          flops, with the ranges from Module 7.
        </p>
        <ul>
          <li>
            <strong>Spots:</strong> {S.spots.map((s) => s.label).join('; ')}.
          </li>
          <li>
            <strong>Sizes:</strong> on the flop each player can bet {small}% or {big}% of the pot and raise to three times a
            bet; all-in is added when it is close.
          </li>
          <li>
            <strong>Averages</strong> over flops are weighted by how often each kind of flop comes up.
          </li>
        </ul>
        <Callout kind="note" title="Words used here">
          <p>
            The <strong>preflop raiser</strong> (here the button) opened; the <strong>caller</strong> (the big blind) called.
            A <strong>c-bet</strong> (continuation bet) is the raiser betting the flop after the caller checks. Hands are
            grouped as <em>two pair or better</em>, <em>overpair or top pair</em>, <em>weaker pairs</em>, <em>draws</em>{' '}
            (flush draws and open-ended straight draws) and <em>nothing much</em>.
          </p>
        </Callout>
      </Section>

      <Section title="Range advantage and nut advantage">
        <p>
          Before the flop the button opened about 40% of hands and the big blind defended a much wider, weaker range. The
          flop decides how those two ranges compare. Two measures matter:
        </p>
        <ul>
          <li>
            <strong>Range advantage:</strong> which range has more equity on average. Across all flops the button has{' '}
            <Num>{p0(avg(all, (f) => f.equity[1]))}</Num> equity against the big blind.
          </li>
          <li>
            <strong>Nut advantage:</strong> which range holds more of the very strongest hands. It decides who can bet big
            without being punished.
          </li>
        </ul>
        <Panel title="BTN vs BB by flop texture">
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>Flop</th>
                  <th>BTN equity</th>
                  <th>Top pair or better (BB / BTN)</th>
                  <th>Two pair or better (BB / BTN)</th>
                </tr>
              </thead>
              <tbody>
                {tex.map((r) => (
                  <tr key={r.t}>
                    <td>
                      {TEXTURE_LABEL[r.t]} <span className="muted small">({r.n})</span>
                    </td>
                    <td>{p0(r.eq)}</td>
                    <td>
                      {p0(r.top[0])} / {p0(r.top[1])}
                    </td>
                    <td>
                      {p0(r.strong[0])} / {p0(r.strong[1])}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        <p>
          High cards favour the button: it opened most of the strong aces and broadways, while the big blind 3-bet its best
          ones and folded its weakest. Low and middle boards hit the suited connectors, small pairs and low offsuit hands
          the big blind defends with, so its share of two pair and sets catches up.
        </p>
        <TryIt generators={[nutAdvantageQ, conceptQ]} />
      </Section>

      <Section title="The caller checks">
        <p>
          The big blind acts first on every street. Across all flops it bets into the raiser (a <strong>lead</strong> or
          “donk bet”) only <Num>{p0(lead)}</Num> of the time. Most often it checks its whole range:
        </p>
        <ul>
          {tex.map((r) => (
            <li key={r.t}>
              {TEXTURE_LABEL[r.t]}: leads {p0(r.lead)}
            </li>
          ))}
        </ul>
        <p>
          Checking is not weakness. The raiser bets often, so the big blind’s strong hands get to check-raise or call, and
          its checking range always contains some of them.
        </p>
      </Section>

      <Section title="How often the raiser c-bets">
        <p>
          When the big blind checks, the button bets <Num>{p0(cbet)}</Num> of its range on average, but this changes a lot
          with the board: from <Num>{p0(best.cbet)}</Num> on {TEXTURE_LABEL[best.t].toLowerCase()} flops to{' '}
          <Num>{p0(worst.cbet)}</Num> on {TEXTURE_LABEL[worst.t].toLowerCase()} flops.
        </p>
        <Panel title="Button c-bets after a check">
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>Flop</th>
                  <th>Bets</th>
                  <th>{small}% pot</th>
                  <th>{big}% pot</th>
                </tr>
              </thead>
              <tbody>
                {tex.map((r) => (
                  <tr key={r.t}>
                    <td>{TEXTURE_LABEL[r.t]}</td>
                    <td>{p0(r.cbet)}</td>
                    <td>{p0(r.small)}</td>
                    <td>{p0(r.big)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        <p>The pattern follows the two advantages:</p>
        <ul>
          <li>
            <strong>King- and queen-high boards</strong> are the button’s best: it bets {p0(T.broadway.cbet)}, mostly small (
            {p0(T.broadway.small)} of its range at {small}%). The big blind has few strong hands there, so almost every
            hand gains from a cheap bet.
          </li>
          {T.ace.cbet < T.broadway.cbet && (
            <li>
              <strong>Ace-high boards</strong> are bet less ({p0(T.ace.cbet)}): the big blind defends plenty of aces, so
              it holds {p0(T.ace.top[0])} top pair or better against the button’s {p0(T.ace.top[1])}. The button keeps more
              of its weaker hands in its checking range.
            </li>
          )}
          <li>
            <strong>Low boards</strong> favour the caller’s range: the big blind has {p0(T.low.strong[0])} two pair or
            better against {p0(T.low.strong[1])} for the button. The button bets only {p0(T.low.cbet)}, and uses the {big}%
            size {T.low.big > T.low.small ? 'more than' : 'almost as often as'} the small one ({p0(T.low.big)} against{' '}
            {p0(T.low.small)}): a polarized range of strong hands and bluffs.
          </li>
        </ul>
        <FlopExplorer />
        <CbetDrill />
      </Section>

      <Section title="Which hands bet">
        <p>Averaged over every flop, this is how the button plays each kind of hand when checked to:</p>
        <Panel>
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>Hand type</th>
                  <th>Share of the button’s range</th>
                  <th>Bets</th>
                </tr>
              </thead>
              <tbody>
                {types.map((r) => (
                  <tr key={r.t}>
                    <td>{HAND_TYPE_LABEL[r.t]}</td>
                    <td>{p0(r.share)}</td>
                    <td>{p0(r.bet)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        <ul>
          <li>
            <strong>Strong hands and top pairs</strong> bet the most: worse hands still call, and a bet builds the pot.
          </li>
          <li>
            <strong>Weaker pairs</strong> check more often (they bet {p0(types.find((x) => x.t === 'pair')!.bet)} against{' '}
            {p0(types.find((x) => x.t === 'top')!.bet)} for top pairs). They win at showdown a fair amount, but a bet is
            called mostly by better hands and folds out the worse ones; checking also protects the checking range.
          </li>
          <li>
            <strong>Draws</strong> bet as semi-bluffs: they win when the big blind folds and can improve when called.
          </li>
          <li>
            <strong>Nothing much</strong> is half the range, and it still bets {p0(types.find((x) => x.t === 'air')!.bet)}{' '}
            of the time. With no showdown value, a cheap bet that often takes the pot at once is worth more than checking,
            especially with overcards or backdoor draws; the rest give up.
          </li>
        </ul>
        <TryIt generators={[handTypeQ, sizeQ]} />
      </Section>

      <Section title="Facing a c-bet">
        <p>Module 5’s minimum defence frequency gives a first estimate of how often the big blind must continue:</p>
        <Formula>MDF = pot ÷ (pot + bet)</Formula>
        <Worked
          title={`Facing a ${small}% pot c-bet`}
          steps={[
            <>The bet is {small / 100} of the pot.</>,
            <>
              MDF = 1 ÷ (1 + {small / 100}) = <strong>{p0(mdf)}</strong>. The big blind should fold at most{' '}
              {p0(1 - mdf)}.
            </>,
            <>
              In the solution it folds <strong>{p0(fold33)}</strong> on average and raises <strong>{p0(raise33)}</strong>.
            </>,
          ]}
        />
        <p>
          {fold33 > 1 - mdf
            ? 'The solution folds a little more than MDF suggests. MDF assumes the bettor can bet any two cards; in practice the button’s small bets are mostly real hands, and the big blind’s worst hands realize too little equity out of position (Module 6) to call.'
            : 'The solution defends about as MDF says: against a small bet almost any pair or draw has the price to continue.'}{' '}
          Check-raises come from the strongest hands and from draws, which mixes value and semi-bluffs as in Module 5.
        </p>
        <TryIt generators={[mdfQ, donkQ]} />
      </Section>

      <Section title="Other pots">
        <Panel>
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>Pot</th>
                  <th>In-position equity</th>
                  <th>First player bets</th>
                  <th>Second player bets when checked to</th>
                </tr>
              </thead>
              <tbody>
                {spotsRow.map((r) => (
                  <tr key={r.s.id}>
                    <td>{r.s.label}</td>
                    <td>{p0(r.eq)}</td>
                    <td>
                      {r.s.oop} {p0(r.first)}
                    </td>
                    <td>
                      {r.s.ip} {p0(r.cbet)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        <ul>
          <li>
            <strong>Small blind vs big blind:</strong> the raiser is out of position, so it is the one that c-bets first. It
            bets {p0(sb.first)} of the time, {sb.first < cbet ? 'less than' : 'about as often as'} the button’s{' '}
            {p0(cbet)} in position: out of position its hands realize less equity, and the big blind can raise behind it.
          </li>
          <li>
            <strong>3-bet pots:</strong> the big blind 3-bet, so it is the aggressor even out of position and bets first{' '}
            {p0(tbp.first)} of the time. The ranges are narrower and stronger, and with a low stack-to-pot ratio (Module 7)
            top pairs play for stacks.
          </li>
        </ul>
      </Section>

      <Section title="Before the quiz">
        <Misconceptions
          items={[
            {
              claim: 'The preflop raiser should c-bet every flop.',
              truth: false,
              why: `It bets ${p0(best.cbet)} on ${TEXTURE_LABEL[best.t].toLowerCase()} flops but only ${p0(worst.cbet)} on ${TEXTURE_LABEL[worst.t].toLowerCase()} flops.`,
            },
            {
              claim: 'Betting small means the bettor is weak.',
              truth: false,
              why: 'Small bets are used most on boards where the bettor’s range is strongest, because so many hands profit from a cheap bet.',
            },
            {
              claim: 'Medium pairs should always bet to protect their hand.',
              truth: false,
              why: `Across all flops the button bets weaker pairs ${p0(types.find((x) => x.t === 'pair')!.bet)} of the time and checks the rest: a bet mostly gets called by better hands.`,
            },
            {
              claim: 'The big blind should rarely lead into the preflop raiser.',
              truth: true,
              why: `It leads ${p0(lead)} of the time across all flops; the raiser bets often enough that checking loses little.`,
            },
          ]}
        />
        <div style={{ marginTop: 14 }}>
          <GateQuiz moduleId="m8" generators={gate} />
        </div>
      </Section>
    </div>
  )
}
