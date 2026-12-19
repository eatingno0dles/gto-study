import { useState, type ReactNode } from 'react'
import { RANKS, pick } from '../../poker/cards'
import { bluffShare, mdf, requiredEquity } from '../../poker/math'
import type { Buckets, RiverStudy, RiverStudyCase } from '../../postflop/riverStudy'
import { GateQuiz, Misconceptions, TryIt } from '../../quiz/Quizzes'
import { choice, type QuestionGenerator } from '../../quiz/types'
import { Cards } from '../../ui/cards'
import { Segmented } from '../../ui/controls'
import { Callout, Formula, Panel, Section, Worked } from '../../ui/lesson'
import riverJson from '../data/river-summary.json'

// Numbers come from river solves run for this module with the site's WebAssembly solver, from the
// solved BTN vs BB ranges (src/study/data/river-summary.json, built by src/postflop/riverStudy.test.ts).

const R = riverJson as unknown as RiverStudy
const p0 = (x: number) => `${Math.round(x * 100)}%`
type Line = RiverStudyCase['line']
const LINE_LABEL: Record<Line, string> = {
  barrel: 'BTN bet flop and turn, BB called',
  checked: 'Flop and turn checked through',
}
const casesOf = (line: Line) => R.cases.filter((c) => c.line === line)
const mean = (line: Line, f: (c: RiverStudyCase) => number) => {
  const cs = casesOf(line)
  return cs.reduce((s, c) => s + f(c), 0) / cs.length
}
/** Buckets pooled over a line's cases (frequencies weighted by how much of the range is in each bucket). */
function pooled(line: Line, key: 'btn' | 'bb'): Buckets {
  const cs = casesOf(line)
  const share = Array.from({ length: 10 }, (_, i) => cs.reduce((s, c) => s + c[key].share[i], 0) / cs.length)
  const freq = Array.from({ length: 10 }, (_, i) => {
    const w = cs.reduce((s, c) => s + c[key].share[i], 0)
    return w ? cs.reduce((s, c) => s + c[key].share[i] * c[key].freq[i], 0) / w : 0
  })
  return { share, freq }
}
const thirdsMean = (line: Line, key: 'bluffBlockers' | 'catchBlockers') =>
  [0, 1, 2].map((i) => mean(line, (c) => c[key].freq[i])) as [number, number, number]
const BUCKET_LABEL = Array.from({ length: 10 }, (_, i) => `${i * 10}–${i * 10 + 10}%`)

// ---------- Widgets ----------

function BucketChart({ b, label, colour }: { b: Buckets; label: string; colour: string }) {
  return (
    <div className="table-scroll">
      <table className="data bucket-chart">
        <thead>
          <tr>
            <th>Equity</th>
            <th>Share of range</th>
            <th>{label}</th>
          </tr>
        </thead>
        <tbody>
          {BUCKET_LABEL.map((l, i) => (
            <tr key={l} className={b.share[i] < 0.005 ? 'muted' : undefined}>
              <td>{l}</td>
              <td>{p0(b.share[i])}</td>
              <td>
                <span className="bucket-bar">
                  <span style={{ width: `${b.freq[i] * 100}%`, background: colour }} />
                </span>{' '}
                {b.share[i] < 0.005 ? '–' : p0(b.freq[i])}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function RiverExplorer() {
  const [line, setLine] = useState<Line>('barrel')
  const [i, setI] = useState(0)
  const [side, setSide] = useState<'btn' | 'bb'>('btn')
  const cs = casesOf(line)
  const c = cs[Math.min(i, cs.length - 1)]
  return (
    <Panel title="River explorer" tag={<span className="tag">Solved for this module</span>}>
      <div className="stack">
        <Segmented value={line} onChange={setLine} options={(['barrel', 'checked'] as Line[]).map((l) => ({ value: l, label: LINE_LABEL[l] }))} />
        <div className="btn-row">
          <select className="field" value={i} onChange={(e) => setI(Number(e.target.value))} aria-label="Board">
            {cs.map((x, k) => (
              <option key={k} value={k}>
                {x.flop.match(/../g)!.join(' ')} {x.turn} {x.river}
              </option>
            ))}
          </select>
          <Cards cards={c.flop + c.turn + c.river} />
          <span className="muted small">Pot {c.potBb}bb · BB checks · BTN may bet {c.betPct}%</span>
        </div>
        <div className="stats">
          <div className="stat">
            <div className="stat-label">BTN bets</div>
            <div className="stat-value">{p0(c.bet)}</div>
            <div className="stat-note">{p0(c.bluffShare)} of the bets are behind</div>
          </div>
          <div className="stat">
            <div className="stat-label">BB folds to it</div>
            <div className="stat-value">{p0(c.bbFold)}</div>
            <div className="stat-note">MDF allows at most {p0(1 - c.mdf)}</div>
          </div>
        </div>
        <Segmented
          value={side}
          onChange={setSide}
          options={[
            { value: 'btn', label: 'BTN after BB checks' },
            { value: 'bb', label: 'BB facing the bet' },
          ]}
        />
        {side === 'btn' ? (
          <BucketChart b={c.btn} label="Bets" colour="var(--act-raise)" />
        ) : (
          <BucketChart b={c.bb} label="Calls or raises" colour="var(--act-call)" />
        )}
        <p className="muted small" style={{ margin: 0 }}>
          {side === 'btn' ? 'Equity against the hands BB checks.' : 'Equity against the hands BTN bets.'}
        </p>
      </div>
    </Panel>
  )
}

// ---------- Question generators ----------

const valueBetQ: QuestionGenerator = (rng) => {
  const better = pick([2, 4, 6, 8, 10, 12], rng)
  const worse = pick([3, 5, 7, 9, 11, 14], rng)
  const yes = worse > better
  return {
    id: 'm11-value-bet',
    prompt: (
      <>
        On the river you bet. The opponent will call with {better} combos that beat you and {worse} combos that you beat, and fold
        everything else. Is the bet a profitable value bet (ignoring raises and bluffs)?
      </>
    ),
    answer: { kind: 'boolean', correct: yes },
    explain: (
      <>
        When called you win {worse} ÷ {better + worse} = <strong>{p0(worse / (better + worse))}</strong> of the time. A value bet needs to
        win more than half the time it is called. Worse hands that fold do not matter: you would have won the same pot from them at
        showdown anyway.
      </>
    ),
  }
}

const SIZES = [33, 50, 75, 100, 150]
const catchQ: QuestionGenerator = (rng) => {
  const s = pick(SIZES, rng)
  return {
    id: 'm11-catch',
    prompt: <>On the river you face a bet of {s}% of the pot with a hand that beats only bluffs. What share of the bettor’s range must be bluffs for a call to break even? Answer in percent.</>,
    answer: { kind: 'number', value: Math.round(requiredEquity(1, s / 100) * 100), tolerance: 1, unit: '%' },
    explain: (
      <>
        Call ÷ final pot = {s / 100} ÷ (1 + {(2 * s) / 100}) = <strong>{p0(requiredEquity(1, s / 100))}</strong>. In the solved rivers the
        big blind calls almost every hand with more equity than the price and mixes the hands right at it.
      </>
    ),
  }
}

/** Combos of a hand class left once some cards are known. */
function combos(cls: string, dead: number[]): number {
  const left = (r: string) => 4 - dead.filter((c) => RANKS[c >> 2] === r).length
  if (cls[0] === cls[1]) {
    const n = left(cls[0])
    return (n * (n - 1)) / 2
  }
  return left(cls[0]) * left(cls[1])
}
const BLOCK_CASES = [
  { value: ['AA', 'AK'], hold: 'A', other: 'Q', label: 'AA and AK' },
  { value: ['KK', 'AK'], hold: 'K', other: 'J', label: 'KK and AK' },
  { value: ['QQ', 'AQ'], hold: 'Q', other: 'T', label: 'QQ and AQ' },
  { value: ['JJ', 'KJ'], hold: 'J', other: '9', label: 'JJ and KJ' },
]
const blockQ: QuestionGenerator = (rng) => {
  const b = pick(BLOCK_CASES, rng)
  // Hero's cards: one card of the blocking rank and an unrelated card (suits do not matter for these classes).
  const hero = [RANKS.indexOf(b.hold) * 4, RANKS.indexOf(b.other) * 4 + 1]
  const before = b.value.reduce((s, c) => s + combos(c, []), 0)
  const after = b.value.reduce((s, c) => s + combos(c, hero), 0)
  return {
    id: 'm11-blockers',
    prompt: (
      <>
        Your opponent’s value range on the river is {b.label}, and none of those cards is on the board. You hold{' '}
        <Cards cards={hero} />. How many combos of {b.label} can your opponent still have?
      </>
    ),
    answer: { kind: 'number', value: after, tolerance: 0 },
    explain: (
      <>
        Without your cards there are {before} combos. Your {b.hold} leaves three of that rank:{' '}
        {b.value.map((c) => `${c} ${combos(c, hero)}`).join(' and ')}, so <strong>{after}</strong>. One card removed {p0(1 - after / before)} of the
        value combos: that is a blocker.
      </>
    ),
  }
}

const polarQ: QuestionGenerator = (rng) => {
  const b = pooled('barrel', 'btn')
  const pairs: [number, number][] = [
    [0, 5],
    [9, 4],
    [0, 3],
    [8, 5],
  ]
  const [x, y] = pick(pairs, rng)
  const more = b.freq[x] >= b.freq[y] ? x : y
  return {
    id: 'm11-polar',
    prompt: (
      <>
        After BTN bets flop and turn and BB calls twice, BB checks the river. Which of BTN’s hands bet more often: those with{' '}
        {BUCKET_LABEL[x]} equity against BB’s range, or those with {BUCKET_LABEL[y]}?
      </>
    ),
    answer: choice(rng, `${BUCKET_LABEL[more]} equity`, [`${BUCKET_LABEL[more === x ? y : x]} equity`]),
    explain: (
      <>
        {BUCKET_LABEL[x]}: {p0(b.freq[x])}. {BUCKET_LABEL[y]}: {p0(b.freq[y])}. River bets are polarized: the strongest hands bet for
        value, hopeless hands bluff, and hands in the middle check because a bet would be called by better and fold out worse.
      </>
    ),
  }
}

const foldQ: QuestionGenerator = (rng) => {
  const s = pick(SIZES, rng)
  return {
    id: 'm11-max-fold',
    prompt: <>Facing a river bet of {s}% of the pot, at most what share of your range can you fold before any two cards become a profitable bluff for the bettor? Answer in percent.</>,
    answer: { kind: 'number', value: Math.round((1 - mdf(1, s / 100)) * 100), tolerance: 1, unit: '%' },
    explain: (
      <>
        1 − MDF = bet ÷ (pot + bet) = <strong>{p0(1 - mdf(1, s / 100))}</strong>. In the solved double-barrel rivers the big blind folds{' '}
        {p0(mean('barrel', (c) => c.bbFold))} to a 75% bet, close to the {p0(1 - mdf(1, 0.75))} this allows.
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
    q: 'Which hand makes the better river bluff, all else equal?',
    right: 'One that removes some of the hands that would call',
    wrong: ['One that removes some of the hands that would fold', 'One with a higher kicker'],
    why: 'Holding cards the caller needs makes a call less likely. Holding cards from the folding hands makes a fold less likely, which hurts the bluff.',
  },
  {
    q: 'Which bluff-catcher should call more often, all else equal?',
    right: 'One that blocks the bettor’s value hands and leaves its bluffs alone',
    wrong: ['One that blocks the bettor’s bluffs', 'Blockers make no difference to calls'],
    why: 'Removing value hands raises the share of bluffs in what is left, which is exactly the equity a bluff-catcher needs.',
  },
  {
    q: 'Why do medium-strength hands usually check the river?',
    right: 'A bet is called mostly by better hands and folds out the worse ones',
    wrong: ['Medium hands cannot be bet on the river', 'Checking always wins more than betting'],
    why: 'On the river nothing more can be drawn, so a bet only gains if worse hands call or better ones fold. Medium hands rarely get either.',
  },
  {
    q: 'When do blockers decide a river play?',
    right: 'Between hands of similar strength that are close to indifferent',
    wrong: ['Whenever you hold an ace', 'They matter more than hand strength'],
    why: 'A blocker removes a few percent of the opponent’s range. That is enough to tip a close decision, not to turn a clear fold into a call.',
  },
]
const conceptQ: QuestionGenerator = (rng) => {
  const c = pick(CONCEPTS, rng)
  return {
    id: 'm11-concept',
    prompt: <>{c.q}</>,
    answer: choice(rng, c.right, c.wrong),
    explain: (
      <>
        <strong>{c.right}.</strong> {c.why}
      </>
    ),
  }
}

export const gate: QuestionGenerator[] = [valueBetQ, catchQ, blockQ, polarQ, foldQ, conceptQ, blockQ, valueBetQ, conceptQ, polarQ]
export const generators = { valueBetQ, catchQ, blockQ, polarQ, foldQ, conceptQ }

// ---------- Lesson ----------

function Num({ children }: { children: ReactNode }) {
  return <strong className="num">{children}</strong>
}

export function Lesson() {
  const btnB = pooled('barrel', 'btn')
  const bbB = pooled('barrel', 'bb')
  const btnC = pooled('checked', 'btn')
  const bluffB = thirdsMean('barrel', 'bluffBlockers')
  const catchB = thirdsMean('barrel', 'catchBlockers')
  const catchC = thirdsMean('checked', 'catchBlockers')
  const scoreB = [0, 1, 2].map((i) => mean('barrel', (c) => c.bluffBlockers.score[i]))
  const fold = mean('barrel', (c) => c.bbFold)
  const bluffs = mean('barrel', (c) => c.bluffShare)
  const bet = mean('barrel', (c) => c.bet)
  const pot = casesOf('barrel')[0].potBb
  // Lowest equity bucket where BTN bets more than half its hands, above the bluffing region.
  const threshold = btnB.freq.findIndex((f, i) => i >= 3 && f >= 0.5)
  const callFrom = bbB.freq.findIndex((f) => f >= 0.5)

  return (
    <div className="lesson">
      <Section title="The last street">
        <p>
          On the river no more cards come, so every hand is simply ahead of or behind each hand the opponent might hold. Only two
          things can make a bet worthwhile: worse hands calling (a <strong>value bet</strong>) or better hands folding (a{' '}
          <strong>bluff</strong>).
        </p>
        <p>
          The numbers here come from rivers solved for this module with the site’s solver, from the real button and big blind ranges
          along two lines, {casesOf('barrel').length} boards each. The button may bet 75% of the pot; raises are three times the bet.
        </p>
        <Callout kind="note" title="Equity on the river">
          <p>
            Equity here means the share of the opponent’s range a hand beats (ties count half). The button’s equity is measured against
            the hands the big blind checks; the big blind’s against the hands the button bets.
          </p>
        </Callout>
      </Section>

      <Section title="The value threshold">
        <p>
          A value bet must win more than half the time it is <em>called</em> (assuming you are not raised off the hand). Worse hands
          that fold do not matter: you would have won the same pot from them at showdown without the bet. Making a better hand fold
          is a different job, and it belongs to bluffs.
        </p>
        <Formula>value bet if: worse hands that call &gt; better hands that call</Formula>
        <p>
          After betting flop and turn into two calls (pot {pot}bb), the button bets <Num>{p0(bet)}</Num> of its range when checked to:
        </p>
        <Panel>
          <BucketChart b={btnB} label="Bets" colour="var(--act-raise)" />
        </Panel>
        <ul>
          <li>
            Hands with <strong>{threshold >= 0 ? `${threshold * 10}%` : 'the most'}</strong> or more equity against the big blind’s
            checking range bet most of the time. The threshold is high because the hands that call a 75% bet are much stronger than the
            hands that check: a hand that beats 60% of the checks may beat far fewer of the calls.
          </li>
          <li>
            Hands in the middle (10–70%) almost never bet: they are too weak for value and too strong to turn into a bluff.
          </li>
          <li>
            The weakest hands bet <Num>{p0(btnB.freq[0])}</Num> of the time. They are the bluffs.
          </li>
        </ul>
        <TryIt generators={[valueBetQ, polarQ]} />
      </Section>

      <Section title="How many bluffs, and which">
        <p>
          Module 5 gives the balanced share of bluffs in a betting range: bet ÷ (pot + 2 × bet), {p0(bluffShare(1, 0.75))} for a 75% bet.
          In the solved rivers, <Num>{p0(bluffs)}</Num> of the button’s bets are hands that are behind.
        </p>
        <p>
          Which hopeless hands bluff depends on <strong>blockers</strong>: the cards you hold cannot be in the opponent’s hand. A good
          bluff removes some of the hands that would call and none of the hands that would fold.
        </p>
        <Panel title="Button’s hopeless hands (under 15% equity), split by blockers">
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>Blockers</th>
                  <th>Net share of BB’s calls removed</th>
                  <th>Bluffs</th>
                </tr>
              </thead>
              <tbody>
                {(['Worst third', 'Middle third', 'Best third'] as const).map((l, i) => (
                  <tr key={l}>
                    <td>{l}</td>
                    <td>{scoreB[i].toFixed(1)} points</td>
                    <td>{p0(bluffB[i])}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        <p>
          The score is the share of the big blind’s calling hands a bluff removes minus the share of its folding hands it removes. Most
          bluffs remove more folds than calls (the button’s missed draws share cards with the big blind’s missed draws), so the scores
          are negative; the least bad ones bluff more: <Num>{p0(bluffB[0])}</Num> for the worst third against{' '}
          <Num>{p0(bluffB[2])}</Num> for the best.
        </p>
        <p>
          After the flop and turn are checked through, the button has few hopeless hands left and bluffs{' '}
          <Num>{p0(btnC.freq[0])}</Num> of them; it then fills out its bluffs with somewhat better hands ({p0(btnC.freq[2])} of those
          with 20–30% equity).
        </p>
        <Worked
          title="Counting a blocker"
          steps={[
            <>The opponent’s value range is AA and AK: 6 + 16 = 22 combos.</>,
            <>You hold an ace. Only three aces are left: AA has 3 combos and AK 12.</>,
            <>
              That is 15 combos, <strong>32% fewer</strong>. If the opponent needs those hands to call, your bluff works more often.
            </>,
          ]}
        />
        <TryIt generators={[blockQ, conceptQ]} />
      </Section>

      <Section title="Catching bluffs">
        <p>
          A hand that beats only bluffs needs the bettor to be bluffing more often than the price: {p0(requiredEquity(1, 0.75))} of the
          time against a 75% bet. The big blind follows that line closely:
        </p>
        <Panel>
          <BucketChart b={bbB} label="Calls or raises" colour="var(--act-call)" />
        </Panel>
        <ul>
          <li>
            Hands with {callFrom >= 0 ? `${callFrom * 10}%` : 'enough'} or more equity against the button’s bets call nearly always;
            those just below the price mostly fold.
          </li>
          <li>
            Overall the big blind folds <Num>{p0(fold)}</Num>, close to the most the minimum defence frequency allows (
            {p0(1 - mdf(1, 0.75))}).
          </li>
        </ul>
        <p>Blockers matter even more here. Among the big blind’s bluff-catchers (20–80% equity), split by what they block:</p>
        <Panel>
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>Blockers</th>
                  <th>Calls after a double barrel</th>
                  <th>Calls after two checks</th>
                </tr>
              </thead>
              <tbody>
                {(['Blocks bluffs most', 'Middle third', 'Blocks value most'] as const).map((l, i) => (
                  <tr key={l}>
                    <td>{l}</td>
                    <td>{p0(catchB[i])}</td>
                    <td>{p0(catchC[i])}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        <p>
          A bluff-catcher that holds cards from the button’s value hands faces more bluffs, so it calls; one that holds cards from the
          button’s bluffs (often the same missed draw) faces fewer, so it folds.
        </p>
        <TryIt generators={[catchQ, foldQ]} />
      </Section>

      <Section title="When blockers matter">
        <p>
          A blocker removes a few percent of the opponent’s range. That is decisive only between hands that are already close: bluffs
          chosen from hopeless hands, and calls chosen from hands near the price. It never makes a clear value bet into a check or a
          clear fold into a call.
        </p>
        <Callout kind="key" title="A river routine">
          <p>
            1. Where is my hand against the hands that would call? Bet for value only if I beat more than half of them. 2. If I am behind
            everything, do my cards remove calls or folds? 3. Facing a bet, does my hand beat enough bluffs for the price, and do my cards
            remove value hands or bluffs?
          </p>
        </Callout>
        <RiverExplorer />
      </Section>

      <Section title="Before the quiz">
        <Misconceptions
          items={[
            {
              claim: 'If my hand is probably best, I should bet the river.',
              truth: false,
              why: 'What matters is the hands that call. A hand that beats most of the opponent’s checks can still lose to most of the hands that call a big bet.',
            },
            {
              claim: 'The best bluffs are the hands with the least showdown value.',
              truth: true,
              why: `Hands that can never win at showdown lose nothing by bluffing; the button bluffs ${p0(btnB.freq[0])} of its hopeless hands and almost none of its middling ones.`,
            },
            {
              claim: 'Holding an ace always makes a hand a good bluff.',
              truth: false,
              why: 'It helps only if the opponent’s calling range is ace-heavy and its folding range is not. If your ace also removes its missed draws, it can make the bluff worse.',
            },
            {
              claim: 'Two bluff-catchers of the same strength should call equally often.',
              truth: false,
              why: `Blockers split them: in the solved rivers the third that blocks value most calls ${p0(catchB[2])}, the third that blocks bluffs most ${p0(catchB[0])}.`,
            },
          ]}
        />
        <div style={{ marginTop: 14 }}>
          <GateQuiz moduleId="m11" generators={gate} />
        </div>
      </Section>
    </div>
  )
}
