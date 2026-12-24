import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { HAND_CLASSES } from '../poker/range'
import { COMBOS } from './game'
import { HAND_TYPES, HAND_TYPE_LABEL, type HandType } from './summary'
import { MISS_AT, SOME, TYPE_WORDS, WIDE_AT, markedShare, markedTypes, pct, topMarks, typeGroups, type ClassView, type RangeAsk } from './walk'

// Painting an opponent's range on the 13×13 grid ("mark the hands that …"), and the grid that
// compares a painting with the solver's frequencies afterwards. Only the hand classes in the range
// can be painted; each cell's fill height shows how much of that class is in the range.

export type Brush = 1 | typeof SOME | 0

const TYPE_COLOUR: Record<HandType, string> = {
  strong: 'var(--act-raise)',
  top: 'var(--warn)',
  pair: 'var(--info)',
  draw: 'var(--good)',
  air: 'color-mix(in srgb, var(--muted) 55%, var(--surface-2))',
}

export function TypeBar({ types }: { types: Record<HandType, number> }) {
  const tot = HAND_TYPES.reduce((s, t) => s + types[t], 0)
  return (
    <div className="type-bar" role="img" aria-label={HAND_TYPES.map((t) => `${HAND_TYPE_LABEL[t]} ${pct(tot ? types[t] / tot : 0)}`).join(', ')}>
      {HAND_TYPES.map((t) => (types[t] > 0 ? <span key={t} style={{ flex: `${(types[t] / tot) * 1000} 1 0`, background: TYPE_COLOUR[t] }} title={`${HAND_TYPE_LABEL[t]}: ${pct(types[t] / tot)}`} /> : null))}
    </div>
  )
}

export function TypeLegend() {
  return (
    <div className="type-legend small muted">
      {HAND_TYPES.map((t) => (
        <span key={t}>
          <i className="swatch" style={{ background: TYPE_COLOUR[t] }} /> {HAND_TYPE_LABEL[t]}
        </span>
      ))}
    </div>
  )
}

const inRange = (view: ClassView, c: number) => view.combos[c] > 1e-6
const presence = (view: ClassView, c: number) => Math.min(1, view.combos[c] / COMBOS[c])
const fmtN = (x: number) => Math.round(x).toLocaleString('en-US')

/** The paintable grid. Drag to paint with the brush; starting on a cell already at the brush level erases instead. */
export function PaintGrid({ view, marks, brush, onChange, label }: { view: ClassView; marks: readonly number[]; brush: Brush; onChange: (next: number[]) => void; label: string }) {
  const painting = useRef<{ value: number } | null>(null)
  const latest = useRef(marks)
  useEffect(() => {
    latest.current = marks
  }, [marks])

  const apply = (i: number) => {
    if (!painting.current || !inRange(view, i)) return
    if (latest.current[i] === painting.current.value) return
    const next = latest.current.slice()
    next[i] = painting.current.value
    latest.current = next
    onChange(next)
  }
  const indexAt = (e: PointerEvent) => {
    const el = document.elementFromPoint(e.clientX, e.clientY)
    const idx = el?.closest<HTMLElement>('[data-i]')?.dataset.i
    return idx === undefined ? -1 : Number(idx)
  }
  const down = (e: PointerEvent<HTMLDivElement>) => {
    const i = indexAt(e)
    if (i < 0 || !inRange(view, i)) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    painting.current = { value: brush !== 0 && Math.abs((marks[i] ?? 0) - brush) < 1e-6 ? 0 : brush }
    apply(i)
  }
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (!painting.current) return
    const i = indexAt(e)
    if (i >= 0) apply(i)
  }
  const up = () => {
    painting.current = null
  }
  return (
    <div className="pgrid" role="group" aria-label={label} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      {HAND_CLASSES.map((h) => {
        const ok = inRange(view, h.index)
        const m = marks[h.index] ?? 0
        return (
          <div
            key={h.index}
            data-i={h.index}
            className={`pcell${ok ? '' : ' out'}${m >= 1 ? ' on' : m > 0 ? ' some' : ''}`}
            title={ok ? `${h.name}: ${fmtN(view.combos[h.index])} combo${Math.round(view.combos[h.index]) === 1 ? '' : 's'} in range` : `${h.name}: not in range`}
            aria-label={`${h.name}${ok ? (m >= 1 ? ', marked' : m > 0 ? ', marked some' : ', not marked') : ', not in range'}`}
          >
            {ok && <i style={{ height: `${Math.max(18, presence(view, h.index) * 100)}%` }} />}
            <b>{h.name}</b>
          </div>
        )
      })}
    </div>
  )
}

/** The painter: brush, quick selections, the grid, the live readout and the button that submits. */
export function Painter({
  r,
  view,
  marks,
  onMarks,
  brush,
  onBrush,
  order,
  submitLabel,
  onSubmit,
}: {
  r: RangeAsk
  view: ClassView
  marks: number[]
  onMarks: (m: number[]) => void
  brush: Brush
  onBrush: (b: Brush) => void
  /** Preflop: hand classes strongest first (for the "strongest N%" slider). */
  order: number[] | null
  submitLabel: string
  onSubmit: () => void
}) {
  const [top, setTop] = useState(0)
  const tot = view.combos.reduce((s, x) => s + x, 0)
  const share = markedShare(view, marks)
  const marked = share * tot
  const any = marks.some((m, c) => m > 0 && inRange(view, c))
  const groups = view.byType ? typeGroups(view) : null
  const level = brush === 0 ? 1 : brush
  const setAll = (cs: number[], value: number) => {
    const next = marks.slice()
    for (const c of cs) next[c] = value
    onMarks(next)
  }
  return (
    <div className="painter">
      <div className="painter-tools">
        <div className="segmented" role="group" aria-label="Brush">
          {(
            [
              [1, 'All'],
              [SOME, 'Some'],
              [0, 'None'],
            ] as [Brush, string][]
          ).map(([b, text]) => (
            <button key={text} type="button" aria-pressed={brush === b} onClick={() => onBrush(b)}>
              {text}
            </button>
          ))}
        </div>
        <button type="button" className="chip" onClick={() => onMarks(new Array(169).fill(0))}>
          Clear
        </button>
        <button type="button" className="chip" onClick={() => onMarks(view.combos.map((x) => (x > 1e-6 ? 1 : 0)))}>
          All
        </button>
      </div>
      {groups && (
        <div className="painter-chips" role="group" aria-label="Mark by hand type">
          {HAND_TYPES.filter((t) => groups[t].classes.length).map((t) => {
            const on = groups[t].classes.every((c) => (marks[c] ?? 0) > 0)
            return (
              <button key={t} type="button" className={`chip type-chip${on ? ' on' : ''}`} aria-pressed={on} onClick={() => setAll(groups[t].classes, on ? 0 : level)}>
                <i className="swatch" style={{ background: TYPE_COLOUR[t] }} /> {TYPE_WORDS[t]} <span className="num muted">{fmtN(groups[t].combos)}</span>
              </button>
            )
          })}
        </div>
      )}
      {order && (
        <label className="painter-top small">
          <span>
            Strongest <b className="num">{top}%</b>
          </span>
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={top}
            aria-label="Mark the strongest share of the range"
            onChange={(e) => {
              const v = Number(e.target.value)
              setTop(v)
              onMarks(topMarks(view, order, v / 100))
            }}
          />
        </label>
      )}
      <PaintGrid view={view} marks={marks} brush={brush} onChange={onMarks} label={`Paint the hands that ${r.target}`} />
      <div className="painter-readout" aria-live="polite">
        <div className="num">
          Marked <b>{fmtN(marked)}</b> of {fmtN(tot)} combos · <b>{pct(share)}</b>
          {r.invert && (
            <>
              {' '}
              · they fold <b>{pct(1 - share)}</b>
            </>
          )}
        </div>
        {view.byType && marked > 0 && <TypeBar types={markedTypes(view, marks)} />}
      </div>
      <div className="btn-row">
        <button type="button" className="btn btn-primary btn-sm" disabled={!any} onClick={onSubmit}>
          {submitLabel}
        </button>
        <span className="muted small">{any ? 'Enter also submits.' : 'Mark at least one hand.'}</span>
      </div>
    </div>
  )
}

/** The painting against the solver: each cell filled by the solver's share taking the action, your marks and your misses shown. */
export function PaintCompare({ view, marks, truth, label }: { view: ClassView; marks: readonly number[]; truth: readonly number[]; label: string }) {
  return (
    <div>
      <div className="pgrid compare" role="img" aria-label={label}>
        {HAND_CLASSES.map((h) => {
          const c = h.index
          const ok = inRange(view, c)
          const m = marks[c] ?? 0
          const wide = ok && m > 0 && truth[c] <= WIDE_AT
          const missed = ok && m === 0 && truth[c] >= MISS_AT
          return (
            <div
              key={c}
              className={`pcell${ok ? '' : ' out'}${wide ? ' wide' : ''}${missed ? ' missed' : ''}`}
              title={ok ? `${h.name}: the solver ${pct(truth[c])}, you ${m >= 1 ? 'all' : m > 0 ? 'some' : 'none'}` : `${h.name}: not in range`}
            >
              {ok && <i className="truth" style={{ width: `${truth[c] * 100}%` }} />}
              {ok && m > 0 && <span className={`mark-dot${m < 1 ? ' half' : ''}`} />}
              <b>{h.name}</b>
            </div>
          )
        })}
      </div>
      <div className="compare-legend small muted">
        <span>
          <i className="swatch" style={{ background: 'var(--accent)' }} /> the solver’s share (cell width)
        </span>
        <span>
          <i className="mark-dot inline" /> your mark (half: Some)
        </span>
        <span>
          <i className="swatch ring-wide" /> too wide
        </span>
        <span>
          <i className="swatch ring-missed" /> missed
        </span>
      </div>
    </div>
  )
}
