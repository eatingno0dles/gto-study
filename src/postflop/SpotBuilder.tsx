import { useEffect, useMemo, useState } from 'react'
import spotsJson from '../../engine/postflop/spots.json'
import { cardStr, parseCards } from '../poker/cards'
import { TOTAL_COMBOS, parseRange, rangeToString } from '../poker/range'
import { loadSolution } from '../preflop/data'
import { Link } from '../lib/router'
import { Cards } from '../ui/cards'
import { Segmented } from '../ui/controls'
import { Panel } from '../ui/lesson'
import { RangeGrid } from '../ui/RangeGrid'
import {
  DEFAULT_SIZES,
  MAX_STACK_BB,
  POSTFLOP_ORDER,
  builtInputs,
  builtProblems,
  builtSettings,
  builtTree,
  decodeSpot,
  encodeSpot,
  rangeCombos,
  sizeKeys,
  type BuiltSizes,
  type BuiltSpot,
  type BuiltTree,
} from './build'
import { FlopRequest } from './CustomSolve'
import type { RiverInfo } from './format'
import { followLine, lineTokens, type PfState } from './game'
import { PF_SPOTS } from './load'
import { NodeView, PfRangeView, TreeHeader } from './PostflopBrowser'
import type { RiverSettings } from './river'
import { describeRiverError, solveRiver, type RiverProgress } from './riverClient'

// #/solver/build: any two ranges, pot, stack, board and sizes. Turns and rivers are solved in the
// browser; flops go to the solve queue (engine/solve-request) and open in the postflop browser.

const LIBRARY_SPOTS = (spotsJson as { spots: { id: string; preflop: string; line: string }[] }).spots
const DEFAULT_BOARD = 'Ks7h2d5c'

const SIZE_LABELS: Record<keyof BuiltSizes, string> = {
  flopBet: 'Flop bets',
  flopRaise: 'Flop raises',
  turnBet: 'Turn bets',
  turnRaise: 'Turn raises',
  riverBet: 'River bets',
  riverRaise: 'River raises',
}

/** Ranges, pot and stack of a library spot, from the preflop solution. */
async function libraryStart(id: string): Promise<Pick<BuiltSpot, 'players' | 'ranges' | 'potBb' | 'stackBb'>> {
  const sp = LIBRARY_SPOTS.find((s) => s.id === id)
  if (!sp) throw new Error(`Unknown spot ${id}`)
  const sol = await loadSolution(sp.preflop)
  const e = sol.flops?.find((x) => x.line === sp.line)
  if (!e) throw new Error(`The preflop solution has no ranges for ${id}`)
  return { players: [e.oop, e.ip], ranges: [e.ranges[e.oop], e.ranges[e.ip]], potBb: e.potBb, stackBb: e.stackBb }
}

const queryOf = () => (typeof window === 'undefined' ? '' : (window.location.hash.split('?')[1] ?? ''))
const boardKey = (s: BuiltSpot) => encodeSpot(s)

interface Solved {
  key: string
  spot: BuiltSpot
  tree: BuiltTree
  settings: RiverSettings
  info: RiverInfo
}

export function BuildPage() {
  const [spot, setSpot] = useState<BuiltSpot | null>(() => decodeSpot(queryOf()))
  const [base, setBase] = useState<string>('srp-btn-bb')
  const [loading, setLoading] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<RiverProgress | 'starting' | null>(null)
  const [solved, setSolved] = useState<Solved | null>(null)
  const [editing, setEditing] = useState(true)

  const startFrom = (id: string, keepBoard: boolean) => {
    setBase(id)
    setLoading(id)
    setError(null)
    libraryStart(id).then(
      (s) => {
        setLoading(null)
        setSpot((cur) => ({
          ...s,
          board: keepBoard && cur ? cur.board : parseCards(DEFAULT_BOARD),
          sizes: cur?.sizes ?? { ...DEFAULT_SIZES },
        }))
      },
      (e) => {
        setLoading(null)
        setError(e instanceof Error ? e.message : String(e))
      },
    )
  }

  // A fresh page starts from BTN vs BB; a shared link already holds the whole spot.
  useEffect(() => {
    if (!spot) startFrom('srp-btn-bb', false)
    // Only on first load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (spot) window.history.replaceState(null, '', `#/solver/build?${encodeSpot(spot)}`)
  }, [spot])

  if (!spot)
    return (
      <div className="page">
        <h1>Build a spot</h1>
        {error ? <p className="bad">{error}</p> : <p className="muted">Loading ranges…</p>}
      </div>
    )

  const problems = builtProblems(spot)
  const key = boardKey(spot)
  const stale = solved && solved.key !== key
  const flop = spot.board.length === 3

  const solve = () => {
    setError(null)
    setBusy('starting')
    const snapshot = spot
    const settings = builtSettings(snapshot)
    solveRiver(builtInputs(snapshot), settings, (p) => setBusy(p))
      .then((r) => {
        setBusy(null)
        setSolved({ key: boardKey(snapshot), spot: snapshot, tree: builtTree(snapshot, r.tree, r.hands, r.info), settings, info: r.info })
        setEditing(false)
      })
      .catch((e) => {
        setBusy(null)
        setError(describeRiverError(e).replace('The river could not', snapshot.board.length === 4 ? 'The turn could not' : 'The river could not'))
      })
  }

  return (
    <div className="page">
      <h1>Build a spot</h1>
      <p className="muted" style={{ maxWidth: 720 }}>
        Set both players’ ranges, the pot, the stacks, the board and the bet sizes. A turn or river is solved here in your
        browser (a turn usually takes a few seconds, longer on a phone or with more sizes; a river well under a second). A flop is too big for a browser: it goes to the
        solve queue and usually takes 5–30 minutes. <Link to="/solver">← Back to the solver</Link>
      </p>

      {editing || !solved ? (
        <Setup spot={spot} base={base} loading={loading} onBase={(id) => startFrom(id, true)} onChange={setSpot} />
      ) : (
        <SpotSummary spot={solved.spot} onEdit={() => setEditing(true)} />
      )}

      {(editing || !solved) && (
        <div className="stack" style={{ gap: 8, marginTop: 14 }}>
          {problems.length > 0 && <p className="bad small" style={{ margin: 0 }}>{problems[0]}</p>}
          {flop ? (
            <FlopRequest spot={spot} disabled={problems.length > 0} />
          ) : (
            <div className="btn-row">
              <button className="btn btn-primary" disabled={!!busy || problems.length > 0} onClick={solve}>
                Solve the {spot.board.length === 4 ? 'turn' : 'river'}
              </button>
              {solved && !stale && (
                <button className="btn btn-ghost" onClick={() => setEditing(false)}>
                  Back to the solution
                </button>
              )}
              {busy && (
                <span className="small" role="status">
                  Solving…
                  {busy !== 'starting'
                    ? ` ${busy.iterations} iterations, ${busy.exploitabilityPctPot.toFixed(2)}% of the pot, ${(busy.ms / 1000).toFixed(1)} s`
                    : ''}
                </span>
              )}
            </div>
          )}
          {error && <p className="bad small" style={{ margin: 0 }}>{error}</p>}
        </div>
      )}

      {solved && (!editing || !stale) && (
        <div style={{ marginTop: 18 }}>
          {stale && editing && <p className="small warn">You have changed the spot since this solve. Solve again to update it.</p>}
          <BuiltView key={solved.key + solved.info.ms} solved={solved} />
        </div>
      )}
    </div>
  )
}

function Setup({
  spot,
  base,
  loading,
  onBase,
  onChange,
}: {
  spot: BuiltSpot
  base: string
  loading: string | null
  onBase: (id: string) => void
  onChange: (s: BuiltSpot) => void
}) {
  const [who, setWho] = useState<0 | 1>(0)
  const [boardText, setBoardText] = useState(spot.board.map(cardStr).join(' '))
  const [boardError, setBoardError] = useState<string | null>(null)

  const setBoard = (text: string) => {
    setBoardText(text)
    let cards: number[]
    try {
      cards = parseCards(text)
    } catch {
      setBoardError('Type three to five cards, like "Ks 7h 2d 5c".')
      return
    }
    if (cards.length < 3 || cards.length > 5 || new Set(cards).size !== cards.length) {
      setBoardError('Type three to five different cards, like "Ks 7h 2d 5c".')
      return
    }
    setBoardError(null)
    onChange({ ...spot, board: cards })
  }

  return (
    <div className="stack" style={{ gap: 14 }}>
      <Panel title="Start from">
        <div className="btn-row" style={{ alignItems: 'center' }}>
          <select className="field" style={{ width: 'auto', maxWidth: '100%' }} value={base} onChange={(e) => onBase(e.target.value)} aria-label="Start from">
            {PF_SPOTS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
          {loading && <span className="small muted">Loading…</span>}
        </div>
        <p className="muted small" style={{ marginBottom: 0 }}>
          Loads both ranges, the pot and the stacks from the preflop solution. Then change anything you like.
        </p>
      </Panel>

      <div className="grid-2" style={{ alignItems: 'start' }}>
        <Panel title="Board, pot and stacks">
          <div className="stack" style={{ gap: 10 }}>
            <label className="stack small" style={{ gap: 2 }}>
              <span className="muted">Board (3 cards for a flop, 4 for a turn, 5 for a river)</span>
              <input className="field" value={boardText} onChange={(e) => setBoard(e.target.value)} aria-label="Board" />
            </label>
            {boardError ? <p className="bad small" style={{ margin: 0 }}>{boardError}</p> : <Cards cards={spot.board} />}
            <div className="btn-row" style={{ gap: 10 }}>
              <NumberField label="Pot at the start (bb)" value={spot.potBb} min={0.5} max={1000} onChange={(potBb) => onChange({ ...spot, potBb })} />
              <NumberField
                label="Effective stack (bb)"
                value={spot.stackBb}
                min={0.5}
                max={MAX_STACK_BB}
                onChange={(stackBb) => onChange({ ...spot, stackBb })}
              />
            </div>
            <div className="btn-row" style={{ gap: 10 }}>
              {([0, 1] as const).map((p) => (
                <label key={p} className="stack small" style={{ gap: 2 }}>
                  <span className="muted">{p === 0 ? 'Out of position' : 'In position'}</span>
                  <select
                    className="field"
                    style={{ width: 100 }}
                    value={spot.players[p]}
                    onChange={(e) => {
                      const players: [string, string] = [...spot.players]
                      players[p] = e.target.value
                      onChange({ ...spot, players })
                    }}
                  >
                    {POSTFLOP_ORDER.map((seat) => (
                      <option key={seat}>{seat}</option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </div>
        </Panel>

        <Panel title="Bet sizes">
          <p className="muted small" style={{ marginTop: 0 }}>
            Bets are % of the pot; raises can also be “3x”. “a” is all-in and “e” a geometric size. Up to three sizes per box,
            separated by commas. More sizes make the solve slower and bigger.
          </p>
          <div className="btn-row" style={{ alignItems: 'flex-end', gap: 10 }}>
            {sizeKeys(spot.board.length).map((k) => (
              <label key={k} className="stack small" style={{ gap: 2 }}>
                <span className="muted">{SIZE_LABELS[k]}</span>
                <input
                  className="field"
                  style={{ width: 120 }}
                  value={spot.sizes[k]}
                  onChange={(e) => onChange({ ...spot, sizes: { ...spot.sizes, [k]: e.target.value } })}
                />
              </label>
            ))}
          </div>
        </Panel>
      </div>

      <Panel
        title="Ranges"
        tag={
          <Segmented
            label="Player"
            value={who}
            onChange={setWho}
            options={[
              { value: 0, label: spot.players[0] || 'OOP' },
              { value: 1, label: spot.players[1] || 'IP' },
            ]}
          />
        }
      >
        <RangeEditor
          key={who}
          name={spot.players[who]}
          weights={spot.ranges[who]}
          board={spot.board}
          onChange={(w) => {
            const ranges: [number[], number[]] = [spot.ranges[0], spot.ranges[1]]
            ranges[who] = w
            onChange({ ...spot, ranges })
          }}
        />
      </Panel>
    </div>
  )
}

function NumberField({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (v: number) => void }) {
  const [text, setText] = useState(String(value))
  useEffect(() => {
    if (Number(text) !== value) setText(String(value))
    // Only follow outside changes (a new start spot), not every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value])
  return (
    <label className="stack small" style={{ gap: 2 }}>
      <span className="muted">{label}</span>
      <input
        className="field"
        style={{ width: 120 }}
        inputMode="decimal"
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          const v = Number(e.target.value)
          if (Number.isFinite(v) && v >= min && v <= max) onChange(Math.round(v * 10) / 10)
        }}
      />
    </label>
  )
}

function RangeEditor({ name, weights, board, onChange }: { name: string; weights: number[]; board: number[]; onChange: (w: number[]) => void }) {
  const [brush, setBrush] = useState(1)
  const range = useMemo(() => Float32Array.from(weights), [weights])
  const [text, setText] = useState(() => rangeToString(range))
  const [error, setError] = useState<string | null>(null)
  const combos = rangeCombos(weights, board)
  const all = rangeCombos(weights)
  return (
    <div className="grid-2" style={{ alignItems: 'start' }}>
      <RangeGrid
        range={range}
        brush={brush}
        onChange={(r) => {
          const w = Array.from(r)
          onChange(w)
          setText(rangeToString(r))
          setError(null)
        }}
        label={`${name} range, paintable`}
      />
      <div className="stack" style={{ gap: 10 }}>
        <div className="small">
          <b>{name}</b>: {all.toFixed(0)} combos ({((100 * all) / TOTAL_COMBOS).toFixed(1)}% of hands)
          {board.length ? <span className="muted">, {combos.toFixed(0)} left on this board</span> : null}
        </div>
        <div>
          <div className="muted small" style={{ marginBottom: 4 }}>
            Brush: click or drag on the grid to paint at this weight (painting a hand already at it removes it)
          </div>
          <Segmented
            label="Brush weight"
            value={brush}
            onChange={setBrush}
            options={[
              { value: 1, label: '100%' },
              { value: 0.75, label: '75%' },
              { value: 0.5, label: '50%' },
              { value: 0.25, label: '25%' },
            ]}
          />
        </div>
        <form
          className="stack"
          style={{ gap: 4 }}
          onSubmit={(e) => {
            e.preventDefault()
            try {
              const r = parseRange(text)
              onChange(Array.from(r))
              setError(null)
            } catch (err) {
              setError(err instanceof Error ? err.message : 'Could not read that range')
            }
          }}
        >
          <span className="muted small">Range as text, e.g. “TT+, AQs+, KQo, 76s:0.5”</span>
          <textarea className="field" style={{ width: '100%' }} rows={4} value={text} onChange={(e) => setText(e.target.value)} aria-label={`${name} range as text`} />
          <div className="btn-row">
            <button className="btn btn-sm" type="submit">
              Apply text
            </button>
            <button
              className="btn btn-ghost btn-sm"
              type="button"
              onClick={() => {
                onChange(Array(169).fill(0))
                setText('')
              }}
            >
              Clear
            </button>
            <button
              className="btn btn-ghost btn-sm"
              type="button"
              onClick={() => {
                onChange(Array(169).fill(1))
                setText(rangeToString(Float32Array.from(Array(169).fill(1))))
              }}
            >
              All hands
            </button>
          </div>
          {error && <p className="bad small" style={{ margin: 0 }}>{error}</p>}
        </form>
      </div>
    </div>
  )
}

function SpotSummary({ spot, onEdit }: { spot: BuiltSpot; onEdit: () => void }) {
  const keys = sizeKeys(spot.board.length)
  return (
    <Panel title="Your spot" tag={<span className="tag tag-warn">Custom</span>}>
      <div className="btn-row" style={{ alignItems: 'center', gap: 14 }}>
        <Cards cards={spot.board} />
        <span className="small">
          <b>{spot.players[0]}</b> ({rangeCombos(spot.ranges[0], spot.board).toFixed(0)} combos) vs <b>{spot.players[1]}</b> (
          {rangeCombos(spot.ranges[1], spot.board).toFixed(0)} combos) · pot {spot.potBb}bb · stacks {spot.stackBb}bb
        </span>
      </div>
      <p className="small muted" style={{ marginBottom: 8 }}>
        {keys.map((k) => `${SIZE_LABELS[k]} ${spot.sizes[k]}`).join(' · ')}
      </p>
      <div className="btn-row">
        <button className="btn btn-sm" onClick={onEdit}>
          Edit the spot
        </button>
        <button
          className="btn btn-ghost btn-sm"
          onClick={() => {
            void navigator.clipboard?.writeText(window.location.href)
          }}
        >
          Copy link
        </button>
      </div>
    </Panel>
  )
}

function BuiltView({ solved }: { solved: Solved }) {
  const { tree, spot, settings, info } = solved
  const f = tree.file
  const [st, setStRaw] = useState<PfState>(tree.start)
  const [viewing, setViewing] = useState<0 | 1 | null>(null)
  const setSt = (next: PfState) => {
    setStRaw(next)
    setViewing(null)
  }
  const go = (n: number) => setSt(followLine(f, lineTokens(st).slice(0, Math.max(n, tree.minSteps))))
  const weights = spot.ranges
  const what = spot.board.length === 4 ? 'Turn' : 'River'
  return (
    <div className="stack" style={{ gap: 12 }} data-testid="built-view">
      <TreeHeader
        f={f}
        st={st}
        players={spot.players}
        weights={weights}
        viewing={viewing}
        onViewing={setViewing}
        onStep={setSt}
        go={go}
        minSteps={tree.minSteps}
        info={`${what} solved in your browser: ${info.exploitabilityPctPot.toFixed(2)}% of the pot after ${info.iterations} iterations, ${(info.ms / 1000).toFixed(1)} s`}
      />
      {viewing !== null && !(st.node.tag === 0 && st.node.player === viewing) ? (
        <PfRangeView
          f={f}
          st={st}
          p={viewing}
          name={spot.players[viewing]}
          weights={weights[viewing]}
          actor={st.node.tag === 0 ? spot.players[st.node.player] : null}
          onBack={() => setViewing(null)}
        />
      ) : (
        <NodeView
          key={lineTokens(st).join('-')}
          f={f}
          st={st}
          players={spot.players}
          weights={weights}
          settings={settings}
          autoRiver={null}
          onStep={setSt}
          onRiverReady={() => {}}
          onBack={() => go(st.steps.length - 1)}
        />
      )}
    </div>
  )
}
