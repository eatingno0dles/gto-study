import { useEffect, useMemo, useState } from 'react'
import { HAND_CLASSES, combosInClass } from '../poker/range'
import { Segmented } from '../ui/controls'
import { Panel } from '../ui/lesson'
import { RangeGrid } from '../ui/RangeGrid'
import {
  COMBOS,
  SOLUTIONS,
  actionColours,
  actionLabel,
  actionTotals,
  childKey,
  drawOrder,
  fmtBb,
  loadSolution,
  outcomeOf,
  rangeAt,
  rangeCombos,
  spotKey,
  stepsOf,
  type Outcome,
  type PreflopNode,
  type PreflopSolution,
  type SpotType,
} from './data'
import { PreflopTable } from './PreflopTable'
import { StrategyGrid } from './StrategyGrid'

// ---------- URL state: #/solver?s=<solution>&l=<line> ----------

function readUrl(): { s: string; l: string } {
  const q = typeof window === 'undefined' ? '' : (window.location.hash.split('?')[1] ?? '')
  const p = new URLSearchParams(q)
  return { s: p.get('s') ?? SOLUTIONS[0].id, l: p.get('l') ?? '' }
}

function writeUrl(s: string, l: string) {
  // Other parameters on the page (the postflop browser's) are kept.
  const p = new URLSearchParams(window.location.hash.split('?')[1] ?? '')
  p.set('s', s)
  if (l) p.set('l', l)
  else p.delete('l')
  // replaceState does not fire hashchange, so the page does not re-route or scroll.
  window.history.replaceState(null, '', `#/solver?${p.toString()}`)
}

const pct = (x: number, d = 1) => `${(x * 100).toFixed(d)}%`

export function PreflopBrowser() {
  const [initial] = useState(readUrl)
  const [solutionId, setSolutionId] = useState(initial.s)
  const [state, setState] = useState<{ id: string; data?: PreflopSolution; error?: string } | null>(null)

  useEffect(() => {
    let live = true
    loadSolution(solutionId).then(
      (data) => live && setState({ id: solutionId, data }),
      (e: Error) => live && setState({ id: solutionId, error: e.message }),
    )
    return () => {
      live = false
    }
  }, [solutionId])

  const loading = !state || state.id !== solutionId
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="btn-row">
        <Segmented
          label="Solution"
          value={solutionId}
          onChange={setSolutionId}
          options={SOLUTIONS.map((s) => ({ value: s.id, label: s.label }))}
        />
      </div>
      {loading ? (
        <p className="muted">Loading…</p>
      ) : state.error === 'not-generated' ? (
        <NotGenerated />
      ) : state.error ? (
        <Panel title="This solution could not be loaded">
          <p className="bad" style={{ margin: 0 }}>
            {state.error}
          </p>
        </Panel>
      ) : (
        <Browser key={solutionId} solution={state.data!} initialLine={solutionId === initial.s ? initial.l : ''} />
      )}
    </div>
  )
}

function NotGenerated() {
  return (
    <Panel title="Not generated yet" tag={<span className="tag tag-warn">In progress</span>}>
      <p style={{ marginTop: 0 }}>
        These preflop ranges are being solved now with GTOpen, an open-source preflop solver, on GitHub’s free build
        machines. When the file is published this page will show every decision in the tree: opens, defences, 3-bets and
        4-bets, hand by hand.
      </p>
      <p className="muted small" style={{ marginBottom: 0 }}>
        No placeholder charts are shown in the meantime, so nothing here is mistaken for solver output.
      </p>
    </Panel>
  )
}

const SPOT_TYPES: { value: SpotType; label: string }[] = [
  { value: 'open', label: 'Open' },
  { value: 'vsOpen', label: 'vs open' },
  { value: 'vs3bet', label: 'vs 3-bet' },
  { value: 'vs4bet', label: 'vs 4-bet' },
]

function Browser({ solution: s, initialLine }: { solution: PreflopSolution; initialLine: string }) {
  // A shared link can end at a decision node, or one action past it (the flop or the end of the hand).
  const [start] = useState(() => {
    if (s.nodes[initialLine]) return { line: initialLine, after: null }
    const parent = initialLine.split('/').slice(0, -1).join('/')
    const last = initialLine.split('/').pop() ?? ''
    if (initialLine && s.nodes[parent]?.actions.some((a) => a.id === last)) {
      return { line: parent, after: outcomeOf(s, parent, last) }
    }
    return { line: '', after: null }
  })
  const [line, setLine] = useState(start.line)
  const [after, setAfter] = useState<Outcome | null>(start.after)
  const [selected, setSelected] = useState<number | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const [only, setOnly] = useState<number | null>(null)
  const [rangeHeight, setRangeHeight] = useState(true)
  const [spotType, setSpotType] = useState<SpotType>('open')
  const [hero, setHero] = useState('BTN')
  const [villain, setVillain] = useState('CO')
  // The seat drawn at the bottom of the table, and a player whose range is shown instead of the strategy.
  const [seatAt, setSeatAt] = useState(() => (start.line ? s.nodes[start.line].actor : 'BTN'))
  const [viewing, setViewing] = useState<string | null>(null)

  const shownKey = after ? after.key : line
  useEffect(() => writeUrl(s.id, shownKey), [s.id, shownKey])

  const go = (key: string) => {
    setLine(key)
    setAfter(null)
    setOnly(null)
    setViewing(null)
  }
  const take = (actionId: string) => {
    const o = outcomeOf(s, line, actionId)
    if (o.kind === 'node') go(o.key)
    else {
      setAfter(o)
      setViewing(null)
    }
  }

  const node = s.nodes[line]
  const steps = stepsOf(s, shownKey)
  const reach = useMemo(() => rangeAt(s, line, node.actor), [s, line, node.actor])
  const totals = useMemo(() => actionTotals(s, line), [s, line])
  const colours = actionColours(node)
  const order = drawOrder(node)
  const detail = hover ?? selected

  const spotResult = spotKey(s, spotType, hero, spotType === 'open' ? undefined : villain)
  const needsVillain = spotType !== 'open'
  const positions = s.players

  return (
    <>
      <Panel>
        <div className="stack" style={{ gap: 10 }}>
          <div className="btn-row">
            <span className="muted small" style={{ minWidth: 70 }}>
              Jump to
            </span>
            <Segmented label="Spot type" value={spotType} onChange={setSpotType} options={SPOT_TYPES} />
          </div>
          <div className="btn-row">
            <label className="btn-row small">
              <span className="muted">Hero</span>
              <select className="field" style={{ width: 90 }} value={hero} onChange={(e) => setHero(e.target.value)}>
                {positions.map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
            </label>
            {needsVillain && (
              <label className="btn-row small">
                <span className="muted">{spotType === 'vsOpen' ? 'Opener' : spotType === 'vs3bet' ? '3-bettor' : 'Opener'}</span>
                <select className="field" style={{ width: 90 }} value={villain} onChange={(e) => setVillain(e.target.value)}>
                  {positions.map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </select>
              </label>
            )}
            <button
              className="btn btn-primary btn-sm"
              disabled={spotResult === null}
              onClick={() => {
                if (spotResult === null) return
                go(spotResult)
                setSeatAt(hero)
              }}
            >
              Show
            </button>
            {spotResult === null && <span className="muted small">That spot is not in this solution.</span>}
          </div>
        </div>
      </Panel>

      <div className="line-bar" aria-label="Action so far">
        <button className={`line-step${line === '' && !after ? ' current' : ''}`} onClick={() => go('')}>
          Start
        </button>
        {steps.map((st, i) => {
          const key = childKey(st.key, st.action.id)
          const isFold = st.action.kind === 'fold'
          return (
            <button
              key={i}
              className={`line-step${isFold ? ' fold' : ''}${key === shownKey ? ' current' : ''}`}
              onClick={() => (s.nodes[key] ? go(key) : go(st.key))}
              title={`${st.node.actor} ${actionLabel(st.action, st.node)}`}
            >
              <b>{st.node.actor}</b> {isFold ? 'F' : actionLabel(st.action, st.node)}
            </button>
          )
        })}
      </div>

      <div className="table-wrap">
        <PreflopTable
          sol={s}
          lineKey={shownKey}
          bottom={seatAt}
          onSeat={(p) => setViewing(!after && p === node.actor ? null : p === viewing ? null : p)}
          viewing={viewing ?? undefined}
        />
        {!after && (
          <div className="table-actions" aria-label={`${node.actor}'s actions`}>
            {node.actions.map((a, i) => (
              <button
                key={a.id}
                className="btn btn-sm"
                style={{ borderColor: colours[i] }}
                disabled={totals.freq[i] <= 0}
                onClick={() => take(a.id)}
              >
                {node.actor} {actionLabel(a, node).toLowerCase()} · {pct(totals.freq[i], 0)}
              </button>
            ))}
          </div>
        )}
        <div className="btn-row small muted" style={{ justifyContent: 'center', marginTop: 8 }}>
          <span>Tap a seat to see that player’s range. Seat at the bottom:</span>
          <select className="field" style={{ width: 80 }} value={seatAt} onChange={(e) => setSeatAt(e.target.value)} aria-label="Seat at the bottom">
            {positions.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </div>
      </div>

      {viewing && (after || viewing !== node.actor) ? (
        <RangeView s={s} lineKey={shownKey} player={viewing} actor={after ? undefined : node.actor} onBack={() => setViewing(null)} />
      ) : after ? (
        <OutcomeView s={s} outcome={after} onBack={() => setAfter(null)} />
      ) : (
        <div className="solver-layout">
          <div className="stack" style={{ gap: 10 }}>
            <div className="btn-row" style={{ justifyContent: 'space-between' }}>
              <div>
                <strong>{node.actor}</strong> to act · pot {fmtBb(node.potBb)}
                {node.toCallBb > 0 ? ` · ${fmtBb(node.toCallBb)} to call` : ''}
              </div>
              <label className="btn-row small" style={{ cursor: 'pointer' }}>
                <input type="checkbox" checked={rangeHeight} onChange={(e) => setRangeHeight(e.target.checked)} />
                <span className="muted">Scale cells by range weight</span>
              </label>
            </div>
            <StrategyGrid
              strategy={node.strategy}
              colours={colours}
              order={order}
              reach={reach}
              rangeHeight={rangeHeight}
              only={only}
              selected={selected}
              onSelect={(i) => setSelected(i === selected ? null : i)}
              onHover={setHover}
              label={`${node.actor} strategy`}
            />
          </div>

          <div className="stack" style={{ gap: 12 }}>
            <Panel title="Actions" tag={<span className="tag">{pct(totals.combos / 1326)} of hands</span>}>
              <div className="stack" style={{ gap: 6 }}>
                {node.actions.map((a, i) => (
                  <div key={a.id} className={`act-row${only === i ? ' on' : ''}`}>
                    <button
                      className="act-filter"
                      onClick={() => setOnly(only === i ? null : i)}
                      title="Highlight the hands that take this action"
                    >
                      <span className="swatch" style={{ background: colours[i] }} />
                      <span>{actionLabel(a, node)}</span>
                      <span className="num muted">{pct(totals.freq[i])}</span>
                      <span className="num faint small">{(totals.freq[i] * totals.combos).toFixed(0)} combos</span>
                    </button>
                    <button className="btn btn-sm" onClick={() => take(a.id)} disabled={totals.freq[i] <= 0}>
                      Play →
                    </button>
                  </div>
                ))}
              </div>
              <div className="bar-split" style={{ marginTop: 12 }} aria-hidden>
                {order.map((i) =>
                  totals.freq[i] > 0.004 ? (
                    <div key={i} style={{ flexGrow: totals.freq[i], flexBasis: 0, background: colours[i] }}>
                      {totals.freq[i] > 0.09 ? pct(totals.freq[i], 0) : ''}
                    </div>
                  ) : null,
                )}
              </div>
            </Panel>

            <HandDetail node={node} index={detail} reach={reach} colours={colours} />
          </div>
        </div>
      )}

      <SolutionInfo s={s} />
    </>
  )
}

/** One player's range at a point in the hand: how much of each hand class they still hold. */
function RangeView({
  s,
  lineKey,
  player,
  actor,
  onBack,
}: {
  s: PreflopSolution
  lineKey: string
  player: string
  actor?: string
  onBack: () => void
}) {
  const reach = useMemo(() => rangeAt(s, lineKey, player), [s, lineKey, player])
  const combos = rangeCombos(reach)
  const [hover, setHover] = useState<number | null>(null)
  const ones = useMemo(() => reach.map(() => [1]), [reach])
  const steps = stepsOf(s, lineKey).filter((st) => st.node.actor === player)
  return (
    <div className="solver-layout">
      <div className="stack" style={{ gap: 10 }}>
        <div>
          <strong>{player}’s range</strong> at this point · {combos.toFixed(0)} combos ({pct(combos / 1326)} of all hands)
        </div>
        <StrategyGrid
          strategy={ones}
          colours={['var(--info)']}
          order={[0]}
          reach={reach}
          rangeHeight
          onHover={setHover}
          label={`${player} range`}
        />
      </div>
      <div className="stack" style={{ gap: 12 }}>
        <Panel title={`${player}’s range`} tag={<span className="tag">Viewing</span>}>
          <p style={{ marginTop: 0 }}>
            {steps.length === 0
              ? `${player} has not acted yet, so every hand is still possible.`
              : `${player}’s actions so far: ${steps.map((st) => actionLabel(st.action, st.node).toLowerCase()).join(', then ')}. Each cell fills by how much of that hand is still in ${player}’s range after those actions.`}
          </p>
          <p className="small" style={{ minHeight: '1.5em' }}>
            {hover === null ? (
              <span className="muted">Hover over or tap a hand for its weight.</span>
            ) : (
              <>
                <code>{HAND_CLASSES[hover].name}</code>: {pct(reach[hover], 0)} of its combos ({(reach[hover] * COMBOS[hover]).toFixed(1)} of {COMBOS[hover]})
              </>
            )}
          </p>
          <button className="btn btn-sm" onClick={onBack}>
            {actor ? `← Back to ${actor}’s strategy` : '← Back'}
          </button>
        </Panel>
      </div>
    </div>
  )
}

function HandDetail({
  node,
  index,
  reach,
  colours,
}: {
  node: PreflopNode
  index: number | null
  reach: number[]
  colours: string[]
}) {
  if (index === null) {
    return (
      <Panel title="Hand detail">
        <p className="muted small" style={{ margin: 0 }}>
          Hover over or click a hand on the grid.
        </p>
      </Panel>
    )
  }
  const h = HAND_CLASSES[index]
  const row = node.strategy[index]
  const w = reach[index]
  const ev = node.ev?.[index]
  const aev = node.actionEv?.[index]
  return (
    <Panel title={h.name} tag={<span className="tag">{h.kind}</span>}>
      <p className="small muted" style={{ marginTop: 0 }}>
        {w <= 0.0005
          ? 'Not in this player’s range here.'
          : `In range ${pct(w, 0)} of the time · ${(w * combosInClass(h.kind)).toFixed(1)} of ${combosInClass(h.kind)} combos`}
        {ev !== undefined && w > 0.0005 ? ` · EV ${ev >= 0 ? '+' : ''}${ev.toFixed(2)}bb` : ''}
      </p>
      <table className="data">
        <thead>
          <tr>
            <th>Action</th>
            <th>Frequency</th>
            {aev && <th>EV</th>}
          </tr>
        </thead>
        <tbody>
          {node.actions.map((a, i) => (
            <tr key={a.id}>
              <td>
                <span className="swatch" style={{ background: colours[i] }} /> {actionLabel(a, node)}
              </td>
              <td>{pct(row[i])}</td>
              {aev && <td>{`${aev[i] >= 0 ? '+' : ''}${aev[i].toFixed(2)}bb`}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </Panel>
  )
}

function OutcomeView({ s, outcome, onBack }: { s: PreflopSolution; outcome: Outcome; onBack: () => void }) {
  if (outcome.kind === 'flop') {
    const f = outcome.flop
    return (
      <Panel title={`Flop: ${f.oop} vs ${f.ip}`} tag={<span className="tag">Pot {fmtBb(f.potBb)} · {fmtBb(f.stackBb)} behind</span>}>
        <p style={{ marginTop: 0 }}>
          The hand goes to the flop heads-up. These are the ranges each player arrives with. Postflop strategy for this
          spot will come from the solved flop library.
        </p>
        <div className="grid-2">
          {[f.oop, f.ip].map((p) => {
            const r = f.ranges[p] ?? rangeAt(s, outcome.key, p)
            return (
              <div key={p}>
                <div style={{ marginBottom: 6 }}>
                  <strong>{p}</strong>{' '}
                  <span className="muted small">
                    {p === f.oop ? 'out of position' : 'in position'} · {rangeCombos(r).toFixed(0)} combos (
                    {pct(rangeCombos(r) / 1326)})
                  </span>
                </div>
                <RangeGrid range={Float32Array.from(r)} label={`${p} range on the flop`} />
              </div>
            )
          })}
        </div>
        <div className="btn-row" style={{ marginTop: 14 }}>
          <button className="btn" onClick={onBack}>
            ← Back to the decision
          </button>
        </div>
      </Panel>
    )
  }
  return (
    <Panel title="End of the preflop action">
      <p style={{ marginTop: 0 }}>{outcome.kind === 'end' ? outcome.text : ''}</p>
      <button className="btn" onClick={onBack}>
        ← Back to the decision
      </button>
    </Panel>
  )
}

function SolutionInfo({ s }: { s: PreflopSolution }) {
  const acc = s.solver.accuracy
  return (
    <details className="panel small">
      <summary style={{ cursor: 'pointer', fontWeight: 650 }}>About this solution</summary>
      <ul style={{ marginBottom: 0 }}>
        <li>
          {s.title}. Blinds {s.blindsBb[0]}/{s.blindsBb[1]}bb, {s.stackBb}bb stacks
          {s.anteBb ? `, ante ${s.anteBb}bb` : ''}, {s.rake.pct ? `rake ${s.rake.pct}% capped at ${s.rake.capBb}bb` : 'no rake'}.
        </li>
        <li>
          Solved with {s.solver.repo ? <a href={s.solver.repo}>{s.solver.name}</a> : s.solver.name}
          {s.solver.commit ? (
            <>
              {' '}
              at <code>{s.solver.commit.slice(0, 7)}</code>
            </>
          ) : null}
          {s.solver.generatedAt ? ` on ${s.solver.generatedAt.slice(0, 10)}` : ''}.
        </li>
        {acc && (
          <li>
            Reported accuracy: {acc.value} {acc.unit}
            {acc.note ? ` — ${acc.note}` : ''}.
          </li>
        )}
        {s.notes?.map((n, i) => (
          <li key={i}>{n}</li>
        ))}
      </ul>
    </details>
  )
}
