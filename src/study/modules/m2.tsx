import { useState } from 'react'
import { dealCards, pick, rankOf } from '../../poker/cards'
import { pct } from '../../poker/math'
import {
  HAND_CLASSES,
  TOTAL_COMBOS,
  classCombos,
  combosInClass,
  countCombos,
  emptyRange,
  parseRange,
  rangeToString,
  type Range,
} from '../../poker/range'
import { GateQuiz, Misconceptions, TryIt } from '../../quiz/Quizzes'
import { choice, type QuestionGenerator } from '../../quiz/types'
import { Cards } from '../../ui/cards'
import { Segmented, Stat } from '../../ui/controls'
import { Callout, Panel, Section, Worked } from '../../ui/lesson'
import { RangeGrid } from '../../ui/RangeGrid'

const PRESETS: { label: string; range: string }[] = [
  { label: 'Premiums', range: 'TT+,AQs+,AKo' },
  { label: 'Top 15%', range: '77+,A9s+,KTs+,QTs+,JTs,ATo+,KJo+' },
  { label: 'Suited connectors', range: 'T9s,98s,87s,76s,65s,54s' },
  { label: 'All pairs', range: '22+' },
]

function RangePainter() {
  const [range, setRange] = useState<Range>(() => parseRange(PRESETS[0].range))
  const [text, setText] = useState(PRESETS[0].range)
  const [error, setError] = useState('')
  const [brush, setBrush] = useState(1)
  const combos = countCombos(range)

  const fromGrid = (next: Range) => {
    setRange(next)
    setText(rangeToString(next))
    setError('')
  }
  const fromText = (value: string) => {
    try {
      setRange(parseRange(value))
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not read that range')
    }
  }

  return (
    <Panel title="Build a range" tag={<span className="tag">Interactive</span>}>
      <div className="grid-2">
        <RangeGrid range={range} onChange={fromGrid} brush={brush} label="Paintable range grid" />
        <div className="stack">
          <div className="stats">
            <Stat label="Combos" value={Number(combos.toFixed(1))} note={`of ${TOTAL_COMBOS.toLocaleString()}`} />
            <Stat label="Share of all hands" value={pct(combos / TOTAL_COMBOS)} />
          </div>
          <div>
            <div className="muted small" style={{ marginBottom: 4 }}>
              Brush weight (how often the hand is in the range)
            </div>
            <Segmented
              label="Brush weight"
              value={brush}
              onChange={setBrush}
              options={[
                { value: 1, label: '100%' },
                { value: 0.5, label: '50%' },
                { value: 0.25, label: '25%' },
              ]}
            />
          </div>
          <div>
            <div className="muted small" style={{ marginBottom: 4 }}>
              Range notation (press Enter to apply)
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                fromText(text)
              }}
            >
              <input
                className="field field-wide mono"
                value={text}
                spellCheck={false}
                aria-label="Range notation"
                onChange={(e) => setText(e.target.value)}
                onBlur={() => fromText(text)}
              />
            </form>
            {error && <div className="bad small">{error}</div>}
          </div>
          <div className="btn-row">
            {PRESETS.map((p) => (
              <button
                key={p.label}
                className="btn btn-sm"
                onClick={() => {
                  setText(p.range)
                  fromText(p.range)
                }}
              >
                {p.label}
              </button>
            ))}
            <button className="btn btn-sm btn-ghost" onClick={() => fromGrid(emptyRange())}>
              Clear
            </button>
          </div>
          <p className="muted small" style={{ margin: 0 }}>
            Click or drag on the grid to add and remove hands. Suited hands sit above the diagonal, offsuit hands below,
            pairs on it.
          </p>
        </div>
      </div>
    </Panel>
  )
}

const SHAPES: { name: string; range: string; text: string }[] = [
  {
    name: 'Linear',
    range: '77+,ATs+,KTs+,QTs+,JTs,AJo+,KQo',
    text: 'The best hands, from the top down, with no gaps. Typical of an opening raise.',
  },
  {
    name: 'Polarized',
    range: 'QQ+,AKs,AKo,A5s-A2s,76s,65s,54s',
    text: 'Very strong hands plus weak hands used as bluffs, and nothing in between. Typical of big bets and many re-raises.',
  },
  {
    name: 'Condensed',
    range: 'TT-66,AQs-ATs,KQs,KJs,QJs,JTs,T9s,AQo,AJo,KQo',
    text: 'Medium-strength hands only: the best were raised and the worst were folded. Typical of a call.',
  },
  {
    name: 'Capped',
    range: 'JJ-22,AQs-A2s,KQs-K9s,QJs-Q9s,JTs,J9s,T9s,98s,87s,76s,AQo-ATo,KQo,KJo',
    text: 'Any range missing the strongest hands, because those would have been played differently. A capped range is vulnerable to big bets.',
  },
]

function ShapeGallery() {
  return (
    <div className="grid-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
      {SHAPES.map((s) => (
        <Panel key={s.name}>
          <RangeGrid range={parseRange(s.range)} mini label={`${s.name} range`} />
          <h3 style={{ marginTop: 10 }}>{s.name}</h3>
          <p className="muted small" style={{ margin: '4px 0 0' }}>
            {s.text}
          </p>
        </Panel>
      ))}
    </div>
  )
}

// ---------- Question generators ----------

const classCount: QuestionGenerator = (rng) => {
  const h = pick(HAND_CLASSES, rng)
  const any = h.kind !== 'pair' && rng() < 0.3
  const name = any ? h.name.slice(0, 2) : h.name
  const n = any ? 16 : combosInClass(h.kind)
  return {
    id: 'm2-class-count',
    prompt: (
      <>
        How many different two-card combinations make up <code>{name}</code>?
      </>
    ),
    answer: { kind: 'number', value: n, tolerance: 0 },
    explain: any ? (
      <>
        With no suffix, {name} means suited and offsuit together: 4 × 4 = <strong>16</strong> (4 suited + 12 offsuit).
      </>
    ) : h.kind === 'pair' ? (
      <>
        A pair picks 2 of the 4 suits: <strong>6</strong> ways.
      </>
    ) : h.kind === 'suited' ? (
      <>
        One combo per suit: <strong>4</strong>.
      </>
    ) : (
      <>
        4 × 4 = 16 pairings, minus the 4 suited ones: <strong>12</strong>.
      </>
    ),
  }
}

const blockedCount: QuestionGenerator = (rng) => {
  const board = dealCards(3, [], rng)
  const boardRank = rankOf(pick(board, rng))
  // Choose a hand class that uses a rank on the board, so card removal matters.
  const candidates = HAND_CLASSES.filter((h) => h.hi === boardRank || h.lo === boardRank)
  const h = pick(candidates, rng)
  const n = classCombos(h, board).length
  const full = combosInClass(h.kind)
  return {
    id: 'm2-blocked-count',
    prompt: (
      <div className="stack">
        <div>
          The flop is <Cards cards={board} />
        </div>
        <div>
          How many combos of <code>{h.name}</code> can your opponent still hold?
        </div>
      </div>
    ),
    answer: { kind: 'number', value: n, tolerance: 0 },
    explain: (
      <>
        Normally {h.name} has {full} combos. Remove every combo that would need a card already on the board, and{' '}
        <strong>{n}</strong> remain.
        {h.kind === 'pair' && n === 3 ? ' Three cards of that rank are left: 3 ways to pick two.' : ''}
        {h.kind === 'pair' && n === 1 ? ' Only two cards of that rank are left: 1 way.' : ''}
      </>
    ),
  }
}

const PAIR_PIECES = ['QQ+', 'JJ+', 'TT+', '99-77', '88+']
const SUITED_PIECES = ['AKs', 'AQs+', 'ATs+', 'A5s-A2s', 'KQs', 'JTs', '98s-76s']
const OFFSUIT_PIECES = ['AKo', 'AQo+', 'KQo', 'AJo+']

function randomRangeText(rng: () => number): string {
  const parts = [pick(PAIR_PIECES, rng), pick(SUITED_PIECES, rng)]
  if (rng() < 0.7) parts.push(pick(OFFSUIT_PIECES, rng))
  return parts.join(', ')
}

const rangeTotal: QuestionGenerator = (rng) => {
  const text = randomRangeText(rng)
  const range = parseRange(text)
  const n = countCombos(range)
  const breakdown = text
    .split(', ')
    .map((p) => `${p} = ${countCombos(parseRange(p))}`)
    .join('; ')
  return {
    id: 'm2-range-total',
    prompt: (
      <>
        How many combos are in the range <code>{text}</code>?
      </>
    ),
    answer: { kind: 'number', value: n, tolerance: 0 },
    explain: (
      <>
        {breakdown}. Total: <strong>{n}</strong>. (Each pair is 6 combos, each suited hand 4, each offsuit hand 12.)
      </>
    ),
  }
}

const rangePercent: QuestionGenerator = (rng) => {
  const n = pick([26, 50, 66, 100, 133, 200, 265, 331, 400, 663], rng)
  const p = (n / TOTAL_COMBOS) * 100
  return {
    id: 'm2-range-percent',
    prompt: <>A range contains {n} combos. Roughly what percentage of all starting hands is that?</>,
    answer: { kind: 'number', value: Number(p.toFixed(1)), tolerance: Math.max(0.6, p * 0.06), unit: '%' },
    explain: (
      <>
        {n} ÷ 1,326 = <strong>{p.toFixed(1)}%</strong>. A handy anchor: 13 combos is about 1%.
      </>
    ),
  }
}

const HOLDINGS: { name: string; n: number }[] = [
  { name: 'pocket aces', n: 6 },
  { name: 'ace-king suited', n: 4 },
  { name: 'ace-king offsuit', n: 12 },
  { name: 'any ace-king', n: 16 },
  { name: 'any pocket pair from tens to aces', n: 30 },
  { name: 'any suited ace', n: 48 },
  { name: 'seven-deuce offsuit', n: 12 },
  { name: 'jack-ten suited', n: 4 },
]

const moreLikely: QuestionGenerator = (rng) => {
  const a = pick(HOLDINGS, rng)
  let b = pick(HOLDINGS, rng)
  while (b.name === a.name) b = pick(HOLDINGS, rng)
  const correct = a.n === b.n ? 2 : a.n > b.n ? 0 : 1
  return {
    id: 'm2-more-likely',
    prompt: <>Which is a random player more likely to be dealt?</>,
    answer: {
      kind: 'choice',
      options: [cap(a.name), cap(b.name), 'They are equally likely'],
      correct,
    },
    explain: (
      <>
        {cap(a.name)}: {a.n} combos. {cap(b.name)}: {b.n} combos.{' '}
        {correct === 2 ? 'The same number, so equally likely.' : 'More combos means more likely.'}
      </>
    ),
  }
}

const cap = (s: string) => s[0].toUpperCase() + s.slice(1)

const SHAPE_CLUES: { clue: string; shape: string }[] = [
  { clue: 'Only very strong hands and weak bluffs, with nothing in between.', shape: 'Polarized' },
  { clue: 'The top 15% of hands, from the best down, with no gaps.', shape: 'Linear' },
  { clue: 'Medium-strength hands: the best and the worst have both been removed.', shape: 'Condensed' },
  {
    clue: 'A caller’s range that cannot include AA or KK, because those hands would have re-raised.',
    shape: 'Capped',
  },
  { clue: 'A river bet made with the nuts or with missed draws, never with one-pair hands.', shape: 'Polarized' },
]

const shapeId: QuestionGenerator = (rng) => {
  const c = pick(SHAPE_CLUES, rng)
  const names = ['Linear', 'Polarized', 'Condensed', 'Capped']
  return {
    id: 'm2-shape',
    prompt: (
      <>
        Which word best describes this range? <em>{c.clue}</em>
      </>
    ),
    answer: choice(
      rng,
      c.shape,
      names.filter((n) => n !== c.shape),
    ),
    explain: (
      <>
        <strong>{c.shape}.</strong> {SHAPES.find((s) => s.name === c.shape)!.text}
      </>
    ),
  }
}

const NOTATION: { q: string; right: string; wrong: string[] }[] = [
  { q: 'ATs+', right: 'ATs, AJs, AQs, AKs', wrong: ['ATs only', 'ATs and every better suited hand', 'ATs, KTs, QTs, JTs'] },
  { q: '88+', right: '88, 99, TT, JJ, QQ, KK, AA', wrong: ['88 only', '88 and any hand containing an eight', '22 through 88'] },
  { q: 'KJo+', right: 'KJo, KQo', wrong: ['KJo, KQo, AKo', 'KJo, AJo', 'KJo, KQo, KJs, KQs'] },
  { q: '76s-54s', right: '76s, 65s, 54s', wrong: ['76s, 54s', '76s, 75s, 74s, 65s, 64s, 54s', '76s, 75s, 65s, 54s'] },
  { q: 'AK', right: 'AKs and AKo (16 combos)', wrong: ['AKs only (4 combos)', 'AKo only (12 combos)', 'AA, KK and AK'] },
]

const notation: QuestionGenerator = (rng) => {
  const n = pick(NOTATION, rng)
  return {
    id: 'm2-notation',
    prompt: (
      <>
        Which hands does <code>{n.q}</code> stand for?
      </>
    ),
    answer: choice(rng, n.right, n.wrong),
    explain: (
      <>
        <code>{n.q}</code> = {n.right}. A plus sign keeps the top card and raises the kicker (or raises the pair); a dash
        spans between two hands.
      </>
    ),
  }
}

export const gate: QuestionGenerator[] = [
  classCount,
  blockedCount,
  rangeTotal,
  rangePercent,
  moreLikely,
  shapeId,
  notation,
  blockedCount,
  rangeTotal,
]

export const generators = { classCount, blockedCount, rangeTotal, rangePercent, moreLikely, shapeId, notation }

export function Lesson() {
  return (
    <div className="lesson">
      <Section title="Counting combinations">
        <p>
          There are 52 × 51 ÷ 2 = <strong>1,326</strong> different two-card starting hands. Ignoring exact suits they
          fall into <strong>169</strong> classes such as <code>AKs</code> or <code>77</code>, but the classes are not
          equally common:
        </p>
        <Panel>
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>Type</th>
                  <th>Combos each</th>
                  <th>Why</th>
                  <th>Classes</th>
                  <th>Share of all hands</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Pair (77)</td>
                  <td>6</td>
                  <td style={{ textAlign: 'left' }}>choose 2 of 4 suits</td>
                  <td>13</td>
                  <td>5.9%</td>
                </tr>
                <tr>
                  <td>Suited (AKs)</td>
                  <td>4</td>
                  <td style={{ textAlign: 'left' }}>one per suit</td>
                  <td>78</td>
                  <td>23.5%</td>
                </tr>
                <tr>
                  <td>Offsuit (AKo)</td>
                  <td>12</td>
                  <td style={{ textAlign: 'left' }}>4 × 4 minus the 4 suited</td>
                  <td>78</td>
                  <td>70.6%</td>
                </tr>
              </tbody>
            </table>
          </div>
        </Panel>
        <p>
          So an unpaired hand like ace-king has 16 combos in total, and is nearly three times as likely as pocket aces
          (6). When you put an opponent on “aces or ace-king”, most of that range is ace-king.
        </p>
        <TryIt generators={[classCount, moreLikely]} />
      </Section>

      <Section title="Thinking in ranges">
        <p>
          You never know your opponent’s exact cards, so strong players reason about the whole set of hands the opponent
          could hold given their actions: their <strong>range</strong>. Ranges are drawn on a 13×13 grid and written in
          a compact notation.
        </p>
        <ul>
          <li>
            <code>TT+</code> — tens and every higher pair.
          </li>
          <li>
            <code>AQs+</code> — AQs and AKs (same top card, kicker and up).
          </li>
          <li>
            <code>76s-54s</code> — every hand between the two: 76s, 65s, 54s.
          </li>
          <li>
            <code>A5s:0.5</code> — A5s half of the time. Solvers often play a hand in more than one way, so weights
            matter.
          </li>
        </ul>
        <RangePainter />
        <TryIt generators={[rangeTotal, rangePercent, notation]} />
      </Section>

      <Section title="Card removal">
        <p>
          Cards you can see cannot be in your opponent’s hand. Every visible card removes combos from their range. This
          is <strong>card removal</strong>, and the cards doing the removing are called <strong>blockers</strong>.
        </p>
        <Worked
          title="An ace on the flop"
          steps={[
            <>
              The flop comes <Cards cards="As7d2c" size="sm" />. Before the flop your opponent could hold 16 combos of AK
              and 6 of AA.
            </>,
            <>Only three aces remain. AK is now 3 aces × 4 kings = 12 combos.</>,
            <>AA needs two of the three remaining aces: 3 combos, half of what it was.</>,
            <>
              Hands that make a set shrink the most: 77 and 22 drop from 6 combos to <strong>3</strong> each. Sets are
              rarer than they feel.
            </>,
          ]}
        />
        <p>
          The same logic applies to your own hole cards. Holding an ace yourself makes it less likely your opponent has
          one. Module 11 uses this to choose which hands to bluff with.
        </p>
        <TryIt title="Count with the board" generators={[blockedCount]} />
      </Section>

      <Section title="Range shapes">
        <p>
          Four words describe how a range is built. You will see them in every later module, because the shape of a
          range decides how it wants to bet.
        </p>
        <ShapeGallery />
        <Callout kind="key" title="Why shape matters">
          <p>
            A polarized range wants to bet big: its strong hands want to be paid and its bluffs want folds. A condensed
            range mostly wants to see a cheap showdown. You will prove this with toy games in Module 4.
          </p>
        </Callout>
        <TryIt generators={[shapeId]} />
      </Section>

      <Section title="Before the quiz">
        <Misconceptions
          items={[
            {
              claim: 'Pocket aces and ace-king are about equally likely to be dealt.',
              truth: false,
              why: 'Aces have 6 combos; ace-king has 16. Ace-king is dealt almost three times as often.',
            },
            {
              claim: 'About half of all unpaired starting hands are suited.',
              truth: false,
              why: 'Each unpaired class has 4 suited combos and 12 offsuit ones, so only a quarter are suited.',
            },
            {
              claim: 'An ace on the flop cuts the number of ace-king combos your opponent can hold from 16 to 12.',
              truth: true,
              why: 'One ace is gone, leaving 3 aces × 4 kings = 12. Every ace-x hand loses a quarter of its combos, and pocket aces lose half.',
            },
            {
              claim: 'Putting an opponent “on a hand” is less useful than putting them on a range.',
              truth: true,
              why: 'A single guess is usually wrong. A range, weighted by combos, lets you compute equity and pick the play that does best on average.',
            },
          ]}
        />
        <div style={{ marginTop: 14 }}>
          <GateQuiz moduleId="m2" generators={gate} />
        </div>
      </Section>
    </div>
  )
}
