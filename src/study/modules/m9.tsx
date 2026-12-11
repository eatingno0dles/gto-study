import { useState, type ReactNode } from 'react'
import { pick } from '../../poker/cards'
import { betLadder, bluffShare, geometricFraction, mdf, requiredEquity } from '../../poker/math'
import { HAND_TYPES, HAND_TYPE_LABEL, type HandType, type PostflopSummary } from '../../postflop/summary'
import type { MenuResult, RiverCase, SizingSummary } from '../../postflop/sizing'
import { GateQuiz, Misconceptions, TryIt } from '../../quiz/Quizzes'
import { choice, type QuestionGenerator } from '../../quiz/types'
import { Cards } from '../../ui/cards'
import { Segmented, Slider, Stat } from '../../ui/controls'
import { Callout, Formula, Panel, Section, Worked } from '../../ui/lesson'
import flopJson from '../data/postflop-summary.json'
import sizingJson from '../data/sizing-summary.json'

// Numbers come from the solved flop library (postflop-summary.json) and from river solves run
// for this module (sizing-summary.json, built by src/postflop/sizing.test.ts with the WASM solver).

const F = flopJson as unknown as PostflopSummary
const Z = sizingJson as unknown as SizingSummary
const BTN = F.spots.find((s) => s.id === 'srp-btn-bb')!
const p0 = (x: number) => `${Math.round(x * 100)}%`
const p1 = (x: number) => `${(x * 100).toFixed(1)}%`
const bb = (x: number) => `${Number(x.toFixed(2))}bb`

// ---------- Data helpers ----------

/** Share of each flop bet size's bets that come from each hand type (BTN vs BB, all flops). */
function flopComposition(sizeLabel: string): Record<HandType, number> {
  const acc = Object.fromEntries(HAND_TYPES.map((t) => [t, 0])) as Record<HandType, number>
  for (const f of BTN.flops) {
    const n = f.ipVsCheck
    const i = n.actions.indexOf(sizeLabel)
    if (i < 0) continue
    for (const t of HAND_TYPES) acc[t] += f.share * n.byType[t].share * n.byType[t].freq[i]
  }
  const tot = HAND_TYPES.reduce((s, t) => s + acc[t], 0)
  return Object.fromEntries(HAND_TYPES.map((t) => [t, acc[t] / tot])) as Record<HandType, number>
}
const SMALL = 'bet 33'
const BIG = 'bet 75'
const COMP_SMALL = flopComposition(SMALL)
const COMP_BIG = flopComposition(BIG)

const casesOf = (line: RiverCase['line']) => Z.cases.filter((c) => c.line === line)
const evShare = (c: RiverCase, m: number) => c.menus[m].ev[1] / c.potBb
const meanShare = (line: RiverCase['line'], m: number) => {
  const cs = casesOf(line)
  return cs.reduce((s, c) => s + evShare(c, m), 0) / cs.length
}
const SINGLE = [0, 1, 2]
const ALL = 3
const menuName = (m: string) => (m.includes(',') ? 'All three' : `${m} only`)

/** Within one solve, share of a bet size's bets that are hands of each type. */
function betComposition(m: MenuResult, action: number): Record<HandType, number> {
  const acc = Object.fromEntries(HAND_TYPES.map((t) => [t, m.ip.byType[t].share * m.ip.byType[t].freq[action]])) as Record<HandType, number>
  const tot = HAND_TYPES.reduce((s, t) => s + acc[t], 0) || 1
  return Object.fromEntries(HAND_TYPES.map((t) => [t, acc[t] / tot])) as Record<HandType, number>
}
const lastBet = (m: MenuResult) => m.ip.actions.length - 1
const bigBluffShare = (() => {
  const cs = casesOf('barrel')
  return cs.reduce((s, c) => s + betComposition(c.menus[ALL], lastBet(c.menus[ALL])).air, 0) / cs.length
})()

// ---------- Widgets ----------

/** Polar toy game: a share p of nut hands and the rest air, against a range of pure bluff-catchers. */
function PolarToy() {
  const [p, setP] = useState(40)
  const [s, setS] = useState(100)
  const v = p / 100
  const x = s / 100
  const bluffs = Math.min(1 - v, (v * x) / (1 + x))
  const ev = v * (1 + x / (1 + x))
  return (
    <Panel title="A polarized range against bluff-catchers" tag={<span className="tag">Interactive</span>}>
      <div className="grid-2">
        <div className="stack">
          <Slider label="Nut hands in your range" value={p} min={10} max={60} format={(t) => `${t}%`} onChange={setP} />
          <Slider label="Bet size" value={s} min={25} max={300} step={25} format={(t) => `${t}% of pot`} onChange={setS} />
          <p className="muted small" style={{ margin: 0 }}>
            The rest of your range is air. The opponent holds only bluff-catchers: hands that beat your air and lose to your
            nuts. Pot = 1.
          </p>
        </div>
        <div className="stats">
          <Stat label="Bluffs you can add" value={p0(bluffs)} note={`${p0(bluffShare(1, x))} of the betting range`} />
          <Stat label="Opponent calls" value={p0(mdf(1, x))} note="minimum defence frequency" />
          <Stat label="Your EV" value={`${ev.toFixed(2)} pots`} note={`checking everything wins ${v.toFixed(2)}`} />
        </div>
      </div>
      <p className="small" style={{ marginBottom: 0 }}>
        EV = nut share × (1 + bet × call frequency) = {v.toFixed(2)} × (1 + {x} × {mdf(1, x).toFixed(2)}) ={' '}
        <strong>{ev.toFixed(2)}</strong>. Bluffs break even, so all the profit comes from value bets being called, and the
        bigger the bet, the more each call pays. Against a range that cannot beat your value hands, bigger is always better.
      </p>
    </Panel>
  )
}

function GeometricCalc() {
  const [pot, setPot] = useState(5.5)
  const [stack, setStack] = useState(97.5)
  const [streets, setStreets] = useState(3)
  const f = geometricFraction(pot, stack, streets)
  const ladder = betLadder(pot, f, streets)
  const names = ['Flop', 'Turn', 'River'].slice(3 - streets)
  return (
    <Panel title="Geometric bet size" tag={<span className="tag">Interactive</span>}>
      <div className="grid-2">
        <div className="stack">
          <Slider label="Pot" value={pot} min={2} max={40} step={0.5} format={(t) => `${t}bb`} onChange={setPot} />
          <Slider label="Effective stack" value={stack} min={5} max={200} step={0.5} format={(t) => `${t}bb`} onChange={setStack} />
          <Segmented
            value={streets}
            onChange={setStreets}
            options={[
              { value: 1, label: '1 street' },
              { value: 2, label: '2 streets' },
              { value: 3, label: '3 streets' },
            ]}
          />
          <div className="btn-row">
            <button className="btn btn-sm" onClick={() => (setPot(5.5), setStack(97.5), setStreets(3))}>
              Single-raised pot, flop
            </button>
            <button className="btn btn-sm" onClick={() => (setPot(20.5), setStack(90), setStreets(3))}>
              3-bet pot, flop
            </button>
          </div>
        </div>
        <div>
          <Stat label="Bet each street" value={p0(f)} note="of the pot" />
          <table className="data" style={{ marginTop: 8 }}>
            <thead>
              <tr>
                <th>Street</th>
                <th>Bet</th>
                <th>Pot after a call</th>
              </tr>
            </thead>
            <tbody>
              {ladder.map((l, i) => (
                <tr key={i}>
                  <td>{names[i]}</td>
                  <td>{bb(l.bet)}</td>
                  <td>{bb(l.potAfter)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Panel>
  )
}

function RiverMenus() {
  const [line, setLine] = useState<RiverCase['line']>('barrel')
  const cs = casesOf(line)
  const [i, setI] = useState(0)
  const c = cs[Math.min(i, cs.length - 1)]
  const all = c.menus[ALL]
  return (
    <Panel title="One river, four size menus" tag={<span className="tag">Solved for this module</span>}>
      <div className="stack">
        <Segmented
          value={line}
          onChange={setLine}
          options={[
            { value: 'barrel', label: 'BTN bet flop and turn, BB called' },
            { value: 'checked', label: 'Flop and turn checked through' },
          ]}
        />
        <div className="btn-row">
          <select className="field" value={i} onChange={(e) => setI(Number(e.target.value))} aria-label="Board">
            {cs.map((x, k) => (
              <option key={k} value={k}>
                {x.flop.match(/../g)!.join(' ')} {x.turn} {x.river}
              </option>
            ))}
          </select>
          <Cards cards={c.flop + c.turn + c.river} />
          <span className="muted small">
            Pot {bb(c.potBb)}, {bb(c.stackBb)} behind
          </span>
        </div>
        <div className="table-scroll">
          <table className="data">
            <thead>
              <tr>
                <th>Sizes allowed</th>
                <th>BTN’s EV</th>
                <th>Share of the pot</th>
                <th>BTN when checked to</th>
              </tr>
            </thead>
            <tbody>
              {c.menus.map((m, k) => (
                <tr key={k}>
                  <td>{menuName(m.menu)}</td>
                  <td>{bb(m.ev[1])}</td>
                  <td>{p0(m.ev[1] / c.potBb)}</td>
                  <td className="small">
                    {m.ip.actions
                      .map((a, j) => ({ a, f: m.ip.freq[j] }))
                      .filter((x) => x.f >= 0.01)
                      .map((x) => `${x.a.replace('bet ', 'bet ').replace(/(\d+)$/, '$1%')} ${p0(x.f)}`)
                      .join(', ')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="table-scroll">
          <table className="data">
            <thead>
              <tr>
                <th>With all three sizes: who bets {all.ip.actions[lastBet(all)].replace('bet ', '')}%</th>
                <th>Share of BTN’s range</th>
                <th>Share of those bets</th>
              </tr>
            </thead>
            <tbody>
              {HAND_TYPES.filter((t) => t !== 'draw').map((t) => (
                <tr key={t}>
                  <td>{t === 'air' ? 'Nothing (bluffs)' : HAND_TYPE_LABEL[t]}</td>
                  <td>{p0(all.ip.byType[t].share)}</td>
                  <td>{p0(betComposition(all, lastBet(all))[t])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted small" style={{ margin: 0 }}>
          Both players get the same sizes. Ranges are the solved BTN vs BB ranges after this line; the turn and river are low
          cards that change little.
        </p>
      </div>
    </Panel>
  )
}

// ---------- Question generators ----------

const SIZES = [25, 33, 50, 75, 100, 150, 200]

const requiredEquityQ: QuestionGenerator = (rng) => {
  const s = pick(SIZES, rng)
  const need = requiredEquity(1, s / 100)
  return {
    id: 'm9-required-equity',
    prompt: <>Facing a bet of {s}% of the pot on the river, how much equity does a call need to break even? Answer in percent.</>,
    answer: { kind: 'number', value: Math.round(need * 100), tolerance: 1, unit: '%' },
    explain: (
      <>
        Call ÷ (pot + bet + call) = {s / 100} ÷ (1 + {2 * (s / 100)}) = <strong>{p0(need)}</strong>. Bigger bets make calling
        need more equity, which is why big bets suit ranges whose value hands are far ahead.
      </>
    ),
  }
}

const bluffShareQ: QuestionGenerator = (rng) => {
  const s = pick(SIZES, rng)
  const share = bluffShare(1, s / 100)
  return {
    id: 'm9-bluff-share',
    prompt: <>A balanced river betting range uses {s}% of the pot. What share of that betting range can be bluffs? Answer in percent.</>,
    answer: { kind: 'number', value: Math.round(share * 100), tolerance: 1, unit: '%' },
    explain: (
      <>
        Bluff share = bet ÷ (pot + 2 × bet) = <strong>{p0(share)}</strong>: the same number as the caller’s required equity,
        so a bluff-catcher is indifferent. Bigger bets carry more bluffs.
      </>
    ),
  }
}

const geometricQ: QuestionGenerator = (rng) => {
  const spot = pick(
    [
      { text: 'a single-raised pot of 5.5bb with 97.5bb behind', pot: 5.5, stack: 97.5 },
      { text: 'a 3-bet pot of 20.5bb with 90bb behind', pot: 20.5, stack: 90 },
      { text: 'a 4-bet pot of 45bb with 77.5bb behind', pot: 45, stack: 77.5 },
      { text: 'a turn pot of 18bb with 85bb behind', pot: 18, stack: 85 },
    ],
    rng,
  )
  const streets = spot.text.startsWith('a turn') ? 2 : pick([2, 3], rng)
  const f = geometricFraction(spot.pot, spot.stack, streets)
  return {
    id: 'm9-geometric',
    prompt: (
      <>
        In {spot.text}, what single bet size (as a percent of the pot) on each of the next {streets} streets gets all the chips
        in by the last one, if every bet is called?
      </>
    ),
    answer: { kind: 'number', value: Math.round(f * 100), tolerance: 2, unit: '%' },
    explain: (
      <>
        f = ((1 + 2 × stack ÷ pot)<sup>1/{streets}</sup> − 1) ÷ 2 = ((1 + 2 × {spot.stack} ÷ {spot.pot})<sup>1/{streets}</sup> − 1) ÷ 2 ={' '}
        <strong>{p0(f)}</strong>. Each called bet of f × pot multiplies the pot by 1 + 2f.
      </>
    ),
  }
}

const polarToyQ: QuestionGenerator = (rng) => {
  const v = pick([0.2, 0.3, 0.4, 0.5], rng)
  const s = pick([0.5, 1, 2], rng)
  const ev = v * (1 + s / (1 + s))
  return {
    id: 'm9-polar-ev',
    prompt: (
      <>
        On the river your range is {p0(v)} nut hands and the rest air; the opponent has only bluff-catchers. You bet {s * 100}% of
        the pot with all your nuts and a balanced share of air, and the opponent calls at the minimum defence frequency. What
        is your EV in pots (pot = 1), to two decimals?
      </>
    ),
    answer: { kind: 'number', value: Math.round(ev * 100) / 100, tolerance: 0.01 },
    explain: (
      <>
        Bluffs break even, so EV = nuts × (1 + bet × call share) = {v} × (1 + {s} × {mdf(1, s).toFixed(3)}) = <strong>{ev.toFixed(2)}</strong>.
        Checking everything would win {v.toFixed(2)}.
      </>
    ),
  }
}

const BEST_CASES = Z.cases.filter((c) => {
  const evs = SINGLE.map((m) => c.menus[m].ev[1]).sort((a, b) => b - a)
  return evs[0] - evs[1] >= 0.1
})

/** EV gap in bb between the best and second-best single size. */
const gap = (c: RiverCase) => {
  const evs = SINGLE.map((m) => c.menus[m].ev[1]).sort((a, b) => b - a)
  return evs[0] - evs[1]
}

const riverSizeQ: QuestionGenerator = (rng) => {
  const c = pick(BEST_CASES, rng)
  const best = SINGLE.reduce((a, m) => (c.menus[m].ev[1] > c.menus[a].ev[1] ? m : a), 0)
  const names = SINGLE.map((m) => `${c.menus[m].menu} of the pot`)
  return {
    id: 'm9-river-size',
    prompt: (
      <>
        BTN opens, BB calls. {c.line === 'barrel' ? 'BTN bets the flop and the turn and BB calls both.' : 'The flop and turn are checked through.'} The
        board is <Cards cards={c.flop + c.turn + c.river} /> and BB checks the river. If BTN may use only one bet size, which earns
        it the most?
      </>
    ),
    answer: choice(rng, names[best], names.filter((_, i) => i !== best)),
    explain: (
      <>
        BTN’s EV: {SINGLE.map((m) => `${c.menus[m].menu} ${bb(c.menus[m].ev[1])}`).join(', ')}.{' '}
        {c.line === 'barrel'
          ? 'After two called bets, BTN’s range is strong hands and missed draws, and BB’s is mostly bluff-catchers: a polarized range wants a big bet.'
          : `After two checks the sizes are close: the best earns only ${bb(gap(c))} more than the next. Neither range is polarized, so the size matters much less than after a double barrel.`}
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
    q: 'What is a polarized betting range?',
    right: 'Very strong hands and bluffs, with the medium hands checked',
    wrong: ['Only the strongest hands', 'Every hand that is ahead of the opponent’s range'],
    why: 'A polarized range has two poles. Big bets suit it: the strong hands want a big pot, and the bluffs win more when big bets make the opponent fold.',
  },
  {
    q: 'What is a merged (linear) betting range?',
    right: 'The strongest hands down to medium ones, betting for thin value and protection',
    wrong: ['Strong hands and pure bluffs only', 'A range that never bluffs on any street'],
    why: 'A merged range bets hands that are ahead of much of the calling range. Small bets suit it: medium hands want to be called by worse, which a big bet would fold out.',
  },
  {
    q: 'When is an overbet (more than the pot) most useful?',
    right: 'When your range has many more very strong hands than the opponent’s, and the opponent’s range is capped',
    wrong: ['Whenever you hold the best hand', 'On the flop in single-raised pots'],
    why: 'An overbet makes bluff-catchers pay the most, but only works when the opponent cannot hold enough strong hands to call or raise profitably.',
  },
  {
    q: 'Why do solvers often bet small with a large part of the range on dry boards?',
    right: 'The range is ahead overall and the opponent has few strong hands, so many hands profit from a cheap bet',
    wrong: ['Small bets cannot be raised', 'The opponent must fold to any bet there'],
    why: 'A small bet gets value from worse hands and denies equity cheaply. The price is low for the caller, but with a range advantage the bettor still gains.',
  },
]
const conceptQ: QuestionGenerator = (rng) => {
  const c = pick(CONCEPTS, rng)
  return {
    id: 'm9-concept',
    prompt: <>{c.q}</>,
    answer: choice(rng, c.right, c.wrong),
    explain: (
      <>
        <strong>{c.right}.</strong> {c.why}
      </>
    ),
  }
}

export const gate: QuestionGenerator[] = [requiredEquityQ, bluffShareQ, geometricQ, polarToyQ, riverSizeQ, conceptQ, riverSizeQ, conceptQ, geometricQ, bluffShareQ]
export const generators = { requiredEquityQ, bluffShareQ, geometricQ, polarToyQ, riverSizeQ, conceptQ }

// ---------- Lesson ----------

function Num({ children }: { children: ReactNode }) {
  return <strong className="num">{children}</strong>
}

export function Lesson() {
  const barrelBest = Math.max(...SINGLE.map((m) => meanShare('barrel', m)))
  const barrelSmall = meanShare('barrel', 0)
  const barrelAll = meanShare('barrel', ALL)
  const checkedShares = SINGLE.map((m) => meanShare('checked', m))
  const checkedSpread = Math.max(...checkedShares) - Math.min(...checkedShares)
  const pots = casesOf('barrel')[0].potBb
  const geoSrp = geometricFraction(5.5, 97.5, 3)
  const geo3bp = geometricFraction(20.5, 90, 3)

  return (
    <div className="lesson">
      <Section title="What a bet size decides">
        <p>
          Module 8 asked how often to bet. This module asks how much. The size of a bet sets two numbers from Module 5: the price
          the caller gets, and how many bluffs the bettor can include.
        </p>
        <Panel>
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>Bet (share of pot)</th>
                  <th>Caller needs equity</th>
                  <th>Minimum defence</th>
                  <th>Bluffs in a balanced river range</th>
                </tr>
              </thead>
              <tbody>
                {SIZES.map((s) => (
                  <tr key={s}>
                    <td>{s}%</td>
                    <td>{p0(requiredEquity(1, s / 100))}</td>
                    <td>{p0(mdf(1, s / 100))}</td>
                    <td>{p0(bluffShare(1, s / 100))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        <p>
          A small bet is cheap to call, so the opponent continues with most hands; a big bet forces folds but allows more bluffs
          and makes value hands win more when called. Which is better depends on the shape of the betting range.
        </p>
        <TryIt generators={[requiredEquityQ, bluffShareQ]} />
      </Section>

      <Section title="Polarized and merged ranges">
        <ul>
          <li>
            <strong>Polarized:</strong> very strong hands and bluffs. The medium hands check. Big bets suit it.
          </li>
          <li>
            <strong>Merged</strong> (or linear): the strongest hands down to medium ones, betting to get called by worse and to
            deny equity. Small bets suit it, because a big bet would fold out the worse hands it wants to be called by.
          </li>
        </ul>
        <p>The flop library shows the difference between the button’s two c-bet sizes, across all flops:</p>
        <Panel>
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>Hand type</th>
                  <th>Share of 33% bets</th>
                  <th>Share of 75% bets</th>
                </tr>
              </thead>
              <tbody>
                {HAND_TYPES.map((t) => (
                  <tr key={t}>
                    <td>{HAND_TYPE_LABEL[t]}</td>
                    <td>{p0(COMP_SMALL[t])}</td>
                    <td>{p0(COMP_BIG[t])}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        <p>
          The large bet has more strong hands and draws ({p0(COMP_BIG.strong + COMP_BIG.draw)} against{' '}
          {p0(COMP_SMALL.strong + COMP_SMALL.draw)}) and fewer weak pairs ({p0(COMP_BIG.pair)} against {p0(COMP_SMALL.pair)}): it is
          the more polarized of the two. On the flop neither is fully polar, because many hands still have equity to realize.
        </p>
      </Section>

      <Section title="Big bets and overbets">
        <p>
          Take the extreme: a range of nut hands and air against an opponent who holds only bluff-catchers. Bluffs are mixed in
          at the balanced ratio, so they break even, and the opponent calls at the minimum defence frequency. All the profit
          comes from value bets being called:
        </p>
        <Formula>EV = nut share × (1 + bet × pot ÷ (pot + bet))</Formula>
        <PolarToy />
        <p>
          This EV rises with every increase in size, up to all-in. Real ranges are never this clean, but the closer the spot is
          to it — a polarized bettor and a capped opponent — the larger the best size.
        </p>
        <p>
          The rivers below were solved for this module. Each starts from the real button and big blind ranges, along two
          lines, and was solved once with each set of sizes:
        </p>
        <RiverMenus />
        <ul>
          <li>
            <strong>After a double barrel</strong> (pot {bb(pots)}), the button wins <Num>{p0(barrelSmall)}</Num> of the pot
            when it can only bet 33%, and <Num>{p0(barrelBest)}</Num> with its best single size. Given 33%, 75% and 150%, it
            mostly overbets, and about <Num>{p0(bigBluffShare)}</Num> of those overbets are bluffs, close to the{' '}
            {p0(bluffShare(1, 1.5))} the formula gives for a 150% bet.
          </li>
          <li>
            <strong>After the flop and turn are checked</strong>, the sizes are within <Num>{p1(checkedSpread)}</Num> of the
            pot of each other. The button would have bet most of its strong hands earlier, so after checking twice its range
            has few of them and is not polarized; given all three sizes it mostly uses 33% and 75% and rarely overbets.
          </li>
        </ul>
      </Section>

      <Section title="Geometric sizing">
        <p>
          A strong hand that wants to get all the chips in by the river does best with the same share of the pot on every street.
          That share is the <strong>geometric</strong> size:
        </p>
        <Formula>f = ((1 + 2 × stack ÷ pot)^(1 ÷ streets) − 1) ÷ 2</Formula>
        <Worked
          title="A single-raised pot from the flop"
          steps={[
            <>Pot 5.5bb, 97.5bb behind, three streets.</>,
            <>
              1 + 2 × 97.5 ÷ 5.5 = 36.5. Its cube root is 3.32.
            </>,
            <>
              f = (3.32 − 1) ÷ 2 = <strong>{p0(geoSrp)}</strong> of the pot on each street.
            </>,
          ]}
        />
        <GeometricCalc />
        <p>
          In a single-raised pot that is more than a pot-sized bet each street, so stacks only go in on all three streets with
          the strongest hands. In a 3-bet pot the stack-to-pot ratio is lower and the geometric size drops to{' '}
          <Num>{p0(geo3bp)}</Num>: this is why one pair plays for stacks much more often there (Module 7).
        </p>
        <TryIt generators={[geometricQ, polarToyQ]} />
      </Section>

      <Section title="One size or several">
        <p>
          More sizes can only help the bettor in theory, but the gain is small. In the double-barrel rivers above, adding 33%
          and 75% to the best single size moved the button from {p0(barrelBest)} to <Num>{p0(barrelAll)}</Num> of the pot. The
          choice of size mattered far more than the number of sizes: the gap between the worst and best single size was{' '}
          {p0(barrelBest - barrelSmall)} of the pot.
        </p>
        <Callout kind="key" title="A practical rule">
          <p>
            Pick one size per situation from the shape of your range: small when your range is ahead overall and the opponent has
            few strong hands (merged), large when your range is strong hands and bluffs against a capped opponent (polarized).
            Add a second size only after the first is automatic.
          </p>
        </Callout>
        <TryIt generators={[riverSizeQ, conceptQ]} />
      </Section>

      <Section title="Before the quiz">
        <Misconceptions
          items={[
            {
              claim: 'Bigger bets are always better with strong hands.',
              truth: false,
              why: 'Only when the opponent can still call with enough worse hands. With a merged range a big bet folds out the hands you want calls from.',
            },
            {
              claim: 'A big bet should contain more bluffs than a small bet.',
              truth: true,
              why: `A balanced 150% river bet can be ${p0(bluffShare(1, 1.5))} bluffs; a 33% bet only ${p0(bluffShare(1, 0.33))}. The caller is getting a worse price, so more bluffs keep the bet honest.`,
            },
            {
              claim: 'Using several bet sizes is necessary to play well.',
              truth: false,
              why: `In the solved double-barrel rivers the best single size got within ${p1(barrelAll - barrelBest)} of the pot of using all three.`,
            },
            {
              claim: 'Overbets are only bluffs.',
              truth: false,
              why: 'In the solved double-barrel rivers most overbets are strong hands; the bluffs are the share the bet size allows.',
            },
          ]}
        />
        <div style={{ marginTop: 14 }}>
          <GateQuiz moduleId="m9" generators={gate} />
        </div>
      </Section>
    </div>
  )
}
