import { useMemo, useState } from 'react'
import { pick, shuffle } from '../../poker/cards'
import { pct, round } from '../../poker/math'
import { RPS, rpsExploitability, rpsReplyEVs, rpsResult, type Rps } from '../../poker/toygames'
import { GateQuiz, Misconceptions, TryIt } from '../../quiz/Quizzes'
import { choice, type QuestionGenerator } from '../../quiz/types'
import { Segmented, Stat } from '../../ui/controls'
import { Callout, Panel, Section, Worked } from '../../ui/lesson'

const ICON: Record<Rps, string> = { rock: '✊', paper: '✋', scissors: '✌️' }
const BEATS: Record<Rps, Rps> = { rock: 'scissors', paper: 'rock', scissors: 'paper' }
const LOSES_TO: Record<Rps, Rps> = { rock: 'paper', paper: 'scissors', scissors: 'rock' }
const cap = (s: string) => s[0].toUpperCase() + s.slice(1)

function sample(freqs: readonly number[]): Rps {
  const x = Math.random()
  return x < freqs[0] ? 'rock' : x < freqs[0] + freqs[1] ? 'paper' : 'scissors'
}

function RpsLab() {
  const [mode, setMode] = useState<'biased' | 'gto'>('biased')
  const [seed, setSeed] = useState(0)
  // A fresh hidden bias for each match: one move is clearly over-played.
  const bias = useMemo(() => shuffle(pick([[0.5, 0.3, 0.2], [0.55, 0.25, 0.2], [0.45, 0.35, 0.2]])), [seed]) // eslint-disable-line react-hooks/exhaustive-deps
  const botFreqs = mode === 'gto' ? [1 / 3, 1 / 3, 1 / 3] : bias
  const [log, setLog] = useState<{ you: Rps; bot: Rps; r: number }[]>([])
  const [revealed, setRevealed] = useState(false)

  const play = (you: Rps) => {
    const bot = sample(botFreqs)
    setLog((l) => [...l, { you, bot, r: rpsResult(you, bot) }])
  }
  const reset = (nextMode = mode) => {
    setMode(nextMode)
    setSeed((s) => s + 1)
    setLog([])
    setRevealed(false)
  }

  const n = log.length
  const net = log.reduce((s, x) => s + x.r, 0)
  const yourFreqs = RPS.map((m) => (n ? log.filter((x) => x.you === m).length / n : 0))
  const yourExploit = n >= 5 ? rpsExploitability(yourFreqs) : null
  const botExploit = rpsExploitability(botFreqs)
  const last = log[n - 1]

  return (
    <Panel title="Rock-paper-scissors lab" tag={<span className="tag">Interactive</span>}>
      <div className="btn-row" style={{ marginBottom: 12 }}>
        <Segmented
          label="Opponent"
          value={mode}
          onChange={(m) => reset(m)}
          options={[
            { value: 'biased', label: 'Bot with a hidden leak' },
            { value: 'gto', label: 'Equilibrium bot' },
          ]}
        />
        <button className="btn btn-sm btn-ghost" onClick={() => reset()}>
          New match
        </button>
      </div>
      <div className="grid-2">
        <div>
          <div className="btn-row">
            {RPS.map((m) => (
              <button key={m} className="btn" style={{ fontSize: '1.5rem', padding: '10px 18px' }} onClick={() => play(m)} aria-label={m}>
                {ICON[m]}
              </button>
            ))}
          </div>
          <p style={{ minHeight: 28 }}>
            {last ? (
              <>
                You {ICON[last.you]} · Bot {ICON[last.bot]} ·{' '}
                <strong className={last.r > 0 ? 'good' : last.r < 0 ? 'bad' : ''}>
                  {last.r > 0 ? 'win' : last.r < 0 ? 'loss' : 'tie'}
                </strong>
              </>
            ) : (
              <span className="muted">Pick a move. Play at least 20 rounds.</span>
            )}
          </p>
          <div className="stats">
            <Stat label="Rounds" value={n} />
            <Stat label="Net score" value={`${net > 0 ? '+' : ''}${net}`} tone={net > 0 ? 'good' : net < 0 ? 'bad' : undefined} />
            <Stat label="Per round" value={n ? `${net >= 0 ? '+' : ''}${round(net / n, 2)}` : '–'} />
          </div>
        </div>
        <div className="stack">
          <div>
            <div className="muted small">Your mix so far</div>
            <div className="bar-split" style={{ background: 'var(--surface-2)' }}>
              {RPS.map((m, i) => (
                <div
                  key={m}
                  style={{ flexGrow: yourFreqs[i] || 0.0001, flexBasis: 0, background: ['var(--act-fold)', 'var(--act-call)', 'var(--act-raise)'][i] }}
                >
                  {yourFreqs[i] > 0.12 ? `${ICON[m]} ${pct(yourFreqs[i], 0)}` : ''}
                </div>
              ))}
            </div>
          </div>
          <Stat
            label="How exploitable you are"
            value={yourExploit ? `${round(yourExploit.ev, 2)} per round` : 'Play 5+ rounds'}
            note={
              yourExploit
                ? yourExploit.ev < 0.05
                  ? 'Close to unexploitable.'
                  : `An opponent who always played ${yourExploit.reply} would win this much from your mix.`
                : undefined
            }
            tone={yourExploit ? (yourExploit.ev < 0.05 ? 'good' : 'warn') : undefined}
          />
          {mode === 'gto' ? (
            <p className="muted small" style={{ margin: 0 }}>
              This bot plays each move one third of the time. Whatever you do, your long-run result is zero. You cannot
              beat it, and it does not punish you either.
            </p>
          ) : !revealed ? (
            <button className="btn" disabled={n < 20} onClick={() => setRevealed(true)}>
              {n < 20 ? `Reveal the bot’s leak (after ${20 - n} more)` : 'Reveal the bot’s leak'}
            </button>
          ) : (
            <div className="q-feedback ok">
              <div className="q-verdict">
                The bot plays {RPS.map((m, i) => `${ICON[m]} ${pct(botFreqs[i], 0)}`).join(' · ')}
              </div>
              <div>
                Best reply: always <strong>{botExploit.reply}</strong>, worth +{round(botExploit.ev, 2)} per round. You
                averaged {n ? round(net / n, 2) : 0}. Notice that the best reply is itself completely predictable: it
                only works because this bot never adapts.
              </div>
            </div>
          )}
        </div>
      </div>
    </Panel>
  )
}

// ---------- Question generators ----------

const MIXES = [
  [40, 30, 30],
  [50, 30, 20],
  [20, 50, 30],
  [30, 20, 50],
  [60, 20, 20],
  [25, 50, 25],
  [10, 45, 45],
  [35, 40, 25],
]

const rpsEV: QuestionGenerator = (rng) => {
  const mix = pick(MIXES, rng)
  const move = pick(RPS, rng)
  const evs = rpsReplyEVs(mix.map((x) => x / 100))
  const ev = evs[move]
  const beats = BEATS[move]
  const loses = LOSES_TO[move]
  const f = (m: Rps) => mix[RPS.indexOf(m)]
  return {
    id: 'm3-rps-ev',
    prompt: (
      <>
        Your opponent plays rock {mix[0]}%, paper {mix[1]}%, scissors {mix[2]}%. A win is +1, a loss −1, a tie 0. What
        is your EV per game if you always play <strong>{move}</strong>?
      </>
    ),
    answer: { kind: 'number', value: round(ev, 2), tolerance: 0.011 },
    explain: (
      <>
        {cap(move)} beats {beats} ({f(beats)}%) and loses to {loses} ({f(loses)}%): {f(beats) / 100} −{' '}
        {f(loses) / 100} = <strong>{round(ev, 2)}</strong>.
      </>
    ),
  }
}

const rpsBest: QuestionGenerator = (rng) => {
  const mix = pick(MIXES, rng)
  const x = rpsExploitability(mix.map((v) => v / 100))
  const evs = rpsReplyEVs(mix.map((v) => v / 100))
  return {
    id: 'm3-rps-best',
    prompt: (
      <>
        Your opponent plays rock {mix[0]}%, paper {mix[1]}%, scissors {mix[2]}%. Which reply earns the most?
      </>
    ),
    answer: { kind: 'choice', options: RPS.map((m) => `Always ${m}`), correct: RPS.indexOf(x.reply) },
    explain: (
      <>
        Rock {fmt(evs.rock)}, paper {fmt(evs.paper)}, scissors {fmt(evs.scissors)}. The best reply is{' '}
        <strong>{x.reply}</strong>. Mixing in anything else only lowers your EV.
      </>
    ),
  }
}

const fmt = (x: number) => `${x >= 0 ? '+' : ''}${round(x, 2)}`

const CONCEPTS: { q: string; right: string; wrong: string[]; why: string }[] = [
  {
    q: 'What is a Nash equilibrium?',
    right: 'A set of strategies where no player can do better by changing only their own strategy',
    wrong: [
      'The strategy that wins the most against a typical opponent',
      'A strategy that plays every hand the same way',
      'The point where both players have equal chip stacks',
    ],
    why: 'At equilibrium, each strategy is already a best response to the other. That is what makes it unexploitable.',
  },
  {
    q: 'What does “exploitability” measure?',
    right: 'How much a perfect counter-strategy would win against you',
    wrong: [
      'How often you bluff',
      'How much you win against weak players',
      'How far your results are from average',
    ],
    why: 'It is the EV you give up to an opponent who knows your strategy and best-responds to it. An equilibrium strategy has zero exploitability.',
  },
  {
    q: 'A “mixed strategy” means…',
    right: 'Taking different actions with the same hand, each at a set frequency',
    wrong: [
      'Playing loose and tight on alternate hands',
      'Having both strong and weak hands in your range',
      'Changing strategy depending on the opponent',
    ],
    why: 'For example, betting a hand 60% of the time and checking it 40%. A hand is only mixed when its actions have the same EV.',
  },
  {
    q: 'At equilibrium, a hand is played with two different actions. What must be true?',
    right: 'Both actions have the same EV',
    wrong: ['One action is a mistake', 'The hand is a bluff', 'The opponent is making an error'],
    why: 'This is the indifference principle. If one action earned more, the equilibrium strategy would always take it.',
  },
  {
    q: 'What is a “maximally exploitative” strategy?',
    right: 'The best possible response to one specific opponent strategy',
    wrong: [
      'A strategy that cannot be exploited',
      'A strategy that bluffs as often as possible',
      'The equilibrium strategy played more aggressively',
    ],
    why: 'It earns the most against that opponent, but it is usually very exploitable itself if the opponent adjusts.',
  },
  {
    q: 'Against an equilibrium opponent, which kind of error costs you EV?',
    right: 'A pure mistake: taking an action the equilibrium never takes with that hand',
    wrong: [
      'A frequency mistake: mixing two equal-EV actions in the wrong proportions',
      'Both cost the same',
      'Neither costs anything',
    ],
    why: 'Mixed actions have equal EV against the equilibrium, so getting the proportions wrong costs nothing until an opponent adapts. A pure mistake loses EV immediately.',
  },
  {
    q: 'What does a poker solver actually compute?',
    right: 'An approximate equilibrium for a simplified game with fixed ranges and bet sizes',
    wrong: [
      'The best play against the average player',
      'The exact solution to real poker with any bet size',
      'A list of the most profitable bluffs',
    ],
    why: 'The solver is given starting ranges and a limited menu of bet sizes, then iterates until neither side can gain much. Change the inputs and the answer changes.',
  },
]

const concept: QuestionGenerator = (rng) => {
  const c = pick(CONCEPTS, rng)
  return { id: 'm3-concept', prompt: c.q, answer: choice(rng, c.right, c.wrong), explain: c.why }
}

const CLAIMS: { claim: string; truth: boolean; why: string }[] = [
  {
    claim: 'An equilibrium strategy only breaks even against weak players.',
    truth: false,
    why: 'Weak players make pure mistakes, which lose EV against an equilibrium strategy. It wins without needing to adapt, just less than a well-aimed exploit would.',
  },
  {
    claim: 'In heads-up play, an equilibrium strategy cannot lose in the long run, whatever the opponent does (ignoring rake).',
    truth: true,
    why: 'Two-player zero-sum games have this guarantee: the worst case for an equilibrium strategy is facing another equilibrium strategy, which breaks even.',
  },
  {
    claim: 'If your opponent plays one third rock, paper and scissors, every strategy you choose has the same EV.',
    truth: true,
    why: 'Each of your moves wins a third, ties a third and loses a third. This is indifference: the equilibrium opponent makes all your options equal.',
  },
  {
    claim: 'Being unpredictable means choosing your actions at random.',
    truth: false,
    why: 'Equilibrium frequencies are precise. Bluffing “sometimes” at an arbitrary rate is exploitable; bluffing at the right rate is not.',
  },
  {
    claim: 'A solver’s output is the correct way to play that spot in a real game.',
    truth: false,
    why: 'It is the equilibrium of a simplified model: assumed ranges, a few bet sizes, usually two players. It is a guide to principles, not a script.',
  },
  {
    claim: 'The best response to a predictable opponent is usually predictable itself.',
    truth: true,
    why: 'Against someone who over-plays rock, the best reply is always paper. Maximum exploitation gives up balance, which is fine only while the opponent fails to adjust.',
  },
]

const claim: QuestionGenerator = (rng) => {
  const c = pick(CLAIMS, rng)
  return {
    id: 'm3-claim',
    prompt: (
      <>
        True or false? <em>{c.claim}</em>
      </>
    ),
    answer: { kind: 'boolean', correct: c.truth },
    explain: c.why,
  }
}

export const gate: QuestionGenerator[] = [rpsEV, rpsBest, concept, claim, concept, claim, rpsEV, concept, claim]

export const generators = { rpsEV, rpsBest, concept, claim }

export function Lesson() {
  return (
    <div className="lesson">
      <Section title="A strategy is a complete plan">
        <p>
          In game theory a <strong>strategy</strong> is not one decision. It is a full plan: for every situation you
          could face and every hand you could hold, what you do and how often. “Raise this range from the button; with
          these hands bet the flop 70% of the time” is a piece of a strategy.
        </p>
        <p>
          That shift, from “what do I do with this hand?” to “what does my whole range do here?”, is the single biggest
          change in how modern players think.
        </p>
      </Section>

      <Section title="Exploiting and being exploited">
        <p>
          If you knew your opponent’s exact strategy, you could work out the reply that earns the most against it. That
          reply is the <strong>maximally exploitative strategy</strong>, or best response. The amount it wins is your
          opponent’s <strong>exploitability</strong>.
        </p>
        <Worked
          title="Exploiting a rock-lover"
          steps={[
            <>Your opponent plays rock 40% of the time, paper 30% and scissors 30%. A win is +1, a loss −1.</>,
            <>Always paper: beats rock (40%), loses to scissors (30%). EV = 0.40 − 0.30 = +0.10 per game.</>,
            <>Always rock: beats scissors (30%), loses to paper (30%). EV = 0. Always scissors: 0.30 − 0.40 = −0.10.</>,
            <>
              The best response is <strong>always paper</strong>, and your opponent’s exploitability is 0.10 per game.
              But “always paper” is now the most exploitable strategy possible, if they notice.
            </>,
          ]}
        />
      </Section>

      <Section title="Nash equilibrium">
        <p>
          A <strong>Nash equilibrium</strong> is a pair of strategies where neither player can gain by changing their
          own strategy alone. Each is already a best response to the other, so there is nothing left to exploit.
        </p>
        <p>
          In rock-paper-scissors the equilibrium is one third each. Against that mix every reply has an EV of exactly
          zero, so no counter-strategy exists.
        </p>
        <Callout kind="key" title="What “GTO” means">
          <p>
            Playing <strong>game theory optimal</strong> means playing an equilibrium strategy. In a two-player
            zero-sum game, such as heads-up poker before rake, it guarantees you cannot lose in the long run, and every
            mistake your opponent makes can only add to your winnings.
          </p>
        </Callout>
        <p className="muted small">
          With three or more players that guarantee no longer strictly holds, because two opponents’ mistakes can hurt
          you while helping each other. Equilibrium strategies are still the standard baseline for 6-max play, where
          most pots become heads-up after the flop.
        </p>
      </Section>

      <Section title="Mixed strategies and indifference">
        <p>
          The rock-paper-scissors equilibrium is a <strong>mixed strategy</strong>: the same situation is played
          different ways at fixed frequencies. Poker equilibria are full of them. A solver might bet a hand 60% of the
          time and check it 40%.
        </p>
        <p>
          A hand is only ever mixed when both actions have the <em>same</em> EV. This is the{' '}
          <strong>indifference principle</strong>, and it runs in both directions: your opponent’s equilibrium strategy
          is built to make your close decisions exactly equal, and yours does the same to them.
        </p>
        <RpsLab />
        <TryIt generators={[rpsEV, rpsBest]} />
      </Section>

      <Section title="How an equilibrium strategy makes money">
        <p>If every reply to it breaks even, how does it ever win? Because of two different kinds of error:</p>
        <ul>
          <li>
            <strong>Frequency mistakes.</strong> Mixing two equal-EV actions in the wrong proportions, for example
            calling 70% with a hand that should call 50%. Against an equilibrium opponent this costs nothing, because
            both actions earn the same.
          </li>
          <li>
            <strong>Pure mistakes.</strong> Taking an action the equilibrium never takes with that hand: calling with a
            hand that should always fold, or folding one that should always continue. These lose EV on the spot, and no
            adjustment by the opponent is needed to collect it.
          </li>
        </ul>
        <p>
          Real opponents make pure mistakes constantly. An equilibrium strategy profits from all of them automatically.
          A targeted exploit can profit <em>more</em>, at the price of becoming exploitable yourself. Module 13 covers
          when that trade is worth it.
        </p>
      </Section>

      <Section title="What a solver gives you">
        <p>
          Poker is far too large to solve exactly, so solvers work on a simplified version. You give the solver each
          player’s starting range, the pot and stacks, and a short menu of bet sizes. It then repeatedly adjusts both
          strategies, shifting weight toward actions each player regrets not taking, until neither can gain more than a
          tiny amount by deviating.
        </p>
        <ul>
          <li>The result is an approximation, reported with an accuracy such as “0.3% of the pot”.</li>
          <li>It is the equilibrium of the model you described. Different ranges or bet sizes give a different answer.</li>
          <li>Almost all postflop solving is two-player. Multiway pots are mostly beyond current tools.</li>
        </ul>
        <Callout kind="warn" title="Learn the reasons, not the outputs">
          <p>
            Nobody can memorise a solver, and nobody at the table plays exact equilibrium. The useful skill is
            understanding <em>why</em> a range bets big here and checks there, so you can apply the same reasoning in
            spots you have never studied.
          </p>
        </Callout>
        <TryIt generators={[concept]} />
      </Section>

      <Section title="Before the quiz">
        <Misconceptions items={CLAIMS.slice(0, 4)} />
        <div style={{ marginTop: 14 }}>
          <GateQuiz moduleId="m3" generators={gate} />
        </div>
      </Section>
    </div>
  )
}
