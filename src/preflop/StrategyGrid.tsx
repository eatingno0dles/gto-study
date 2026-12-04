import { HAND_CLASSES } from '../poker/range'

interface Props {
  /** 169 rows of action frequencies. */
  strategy: number[][]
  /** Colour for each action, same order as the strategy columns. */
  colours: string[]
  /** The order in which to draw actions inside a cell, left to right. */
  order: number[]
  /** 169 reach weights: how much of each hand is in the actor's range here. */
  reach: number[]
  /** Scale each cell's fill by how much of the hand is in range. */
  rangeHeight: boolean
  /** When set, only this action is drawn and the rest of the cell is left empty. */
  only?: number | null
  selected?: number | null
  onSelect?: (index: number) => void
  onHover?: (index: number | null) => void
  label?: string
}

/** The 13×13 grid with each cell split into action-coloured bars. */
export function StrategyGrid({
  strategy,
  colours,
  order,
  reach,
  rangeHeight,
  only,
  selected,
  onSelect,
  onHover,
  label,
}: Props) {
  return (
    <div className="sgrid" role="grid" aria-label={label ?? 'Strategy by starting hand'} onMouseLeave={() => onHover?.(null)}>
      {HAND_CLASSES.map((h) => {
        const w = reach[h.index]
        const row = strategy[h.index]
        const inRange = w > 0.0005
        const height = rangeHeight ? Math.max(0, Math.min(1, w)) : inRange ? 1 : 0
        return (
          <button
            key={h.index}
            type="button"
            className={`scell${inRange ? '' : ' out'}${selected === h.index ? ' sel' : ''}`}
            onClick={() => onSelect?.(h.index)}
            onMouseEnter={() => onHover?.(h.index)}
            onFocus={() => onHover?.(h.index)}
            aria-label={`${h.name}${inRange ? '' : ', not in range'}`}
          >
            {inRange && (
              <span className="sfill" style={{ height: `${height * 100}%` }}>
                {order.map((a) =>
                  row[a] > 0.001 ? (
                    <i
                      key={a}
                      style={{
                        flexGrow: row[a],
                        background: colours[a],
                        opacity: only == null || only === a ? 1 : 0.12,
                      }}
                    />
                  ) : null,
                )}
              </span>
            )}
            <b>{h.name}</b>
          </button>
        )
      })}
    </div>
  )
}
