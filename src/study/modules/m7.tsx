import { useState, type ReactNode } from 'react'
import { Link } from '../../lib/router'
import { pick, shuffle, type Card, type Rng } from '../../poker/cards'
import { round } from '../../poker/math'
import { HAND_CLASSES } from '../../poker/range'
import { actionColours, drawOrder, fmtBb, type PreflopAction } from '../../preflop/data'
import { StrategyGrid } from '../../preflop/StrategyGrid'
import type { PreflopSummary, SpotSummary } from '../../preflop/summary'
import { GateQuiz, Misconceptions, TryIt } from '../../quiz/Quizzes'
import { choice, type QuestionGenerator } from '../../quiz/types'
import { Cards } from '../../ui/cards'
import { Segmented } from '../../ui/controls'
import { Callout, Formula, Panel, Section, Worked } from '../../ui/lesson'
import summaryJson from '../data/preflop-summary.json'

// Every number in this module comes from the bundled extract of the solved ranges
// (src/study/data/preflop-summary.json, built from public/data/preflop by `npm run preflop:summary`).

const S = summaryJson as unknown as PreflopSummary

// ---------- Data helpers ----------

const H = HAND_CLASSES
const OPENERS = S.rfi.map((s) => s.hero)

const findSpot = (list: SpotSummary[], hero: string, villain?: string): SpotSummary => {
  const s = list.find((x) => x.hero === hero && x.villain === villain)
  if (!s) throw new Error(`Missing spot ${hero} vs ${villain ?? '-'}`)
  return s
}
const rfi = (pos: string) => findSpot(S.rfi, pos)
const vsOpen = (hero: string, villain: string) => findSpot(S.vsOpen, hero, villain)
const vs3bet = (hero: string, villain: string) => findSpot(S.vs3bet, hero, villain)

const idxOf = (s: SpotSummary, kind: PreflopAction['kind']) => s.actions.findIndex((a) => a.kind === kind)
const raiseOf = (s: SpotSummary) => s.actions.find((a) => a.kind === 'raise')
const raiseTo = (s: SpotSummary) => raiseOf(s)?.toBb ?? 0
const foldPct = (s: SpotSummary) => s.totals[idxOf(s, 'fold')]
const openPct = (pos: string) => round(100 - foldPct(rfi(pos)), 1)
/** How often a hand class is opened from a position, 0 to 100. */
const openFreq = (pos: string, h: number) => {
  const s = rfi(pos)
  return s.mix[h][idxOf(s, 'raise')]
}

const p1 = (x: number) => `${round(x, 1)}%`
const p0 = (x: number) => `${Math.round(x)}%`

/** Name of an action in this spot: "Fold", "Call", "3-bet to 10bb", "All-in". */
function moveName(s: SpotSummary, a: PreflopAction): string {
  if (a.kind === 'fold') return 'Fold'
  if (a.kind === 'call') return 'Call'
  if (a.kind === 'allin') return 'All-in'
  const n = { open: 'Open', vsOpen: '3-bet', vs3bet: '4-bet', vs4bet: '5-bet' }[s.type]
  return `${n} to ${fmtBb(a.toBb ?? 0)}`
}

const spotTitle = (s: SpotSummary) =>
  ({
    open: `${s.hero} opens first in`,
    vsOpen: `${s.hero} vs ${s.villain} open`,
    vs3bet: `${s.hero} opens, ${s.villain} 3-bets`,
    vs4bet: `${s.hero} 3-bets, ${s.villain} 4-bets`,
  })[s.type]

/** One sentence describing how the hand got here. */
function spotStory(s: SpotSummary): string {
  const before = (pos: string) => OPENERS.slice(0, OPENERS.indexOf(pos))
  const folds = (players: string[]) =>
    players.length === 0 ? '' : players.length === 1 ? `${players[0]} folds. ` : `${players.join(', ')} fold. `
  switch (s.type) {
    case 'open':
      return `${folds(before(s.hero))}${s.hero} is first to act with ${fmtBb(s.potBb)} in the pot (the blinds).`
    case 'vsOpen': {
      const open = raiseTo(rfi(s.villain!))
      const seats = [...OPENERS, 'BB']
      const between = seats.slice(seats.indexOf(s.villain!) + 1, seats.indexOf(s.hero))
      return `${folds(before(s.villain!))}${s.villain} opens to ${fmtBb(open)}. ${folds(between)}${s.hero} must call ${fmtBb(s.toCallBb)} more into a ${fmtBb(s.potBb)} pot.`
    }
    case 'vs3bet': {
      const three = raiseTo(vsOpen(s.villain!, s.hero))
      return `${s.hero} opens to ${fmtBb(raiseTo(rfi(s.hero)))} and ${s.villain} 3-bets to ${fmtBb(three)}. ${s.hero} must call ${fmtBb(s.toCallBb)} more into a ${fmtBb(s.potBb)} pot.`
    }
    case 'vs4bet':
      return `${s.villain} opens, ${s.hero} 3-bets and ${s.villain} 4-bets. ${s.hero} must call ${fmtBb(s.toCallBb)} more into a ${fmtBb(s.potBb)} pot.`
  }
}

const solverHref = (s: SpotSummary) => `/solver?s=${S.solution}&l=${encodeURIComponent(s.key)}`

/** Hands a spot plays one way at least `min`% of the time, with that action. Only hands fully in range. */
function clearHands(s: SpotSummary, min = 90): { h: number; a: number }[] {
  const out: { h: number; a: number }[] = []
  for (let h = 0; h < 169; h++) {
    if (s.reach[h] < 95) continue
    const a = s.mix[h].findIndex((f) => f >= min)
    if (a >= 0) out.push({ h, a })
  }
  return out
}

/**
 * Picks a clear-cut hand, first choosing the action evenly among those with enough clear
 * hands, so the answer is not "fold" most of the time.
 */
function pickClear(s: SpotSummary, rng: Rng): { h: number; a: number } {
  const clear = clearHands(s)
  const byAction = s.actions.map((_, a) => clear.filter((c) => c.a === a)).filter((g) => g.length >= 2)
  return pick(pick(byAction, rng), rng)
}

/** Hands that are a clear open or a clear fold here but play the other way from some other seat. */
function boundaryHands(pos: string): { h: number; open: boolean }[] {
  const out: { h: number; open: boolean }[] = []
  for (let h = 0; h < 169; h++) {
    const here = openFreq(pos, h)
    if (here > 10 && here < 90) continue
    if (OPENERS.some((p) => Math.abs(openFreq(p, h) - here) >= 80)) out.push({ h, open: here >= 90 })
  }
  return out
}

/** Two cards to show for a hand class: spades and hearts, or two spades when suited. */
function showCards(h: number): Card[] {
  const c = H[h]
  const card = (rank: number, suit: number) => rank * 4 + suit
  if (c.kind === 'suited') return [card(c.hi, 3), card(c.lo, 3)]
  return [card(c.hi, 3), card(c.lo, 2)]
}

// ---------- Pots and stack-to-pot ratio ----------

interface PotStory {
  label: string
  text: string
  working: string
  pot: number
  stack: number
  oop: string
  ip: string
}

const POT_STORIES: PotStory[] = (() => {
  const btnOpen = raiseTo(rfi('BTN'))
  const coOpen = raiseTo(rfi('CO'))
  const sbOpen = raiseTo(rfi('SB'))
  const bb3 = raiseTo(vsOpen('BB', 'BTN'))
  const btn3 = raiseTo(vsOpen('BTN', 'CO'))
  const co4 = raiseTo(vs3bet('CO', 'BTN'))
  const stories: Omit<PotStory, 'pot' | 'stack' | 'oop' | 'ip' | 'label'>[] = [
    {
      text: `The button opens to ${fmtBb(btnOpen)}, the small blind folds and the big blind calls.`,
      working: `${btnOpen} + ${btnOpen} (two players in for ${fmtBb(btnOpen)}) + 0.5 (the small blind's dead blind)`,
    },
    {
      text: `Everyone folds to the small blind, who opens to ${fmtBb(sbOpen)}. The big blind calls.`,
      working: `${sbOpen} + ${sbOpen} (no dead money: both blinds are in the pot)`,
    },
    {
      text: `The button opens to ${fmtBb(btnOpen)}, the small blind folds, the big blind 3-bets to ${fmtBb(bb3)} and the button calls.`,
      working: `${bb3} + ${bb3} + 0.5 (the small blind's dead blind)`,
    },
    {
      text: `The cutoff opens to ${fmtBb(coOpen)}, the button 3-bets to ${fmtBb(btn3)}, both blinds fold and the cutoff calls.`,
      working: `${btn3} + ${btn3} + 0.5 + 1 (both blinds are dead)`,
    },
    {
      text: `The cutoff opens to ${fmtBb(coOpen)}, the button 3-bets to ${fmtBb(btn3)}, the blinds fold, the cutoff 4-bets to ${fmtBb(co4)} and the button calls.`,
      working: `${co4} + ${co4} + 0.5 + 1 (both blinds are dead)`,
    },
  ]
  return S.pots.map((p, i) => ({ ...stories[i], label: p.label, pot: p.potBb, stack: p.stackBb, oop: p.oop, ip: p.ip }))
})()

const sprOf = (p: PotStory) => round(p.stack / p.pot, 1)

// ---------- Widgets ----------

function SpotExplorer({
  title,
  spots,
  optionLabel,
}: {
  title: string
  spots: SpotSummary[]
  optionLabel: (s: SpotSummary) => string
}) {
  const [i, setI] = useState(0)
  const [hand, setHand] = useState<number | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const spot = spots[i]
  const colours = actionColours(spot)
  const order = drawOrder(spot)
  const shown = hover ?? hand
  return (
    <Panel title={title} tag={<span className="tag">Solved ranges</span>}>
      <Segmented
        label="Spot"
        value={i}
        onChange={(j) => {
          setI(j)
          setHand(null)
        }}
        options={spots.map((s, j) => ({ value: j, label: optionLabel(s) }))}
      />
      <p className="muted small">{spotStory(spot)}</p>
      <StrategyGrid
        strategy={spot.mix}
        colours={colours}
        order={order}
        reach={spot.reach.map((r) => r / 100)}
        rangeHeight
        selected={hand}
        onSelect={setHand}
        onHover={setHover}
        label={`${spotTitle(spot)}: strategy by starting hand`}
      />
      <div className="stack" style={{ marginTop: 12, gap: 4, maxWidth: 600 }}>
        {order.map((a) => (
          <div key={spot.actions[a].id} className="act-row">
            <span className="swatch" style={{ background: colours[a] }} />
            <span style={{ flex: 1 }}>{moveName(spot, spot.actions[a])}</span>
            <span className="num">{p1(spot.totals[a])}</span>
            <span className="num faint small" style={{ minWidth: 90, textAlign: 'right' }}>
              {Math.round((spot.totals[a] / 100) * spot.combos)} combos
            </span>
          </div>
        ))}
      </div>
      <p className="small" style={{ marginBottom: 0 }}>
        {shown === null ? (
          <span className="muted">Hover over or tap a hand to see its exact mix.</span>
        ) : spot.reach[shown] === 0 ? (
          <>
            <code>{H[shown].name}</code> <span className="muted">never reaches this spot: {spot.hero} folded it earlier.</span>
          </>
        ) : (
          <>
            <code>{H[shown].name}</code>:{' '}
            {order
              .filter((a) => spot.mix[shown][a] > 0)
              .map((a) => `${moveName(spot, spot.actions[a]).toLowerCase()} ${spot.mix[shown][a]}%`)
              .join(', ')}
            {spot.reach[shown] < 100 && <span className="muted"> ({spot.reach[shown]}% of this hand is still in range)</span>}
          </>
        )}
      </p>
      <p className="small" style={{ marginBottom: 0 }}>
        <Link to={solverHref(spot)}>Open this spot in the solver →</Link>
      </p>
    </Panel>
  )
}

function OpenOrFoldDrill() {
  const draw = () => {
    const pos = pick(OPENERS)
    return { pos, h: pick(boundaryHands(pos)).h }
  }
  const [q, setQ] = useState(draw)
  const [guess, setGuess] = useState<boolean | null>(null)
  const [tally, setTally] = useState({ right: 0, total: 0 })
  const freq = openFreq(q.pos, q.h)
  const opens = freq >= 50
  const answer = (g: boolean) => {
    setGuess(g)
    setTally((t) => ({ right: t.right + (g === opens ? 1 : 0), total: t.total + 1 }))
  }
  return (
    <Panel
      title="Open or fold?"
      tag={<span className="tag">{tally.total ? `${tally.right} / ${tally.total} right` : 'Practice · not scored'}</span>}
    >
      <div className="btn-row" style={{ gap: 14 }}>
        <Cards cards={showCards(q.h)} size="lg" />
        <div>
          <div style={{ fontWeight: 700, fontSize: '1.15rem' }}>
            <code>{H[q.h].name}</code> in the {q.pos}
          </div>
          <div className="muted small">{spotStory(rfi(q.pos))}</div>
        </div>
      </div>
      {guess === null ? (
        <div className="btn-row" style={{ marginTop: 14 }}>
          <button className="btn btn-primary" onClick={() => answer(true)}>
            Open to {fmtBb(raiseTo(rfi(q.pos)))}
          </button>
          <button className="btn" onClick={() => answer(false)}>
            Fold
          </button>
        </div>
      ) : (
        <div style={{ marginTop: 14 }}>
          <div className={`q-feedback ${guess === opens ? 'ok' : 'no'}`} role="status">
            <div className={`q-verdict ${guess === opens ? 'good' : 'bad'}`}>
              {guess === opens ? 'Right' : 'Not quite'} · the solution {opens ? 'opens' : 'folds'} {H[q.h].name} from the{' '}
              {q.pos} {opens ? freq : 100 - freq}% of the time.
            </div>
            <div className="table-scroll" style={{ marginTop: 8 }}>
              <table className="data">
                <thead>
                  <tr>
                    <th>{H[q.h].name} opened from</th>
                    {OPENERS.map((p) => (
                      <th key={p}>{p}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>How often</td>
                    {OPENERS.map((p) => (
                      <td key={p} style={p === q.pos ? { fontWeight: 700 } : undefined}>
                        {openFreq(p, q.h)}%
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
          <div className="btn-row" style={{ marginTop: 12 }}>
            <button
              className="btn"
              autoFocus
              onClick={() => {
                setQ(draw())
                setGuess(null)
              }}
            >
              Next hand
            </button>
          </div>
        </div>
      )}
    </Panel>
  )
}

// ---------- Questions ----------

const openOrFoldQ: QuestionGenerator = (rng) => {
  const pos = pick(OPENERS, rng)
  const { h, open } = pick(boundaryHands(pos), rng)
  const name = H[h].name
  const row = OPENERS.map((p) => `${p} ${openFreq(p, h)}%`).join(', ')
  return {
    id: 'm7-open-or-fold',
    prompt: (
      <>
        {spotStory(rfi(pos))} You hold <code>{name}</code>. In the solution, does the {pos} open this hand or fold it?
      </>
    ),
    answer: { kind: 'choice', options: [`Open to ${fmtBb(raiseTo(rfi(pos)))}`, 'Fold'], correct: open ? 0 : 1 },
    explain: (
      <>
        <strong>{open ? 'Open' : 'Fold'}.</strong> How often {name} is opened from each seat: {row}. The same hand
        changes from a fold to an open as fewer players are left to act behind.
      </>
    ),
  }
}

const rfiShareQ: QuestionGenerator = (rng) => {
  const pos = pick(OPENERS, rng)
  const others = OPENERS.filter((p) => p !== pos)
  const wrong = shuffle(others, rng).slice(0, 3)
  return {
    id: 'm7-rfi-share',
    prompt: <>When everyone folds to the {pos}, roughly what share of all starting hands does the solution open?</>,
    answer: choice(
      rng,
      `About ${p0(openPct(pos))}`,
      wrong.map((p) => `About ${p0(openPct(p))}`),
    ),
    explain: (
      <>
        <strong>About {p0(openPct(pos))}.</strong> The full ladder: {OPENERS.map((p) => `${p} ${p1(openPct(p))}`).join(', ')}.
        Each seat later in the order opens wider.
      </>
    ),
  }
}

const stealBreakEvenQ: QuestionGenerator = (rng) => {
  const size = pick([2, 2.2, 2.5, 3], rng)
  const need = size / (size + 1.5)
  return {
    id: 'm7-steal-break-even',
    prompt: (
      <>
        The button opens to {size}bb with two random cards. The blinds have 1.5bb in the pot. If the opener gave up
        whenever anyone called or raised, how often would both blinds have to fold for the open to break even?
      </>
    ),
    answer: { kind: 'number', value: round(need * 100, 1), tolerance: 1, unit: '%' },
    explain: (
      <>
        The open risks {size}bb to win 1.5bb, so it needs {size} ÷ ({size} + 1.5) = <strong>{p1(need * 100)}</strong>{' '}
        folds. This is the alpha formula from Module 5. In the solution both blinds fold to a{' '}
        {fmtBb(raiseTo(rfi('BTN')))} button open only {p1(S.btnSteal.bothFold * 100)} of the time, so the button cannot
        open any two cards. It opens hands that still make money when called.
      </>
    ),
  }
}

const bbDefendQ: QuestionGenerator = (rng) => {
  const pairs: [string, string][] = []
  for (const a of OPENERS)
    for (const b of OPENERS)
      if (OPENERS.indexOf(a) < OPENERS.indexOf(b) && foldPct(vsOpen('BB', a)) - foldPct(vsOpen('BB', b)) >= 5)
        pairs.push([a, b])
  const [early, late] = pick(pairs, rng)
  const def = (p: string) => round(100 - foldPct(vsOpen('BB', p)), 1)
  return {
    id: 'm7-bb-defend',
    prompt: <>Against which open does the big blind continue (call or 3-bet) more often in the solution?</>,
    answer: choice(rng, `Against a ${late} open`, [`Against a ${early} open`]),
    explain: (
      <>
        <strong>Against the {late} open.</strong> The big blind continues {p1(def(late))} of the time against the {late}{' '}
        and {p1(def(early))} against the {early}. A later opener has a wider, weaker range, so more of the big blind’s
        hands are worth playing.
      </>
    ),
  }
}

function spotChoiceQ(id: string, s: SpotSummary, rng: Rng): ReturnType<QuestionGenerator> {
  const { h, a } = pickClear(s, rng)
  const names = s.actions.map((x) => moveName(s, x))
  const order = drawOrder(s)
  return {
    id,
    prompt: (
      <>
        {spotStory(s)} You hold <code>{H[h].name}</code> in the {s.hero}. What does the solution do?
      </>
    ),
    answer: choice(
      rng,
      names[a],
      names.filter((_, i) => i !== a),
    ),
    explain: (
      <>
        <strong>{names[a]}</strong> with {H[h].name}:{' '}
        {order
          .filter((i) => s.mix[h][i] > 0)
          .map((i) => `${names[i].toLowerCase()} ${s.mix[h][i]}%`)
          .join(', ')}
        . Over the whole range the {s.hero} plays {order.map((i) => `${names[i].toLowerCase()} ${p1(s.totals[i])}`).join(', ')}.
      </>
    ),
  }
}

const facingOpenQ: QuestionGenerator = (rng) => spotChoiceQ('m7-facing-open', pick(S.vsOpen, rng), rng)
const vs3betQ: QuestionGenerator = (rng) => spotChoiceQ('m7-vs-3bet', pick(S.vs3bet, rng), rng)

const potSizeQ: QuestionGenerator = (rng) => {
  const p = pick(POT_STORIES, rng)
  return {
    id: 'm7-pot-size',
    prompt: <>{p.text} How big is the pot on the flop, in big blinds? Ignore rake.</>,
    answer: { kind: 'number', value: p.pot, tolerance: 0.01, unit: 'bb' },
    explain: (
      <>
        {p.working} = <strong>{fmtBb(p.pot)}</strong>. Each player who called has put in the same amount; add any blind
        that was folded.
      </>
    ),
  }
}

const sprQ: QuestionGenerator = (rng) => {
  const p = pick(POT_STORIES, rng)
  return {
    id: 'm7-spr',
    prompt: (
      <>
        {p.text} Both players started with 100bb. The flop pot is {fmtBb(p.pot)} and each player has {fmtBb(p.stack)}{' '}
        left. What is the stack-to-pot ratio (SPR), to one decimal place?
      </>
    ),
    answer: { kind: 'number', value: sprOf(p), tolerance: 0.15 },
    explain: (
      <>
        SPR = effective stack ÷ pot = {p.stack} ÷ {p.pot} = <strong>{sprOf(p)}</strong>.{' '}
        {sprOf(p) < 3
          ? 'With an SPR this low, one pot-sized bet and a call puts nearly everything in: top pair is usually strong enough to commit.'
          : sprOf(p) < 8
            ? 'A medium SPR: about two pot-sized bets get the stacks in, so strong one-pair hands often play for stacks.'
            : 'A deep SPR: there is room for three or more big bets, so one pair is rarely worth playing for all 100bb.'}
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
    q: 'Why does each seat later in the order open a wider range?',
    right: 'Fewer players are left to act, and the opener is more likely to have position after the flop',
    wrong: ['The blinds are larger for the later seats', 'Later seats have more chips behind'],
    why: 'From UTG five players can wake up with a strong hand; from the button only the two blinds can. The button also acts last after the flop against either blind.',
  },
  {
    q: 'Why does the big blind call opens far more often than any other seat?',
    right: 'It already has 1bb in the pot and closes the action, so it gets the best price',
    wrong: ['It will be in position after the flop', 'The rules require the big blind to defend'],
    why: `Against a ${fmtBb(raiseTo(rfi('BTN')))} button open the big blind calls only ${fmtBb(vsOpen('BB', 'BTN').toCallBb)} more, and nobody can raise behind it. It is out of position after the flop, which is why it still folds many hands.`,
  },
  {
    q: 'Why are 3-bets from the blinds larger (4x) than 3-bets in position (3x)?',
    right: 'Out of position you realize less equity, so you make calling more expensive for the opener',
    wrong: ['The rules require bigger raises from the blinds', 'A larger 3-bet risks less when it gets 4-bet'],
    why: 'A bigger 3-bet makes the opener fold more and lowers the SPR when called, both of which help the player who will be out of position.',
  },
  {
    q: 'Why does the button rarely just call a cutoff open in this solution?',
    right: 'Calling lets the blinds squeeze behind, while a 3-bet often wins the pot at once',
    wrong: ['Calling an open is not allowed from the button', 'The button is out of position against the cutoff'],
    why: `The button calls a cutoff open only ${p1(vsOpen('BTN', 'CO').totals[idxOf(vsOpen('BTN', 'CO'), 'call')])} of the time. A call leaves both blinds to act with a cheap call or a squeeze; a 3-bet takes the initiative and isolates the opener.`,
  },
  {
    q: 'Why are hands like A5s and A4s often 3-bet from the big blind as bluffs?',
    right: 'The ace makes it less likely the opponent holds AA or AK, and the hand still plays well when called',
    wrong: ['A5s is a premium hand that beats most ranges', 'Low cards win more often against a 4-bet'],
    why: 'Holding an ace removes some of the opponent’s strongest hands (a blocker), and a suited wheel ace can make straights and nut flushes when called.',
  },
]

const conceptQ: QuestionGenerator = (rng) => {
  const c = pick(CONCEPTS, rng)
  return {
    id: 'm7-concept',
    prompt: <>{c.q}</>,
    answer: choice(rng, c.right, c.wrong),
    explain: (
      <>
        <strong>{c.right}.</strong> {c.why}
      </>
    ),
  }
}

export const gate: QuestionGenerator[] = [
  openOrFoldQ,
  rfiShareQ,
  stealBreakEvenQ,
  bbDefendQ,
  facingOpenQ,
  vs3betQ,
  potSizeQ,
  sprQ,
  conceptQ,
  facingOpenQ,
]

export const generators = {
  openOrFoldQ,
  rfiShareQ,
  stealBreakEvenQ,
  bbDefendQ,
  facingOpenQ,
  vs3betQ,
  potSizeQ,
  sprQ,
  conceptQ,
}

// ---------- Lesson ----------

function Num({ children }: { children: ReactNode }) {
  return <strong className="num">{children}</strong>
}

const BB_SPOTS = OPENERS.map((p) => vsOpen('BB', p))
const OTHER_SPOTS = S.vsOpen.filter((s) => s.hero !== 'BB')
const totalsOf = (s: SpotSummary) => ({
  fold: s.totals[idxOf(s, 'fold')],
  call: idxOf(s, 'call') >= 0 ? s.totals[idxOf(s, 'call')] : 0,
  raise: s.totals[Math.max(idxOf(s, 'raise'), idxOf(s, 'allin'))],
})

export function Lesson() {
  const btn = vsOpen('BB', 'BTN')
  const btnT = totalsOf(btn)
  const btnCo = totalsOf(vsOpen('BTN', 'CO'))
  const sbBtn = totalsOf(vsOpen('SB', 'BTN'))
  const bb4 = S.vs4bet[0]
  const rakeBtn = S.rake.vsOpen.find((r) => r.villain === 'BTN')!
  const bbFold = (t: number[]) => t[0]
  return (
    <div className="lesson">
      <Section title="Where these ranges come from">
        <p>
          Modules 0 to 6 built the tools: pot odds, ranges, what an equilibrium is, defence frequencies and equity
          realization. This module applies them to the first decision of every hand, using ranges solved for this site.
        </p>
        <ul>
          <li>
            <strong>Game:</strong> 6-max cash, 100bb stacks, blinds 0.5bb and 1bb, no ante, no rake (a raked version is
            compared at the end).
          </li>
          <li>
            <strong>Sizes:</strong> opens to {fmtBb(raiseTo(rfi('UTG')))} ({fmtBb(raiseTo(rfi('SB')))} from the small
            blind), 3-bets to 3 times the open in position and 4 times out of position, 4-bets to about 2.3–2.7 times the
            3-bet, and 5-bets all-in.
          </li>
          <li>
            <strong>Solver:</strong> GTOpen, solved until no seat could gain more than{' '}
            {S.accuracyBb === null ? 'a few thousandths of a big blind' : `${round(S.accuracyBb, 3)}bb`} per hand by
            changing its strategy. The small blind never limps in this tree.
          </li>
        </ul>
        <Callout kind="note" title="How to read a solved range">
          <p>
            A solved range is one equilibrium of a simplified game, not a law. Mixed hands (played more than one way)
            are close decisions where either action loses little. Learn the shape of each range and the reasons behind
            it, not every percentage.
          </p>
        </Callout>
      </Section>

      <Section title="Opening first in">
        <p>
          When everyone before you has folded, you are <strong>first in</strong>. The standard play is to raise or fold;
          this first raise is the <strong>open</strong>, and the range of hands a seat opens is its <strong>RFI</strong>{' '}
          (raise first in) range.
        </p>
        <Panel>
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>Seat</th>
                  <th>Opens to</th>
                  <th>Share of hands opened</th>
                  <th>Combos</th>
                  <th>Players left to act</th>
                </tr>
              </thead>
              <tbody>
                {OPENERS.map((p, i) => (
                  <tr key={p}>
                    <td>{p}</td>
                    <td>{fmtBb(raiseTo(rfi(p)))}</td>
                    <td>{p1(openPct(p))}</td>
                    <td>{Math.round((openPct(p) / 100) * 1326)}</td>
                    <td>{5 - i}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        <p>Two things drive the widening:</p>
        <ul>
          <li>
            <strong>Fewer players behind.</strong> Each player still to act might wake up with a strong hand. From UTG
            there are five of them; from the button, two.
          </li>
          <li>
            <strong>Position.</strong> The button acts last on every street after the flop, so its hands realize more of
            their equity (Module 6). The small blind opens the widest of all because only one player is left, even though
            it will be out of position.
          </li>
        </ul>
        <SpotExplorer title="Opening ranges by seat" spots={S.rfi} optionLabel={(s) => s.hero} />
        <p>
          Look at what gets added as you move from UTG to the button: first more suited hands and offsuit broadways, then
          small pairs, suited kings and connected offsuit hands. Offsuit hands with a weak kicker, such as{' '}
          <code>A2o</code>, stay folds even on the button in this solution, because they are often dominated when called.
        </p>
        <OpenOrFoldDrill />
        <TryIt generators={[openOrFoldQ, rfiShareQ]} />
      </Section>

      <Section title="What an open is risking">
        <p>
          An open risks the raise to win the blinds. If it only ever won when both blinds folded, Module 5’s alpha formula
          says how often they would need to fold:
        </p>
        <Formula>folds needed = open ÷ (open + blinds)</Formula>
        <Worked
          title="A 2.5bb button open"
          steps={[
            <>The open risks 2.5bb. The blinds are 0.5 + 1 = 1.5bb.</>,
            <>
              2.5 ÷ (2.5 + 1.5) = <strong>62.5%</strong>. The blinds would have to fold that often for any two cards to
              profit immediately.
            </>,
            <>
              In the solution the small blind folds {p1(S.btnSteal.sbFold * 100)} and the big blind{' '}
              {p1(S.btnSteal.bbFold * 100)}, so both fold only <Num>{p1(S.btnSteal.bothFold * 100)}</Num> of the time.
            </>,
            <>
              So the button cannot open any two cards. It opens the {p1(openPct('BTN'))} of hands that still make money
              when they are called.
            </>,
          ]}
        />
        <TryIt generators={[stealBreakEvenQ]} />
      </Section>

      <Section title="Facing an open">
        <p>
          When someone has opened, you have three choices: <strong>fold</strong>, <strong>call</strong> (also called
          flatting), or <strong>3-bet</strong> (re-raise; the blinds count as the first bet and the open as the second).
        </p>
        <h3>The big blind</h3>
        <p>
          The big blind has 1bb in the pot already and is last to act, so nobody can raise behind it. That is the best
          price at the table, and it is why the big blind calls far more than any other seat.
        </p>
        <Panel>
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>Big blind vs open from</th>
                  <th>Fold</th>
                  <th>Call</th>
                  <th>3-bet</th>
                </tr>
              </thead>
              <tbody>
                {BB_SPOTS.map((s) => {
                  const t = totalsOf(s)
                  return (
                    <tr key={s.villain} className={s.villain === 'BTN' ? 'hl' : undefined}>
                      <td>
                        {s.villain} ({fmtBb(raiseTo(rfi(s.villain!)))})
                      </td>
                      <td>{p1(t.fold)}</td>
                      <td>{p1(t.call)}</td>
                      <td>{p1(t.raise)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </Panel>
        <p>
          The later the opener, the wider their range and the more the big blind defends. Against the button it continues{' '}
          <Num>{p1(btnT.call + btnT.raise)}</Num> of the time, mostly by calling. That is less than the pot odds alone
          would suggest: out of position, many hands realize too little of their equity to call (Module 6).
        </p>
        <SpotExplorer title="Big blind defence" spots={BB_SPOTS} optionLabel={(s) => `vs ${s.villain}`} />
        <h3>The other seats</h3>
        <p>
          Every other seat faces the risk that a player behind it squeezes (3-bets after an open and a call). Without the
          big blind’s discount, calling is much less attractive, so these seats mostly <strong>3-bet or fold</strong>. The
          button calls a cutoff open only {p1(btnCo.call)} of the time and 3-bets {p1(btnCo.raise)}. The small blind
          against the button folds {p1(sbBtn.fold)}, calls {p1(sbBtn.call)} and 3-bets {p1(sbBtn.raise)}.
        </p>
        <SpotExplorer title="Other seats facing an open" spots={OTHER_SPOTS} optionLabel={(s) => `${s.hero} vs ${s.villain}`} />
        <TryIt generators={[facingOpenQ, bbDefendQ]} />
      </Section>

      <Section title="3-bets and 4-bets">
        <p>
          A 3-bet range mixes <strong>value hands</strong>, which want to get more money in, with{' '}
          <strong>bluffs</strong>, which would rather win the pot now. Module 5 showed why a betting range needs both:
          without bluffs, the opponent can fold everything but the nuts.
        </p>
        <p>
          The best bluffs are not the weakest hands. In the big blind against the button, the solution 3-bets suited
          wheel aces like <code>A5s</code>–<code>A3s</code> and suited connectors more than hands like <code>ATs</code>.
          The ace in <code>A5s</code> is a <strong>blocker</strong>: holding it makes AA and AK less likely for the
          opponent. And when the 3-bet is called, a suited hand can still make flushes and straights.
        </p>
        <Panel>
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>Opener facing a 3-bet</th>
                  <th>3-bet to</th>
                  <th>Fold</th>
                  <th>Call</th>
                  <th>4-bet</th>
                </tr>
              </thead>
              <tbody>
                {S.vs3bet.map((s) => {
                  const t = totalsOf(s)
                  return (
                    <tr key={s.key}>
                      <td>
                        {s.hero} vs {s.villain}
                      </td>
                      <td>{fmtBb(raiseTo(vsOpen(s.villain!, s.hero)))}</td>
                      <td>{p1(t.fold)}</td>
                      <td>{p1(t.call)}</td>
                      <td>{p1(t.raise)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </Panel>
        <p>
          The opener folds roughly half its range to a 3-bet. Against a 3-bet from the blinds it calls more, because it
          will be in position after the flop. Against a 3-bet from a later seat it 4-bets more, since it would be out of
          position if it called.
        </p>
        <SpotExplorer title="Facing a 3-bet" spots={S.vs3bet} optionLabel={(s) => `${s.hero} vs ${s.villain}`} />
        <p>
          One step further: when the big blind 3-bets the button and the button 4-bets, the big blind folds{' '}
          {p1(bb4.totals[idxOf(bb4, 'fold')])}, calls {p1(bb4.totals[idxOf(bb4, 'call')])} and goes all-in{' '}
          {p1(bb4.totals[idxOf(bb4, 'allin')])}. By the fourth raise the stacks are so committed that the only raise left
          is all-in.
        </p>
        <TryIt generators={[vs3betQ, conceptQ]} />
      </Section>

      <Section title="Stack-to-pot ratio">
        <p>
          Every raise before the flop grows the pot and shrinks the stacks behind it. The{' '}
          <strong>stack-to-pot ratio</strong>, or <strong>SPR</strong>, measures what is left:
        </p>
        <Formula>SPR = effective stack ÷ pot on the flop</Formula>
        <p>
          The <strong>effective stack</strong> is the smaller of the two stacks: nobody can win more than that. All the
          stacks here start at 100bb.
        </p>
        <Panel>
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>Pot type</th>
                  <th>Pot</th>
                  <th>Stacks left</th>
                  <th>SPR</th>
                </tr>
              </thead>
              <tbody>
                {POT_STORIES.map((p) => (
                  <tr key={p.label}>
                    <td>{p.label}</td>
                    <td>{fmtBb(p.pot)}</td>
                    <td>{fmtBb(p.stack)}</td>
                    <td>{sprOf(p)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        <ul>
          <li>
            <strong>High SPR (above about 8):</strong> single-raised pots. There is room for three or more big bets, so
            one pair is rarely worth all 100bb. Position and playability matter most.
          </li>
          <li>
            <strong>Medium SPR (about 3 to 8):</strong> 3-bet pots. Two pot-sized bets get the stacks in, so top pair
            with a good kicker often plays for stacks.
          </li>
          <li>
            <strong>Low SPR (below about 3):</strong> 4-bet pots. One bet and a call commits nearly everything, so the
            hand is largely decided before the flop.
          </li>
        </ul>
        <p>
          This is one reason 3-bet ranges are built the way they are: a hand that is happy with a low SPR (strong pairs
          and big aces) and a hand that plays well when called (suited hands) both fit.
        </p>
        <TryIt generators={[potSizeQ, sprQ]} />
      </Section>

      <Section title="What rake changes">
        <p>
          Rake is the house’s cut of each pot. In the raked solution (5% capped at 3bb, taken only when a flop is dealt),
          calling becomes more expensive, because a called pot reaches the flop and pays rake, while a pot won by a
          raise usually does not.
        </p>
        <Panel>
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th />
                  <th>No rake</th>
                  <th>5% rake, 3bb cap</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Big blind folds to a button open</td>
                  <td>{p1(btnT.fold)}</td>
                  <td>{p1(bbFold(rakeBtn.totals))}</td>
                </tr>
                <tr>
                  <td>Big blind 3-bets against a button open</td>
                  <td>{p1(btnT.raise)}</td>
                  <td>{p1(rakeBtn.totals[2])}</td>
                </tr>
                <tr>
                  <td>Both blinds fold to a button open</td>
                  <td>{p1(S.btnSteal.bothFold * 100)}</td>
                  <td>{p1(S.rake.btnSteal.bothFold * 100)}</td>
                </tr>
                {S.rake.rfi.map((r) => (
                  <tr key={r.hero}>
                    <td>{r.hero} opens</td>
                    <td>{p1(openPct(r.hero))}</td>
                    <td>{p1(r.open)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        <p>
          With rake the big blind calls much less and 3-bets a little more, and since the blinds fold more, stealing gets
          slightly better: most seats open a little wider. GTOpen notes its calling ranges come out tighter than a full
          solve, so treat the raked big blind’s folds as an upper estimate.
        </p>
      </Section>

      <Section title="What this means in practice">
        <ul>
          <li>
            <strong>Open tighter early and wider late.</strong> Roughly {p0(openPct('UTG'))} of hands from UTG,{' '}
            {p0(openPct('BTN'))} from the button and {p0(openPct('SB'))} from the small blind.
          </li>
          <li>
            <strong>Defend the big blind mostly by calling.</strong> Defend wider the later the opener, and fold hands
            that would play badly out of position.
          </li>
          <li>
            <strong>Elsewhere, prefer 3-bet or fold.</strong> Calling in front of players who can squeeze is rarely
            better than either.
          </li>
          <li>
            <strong>Pick 3-bet bluffs with blockers and playability.</strong> Suited wheel aces and suited connectors
            beat random weak hands.
          </li>
          <li>
            <strong>Know the SPR you are creating.</strong> Each raise before the flop decides how deep the rest of the
            hand will be.
          </li>
        </ul>
        <p>
          The <Link to="/practice">preflop trainer</Link> drills all of these spots with real hands, and the{' '}
          <Link to="/solver">solver page</Link> lets you click through every line.
        </p>
      </Section>

      <Section title="Before the quiz">
        <Misconceptions
          items={[
            {
              claim: 'Every seat should open roughly the same range.',
              truth: false,
              why: `The solution opens ${p1(openPct('UTG'))} of hands from UTG and ${p1(openPct('BTN'))} from the button. Fewer players behind and better position make many more hands profitable.`,
            },
            {
              claim: 'Calling an open is always worse than 3-betting or folding.',
              truth: false,
              why: `It is often worse for seats that can be squeezed, but the big blind calls a button open ${p1(btnT.call)} of the time. With its discount and the last action, calling is its main defence.`,
            },
            {
              claim: 'A 3-bet range should contain only strong hands.',
              truth: false,
              why: 'Without bluffs, the opener could fold everything but the best hands. The solution 3-bets hands like A5s and suited connectors as bluffs, because they block strong hands and play well when called.',
            },
            {
              claim: 'The lower the SPR, the more often top pair should commit its stack.',
              truth: true,
              why: 'With little behind relative to the pot, one bet and a call puts most of the stack in, so a strong pair cannot be pushed off the hand and is usually ahead of the range it faces.',
            },
            {
              claim: 'Rake barely changes preflop strategy.',
              truth: false,
              why: `With 5% rake capped at 3bb, the big blind folds to a button open ${p1(bbFold(rakeBtn.totals))} of the time instead of ${p1(btnT.fold)}.`,
            },
          ]}
        />
        <div style={{ marginTop: 14 }}>
          <GateQuiz moduleId="m7" generators={gate} />
        </div>
      </Section>
    </div>
  )
}
