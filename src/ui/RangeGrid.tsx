import { useEffect, useRef, type PointerEvent } from 'react'
import { HAND_CLASSES, type Range } from '../poker/range'

interface Props {
  range: Range
  /** When given, the grid is paintable: click or drag to add and remove hands. */
  onChange?: (next: Range) => void
  /** Weight applied while painting. */
  brush?: number
  /** Per-cell colour override (CSS colour), by hand-class index. */
  colour?: (index: number) => string | undefined
  mini?: boolean
  label?: string
}

/** The standard 13x13 starting-hand grid. Cell fill height shows the hand's weight. */
export function RangeGrid({ range, onChange, brush = 1, colour, mini, label }: Props) {
  const painting = useRef<{ value: number } | null>(null)
  // Tracks the newest range between renders, so a fast drag never paints from a stale copy.
  const latest = useRef(range)
  useEffect(() => {
    latest.current = range
  }, [range])

  const apply = (index: number) => {
    if (!onChange || !painting.current) return
    if (latest.current[index] === painting.current.value) return
    const next = latest.current.slice()
    next[index] = painting.current.value
    latest.current = next
    onChange(next)
  }

  const indexAt = (e: PointerEvent) => {
    const el = document.elementFromPoint(e.clientX, e.clientY)
    const idx = el?.closest<HTMLElement>('[data-i]')?.dataset.i
    return idx === undefined ? -1 : Number(idx)
  }

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (!onChange) return
    const i = indexAt(e)
    if (i < 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    // Starting on a hand already at the brush weight erases; otherwise it paints.
    painting.current = { value: Math.abs(range[i] - brush) < 1e-6 ? 0 : brush }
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
    <div
      className={`rgrid${onChange ? '' : ' readonly'}${mini ? ' rgrid-mini' : ''}`}
      role="img"
      aria-label={label ?? 'Starting-hand range grid'}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
    >
      {HAND_CLASSES.map((h) => {
        const w = range[h.index]
        const fill = colour?.(h.index)
        return (
          <div key={h.index} data-i={h.index} className={`rcell${w > 0 ? ' on' : ''}`} title={h.name}>
            {w > 0 && <i style={{ transform: `scaleY(${w})`, ...(fill ? { ['--fill' as string]: fill } : {}) }} />}
            <b>{h.name}</b>
          </div>
        )
      })}
    </div>
  )
}
