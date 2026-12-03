import { useState } from 'react'
import { PASS_MARK, bestScore, passedDays, recordAttempt, useProgress } from '../lib/progress'
import { Panel } from '../ui/lesson'
import { QuestionCard } from './QuestionCard'
import { buildQuiz, type Question, type QuestionGenerator } from './types'

/** An endless stream of fresh practice questions from one or more generators. */
export function TryIt({ title = 'Try it', generators }: { title?: string; generators: QuestionGenerator[] }) {
  const draw = () => generators[Math.floor(Math.random() * generators.length)](Math.random)
  // The question is held in state so that it only changes when the reader asks for another.
  const [question, setQuestion] = useState<Question>(draw)
  const [n, setN] = useState(0)
  const [done, setDone] = useState(false)
  const [tally, setTally] = useState({ right: 0, total: 0 })

  return (
    <Panel
      title={title}
      tag={
        <span className="tag">
          {tally.total ? `${tally.right} / ${tally.total} right` : 'Practice · not scored'}
        </span>
      }
    >
      <QuestionCard
        key={n}
        question={question}
        onResult={(ok) => {
          setDone(true)
          setTally((t) => ({ right: t.right + (ok ? 1 : 0), total: t.total + 1 }))
        }}
      />
      {done && (
        <div className="btn-row" style={{ marginTop: 12 }}>
          <button
            className="btn"
            autoFocus
            onClick={() => {
              setDone(false)
              setQuestion(draw())
              setN(n + 1)
            }}
          >
            Another one
          </button>
        </div>
      )}
    </Panel>
  )
}

export interface Myth {
  claim: string
  truth: boolean
  why: string
}

/**
 * True/false statements with a confidence tap. Errors made with high confidence are
 * called out, because those are the ones most worth correcting.
 */
export function Misconceptions({ items }: { items: Myth[] }) {
  return (
    <Panel title="Check your assumptions" tag={<span className="tag">True or false</span>}>
      {items.map((m, i) => (
        <MythRow key={i} myth={m} />
      ))}
    </Panel>
  )
}

function MythRow({ myth }: { myth: Myth }) {
  const [sure, setSure] = useState<boolean | null>(null)
  const [given, setGiven] = useState<boolean | null>(null)
  const answered = given !== null
  const ok = given === myth.truth
  return (
    <div className="myth">
      <div className="myth-claim">“{myth.claim}”</div>
      {!answered && (
        <div className="btn-row" style={{ marginTop: 8 }}>
          <div className="segmented" role="group" aria-label="How sure are you?">
            <button type="button" aria-pressed={sure === true} onClick={() => setSure(true)}>
              I'm sure
            </button>
            <button type="button" aria-pressed={sure === false} onClick={() => setSure(false)}>
              Guessing
            </button>
          </div>
          <button className="btn btn-sm" disabled={sure === null} onClick={() => setGiven(true)}>
            True
          </button>
          <button className="btn btn-sm" disabled={sure === null} onClick={() => setGiven(false)}>
            False
          </button>
        </div>
      )}
      {answered && (
        <div className={`q-feedback ${ok ? 'ok' : 'no'}`} style={{ marginTop: 8 }}>
          <div className={`q-verdict ${ok ? 'good' : 'bad'}`}>
            {myth.truth ? 'True' : 'False'}
            {ok ? ' — you had it' : ''}
            {!ok && sure ? ' — and you were sure, so this one is worth remembering' : ''}
            {!ok && !sure ? ' — good to find out now' : ''}
          </div>
          <div>{myth.why}</div>
        </div>
      )}
    </div>
  )
}

const GATE_SIZE = 10

/**
 * The module's mastery gate: ten fresh questions, 85% to pass. Passing unlocks the next
 * module; passing again on a later day marks this one mastered.
 */
export function GateQuiz({ moduleId, generators }: { moduleId: string; generators: QuestionGenerator[] }) {
  const progress = useProgress()
  const [quiz, setQuiz] = useState<Question[] | null>(null)
  const [results, setResults] = useState<boolean[]>([])
  const [finished, setFinished] = useState<{ score: number; passed: boolean } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const needed = Math.ceil(GATE_SIZE * PASS_MARK)
  const days = passedDays(progress, moduleId)
  const best = bestScore(progress, moduleId)

  const start = () => {
    setAttempt((n) => n + 1)
    setQuiz(buildQuiz(generators, GATE_SIZE))
    setResults([])
    setFinished(null)
  }

  if (!quiz) {
    return (
      <Panel title="Gate quiz" tag={<GateTag days={days} />}>
        <p style={{ marginTop: 0 }}>
          {GATE_SIZE} fresh questions on this module. Get {needed} right to pass and unlock the next module. Pass
          again on a different day and the module is marked mastered.
        </p>
        {best && (
          <p className="muted small">
            Best so far: {best.score} / {best.total}
          </p>
        )}
        <button className="btn btn-primary" onClick={start}>
          {best ? 'Take the quiz again' : 'Start the quiz'}
        </button>
      </Panel>
    )
  }

  if (finished) {
    return (
      <Panel title="Gate quiz" tag={<GateTag days={days} />}>
        <div className="q-progress">
          {results.map((r, i) => (
            <span key={i} className={r ? 'ok' : 'no'} />
          ))}
        </div>
        <h3 className={finished.passed ? 'good' : 'bad'}>
          {finished.score} / {GATE_SIZE} · {finished.passed ? 'Passed' : `Not yet — ${needed} needed`}
        </h3>
        <p>
          {finished.passed
            ? days >= 2
              ? 'You have now passed this on more than one day: mastered.'
              : 'The next module is unlocked. Come back on another day and pass again to mark this one mastered.'
            : 'Re-read the sections behind the questions you missed, then try again. Every attempt uses new numbers.'}
        </p>
        <button className="btn" onClick={start}>
          Try again
        </button>
      </Panel>
    )
  }

  return (
    <GateRun
      key={attempt}
      quiz={quiz}
      results={results}
      onAnswer={(ok) => setResults((r) => [...r, ok])}
      onFinish={(all) => {
        const score = all.filter(Boolean).length
        const passed = recordAttempt(moduleId, score, GATE_SIZE)
        setFinished({ score, passed })
      }}
    />
  )
}

function GateTag({ days }: { days: number }) {
  if (days >= 2) return <span className="tag tag-good">Mastered</span>
  if (days === 1) return <span className="tag tag-accent">Passed once</span>
  return <span className="tag">Not passed</span>
}

function GateRun({
  quiz,
  results,
  onAnswer,
  onFinish,
}: {
  quiz: Question[]
  results: boolean[]
  onAnswer: (ok: boolean) => void
  onFinish: (all: boolean[]) => void
}) {
  // `shown` trails `results` by one while the reader looks at the feedback.
  const [shown, setShown] = useState(0)
  const answeredCurrent = results.length > shown
  const last = shown === quiz.length - 1
  return (
    <Panel
      title="Gate quiz"
      tag={
        <span className="tag">
          Question {shown + 1} of {quiz.length}
        </span>
      }
    >
      <div className="q-progress">
        {quiz.map((_, i) => (
          <span key={i} className={i < results.length ? (results[i] ? 'ok' : 'no') : i === shown ? 'now' : ''} />
        ))}
      </div>
      <QuestionCard key={shown} question={quiz[shown]} onResult={onAnswer} />
      {answeredCurrent && (
        <div className="btn-row" style={{ marginTop: 12 }}>
          <button className="btn btn-primary" autoFocus onClick={() => (last ? onFinish(results) : setShown(shown + 1))}>
            {last ? 'See result' : 'Next question'}
          </button>
        </div>
      )}
    </Panel>
  )
}
