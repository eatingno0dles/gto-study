import { useEffect, useRef, useState, type FormEvent } from 'react'
import { isCorrect, type Question } from './types'

/**
 * Renders one question. The reader must commit to an answer before anything is revealed;
 * the explanation then shows the working. Mount with a `key` to reset for a new question.
 */
export function QuestionCard({ question, onResult }: { question: Question; onResult?: (ok: boolean) => void }) {
  const [given, setGiven] = useState<number | boolean | null>(null)
  const [text, setText] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const { answer } = question
  const answered = given !== null
  const ok = answered && isCorrect(answer, given)

  const commit = (value: number | boolean) => {
    if (answered) return
    setGiven(value)
    onResult?.(isCorrect(answer, value))
  }

  // Number keys pick choice options; T/F answer true-false questions.
  useEffect(() => {
    if (answered || answer.kind === 'number') return
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      if (answer.kind === 'choice') {
        const n = Number(e.key)
        if (n >= 1 && n <= answer.options.length) commit(n - 1)
      } else {
        if (e.key.toLowerCase() === 't') commit(true)
        if (e.key.toLowerCase() === 'f') commit(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const submitNumber = (e: FormEvent) => {
    e.preventDefault()
    const value = Number(text.replace(/[%,\s]/g, ''))
    if (text.trim() === '' || !Number.isFinite(value)) {
      inputRef.current?.focus()
      return
    }
    commit(value)
  }

  return (
    <div>
      <div className="q-prompt">{question.prompt}</div>

      {answer.kind === 'number' && (
        <form className="q-number" onSubmit={submitNumber}>
          <input
            ref={inputRef}
            className="field"
            inputMode="decimal"
            autoComplete="off"
            aria-label="Your answer"
            value={text}
            disabled={answered}
            onChange={(e) => setText(e.target.value)}
          />
          {answer.unit && <span className="muted">{answer.unit}</span>}
          {!answered && (
            <button className="btn btn-primary" type="submit">
              Check
            </button>
          )}
        </form>
      )}

      {answer.kind === 'choice' && (
        <div className="q-options">
          {answer.options.map((opt, i) => {
            const state = !answered ? '' : i === answer.correct ? ' correct' : i === given ? ' wrong' : ''
            return (
              <button key={i} className={`q-option${state}`} disabled={answered} onClick={() => commit(i)}>
                <span className="q-key">{i + 1}</span>
                <span>{opt}</span>
              </button>
            )
          })}
        </div>
      )}

      {answer.kind === 'boolean' && (
        <div className="btn-row">
          {[true, false].map((v) => {
            const state = !answered ? '' : v === answer.correct ? ' correct' : v === given ? ' wrong' : ''
            return (
              <button
                key={String(v)}
                className={`q-option${state}`}
                style={{ minWidth: 120 }}
                disabled={answered}
                onClick={() => commit(v)}
              >
                <span className="q-key">{v ? 'T' : 'F'}</span>
                <span>{v ? 'True' : 'False'}</span>
              </button>
            )
          })}
        </div>
      )}

      {answered && (
        <div className={`q-feedback ${ok ? 'ok' : 'no'}`} role="status">
          <div className={`q-verdict ${ok ? 'good' : 'bad'}`}>
            {ok ? 'Correct' : 'Not quite'}
            {answer.kind === 'number' && (
              <span className="muted" style={{ fontWeight: 500 }}>
                {' '}
                · answer: {formatNumber(answer.value)}
                {answer.unit ? ` ${answer.unit}` : ''}
              </span>
            )}
          </div>
          <div>{question.explain}</div>
        </div>
      )}
    </div>
  )
}

function formatNumber(v: number): string {
  return Number.isInteger(v) ? String(v) : String(Number(v.toFixed(2)))
}
