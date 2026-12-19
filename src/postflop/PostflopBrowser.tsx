import { useEffect, useMemo, useRef, useState } from 'react'
import { RANKS, SUIT_SYMBOLS, cardStr, makeCard, parseCards } from '../poker/cards'
import { HAND_CLASSES } from '../poker/range'
import { loadSolution } from '../preflop/data'
import { StrategyGrid } from '../preflop/StrategyGrid'
import { Cards } from '../ui/cards'
import { Segmented, Slider } from '../ui/controls'
import { Panel } from '../ui/lesson'
import { flopDecisions, hasEv, loadFlopEv, loadTurnEv, turnDecisions } from './ev'
import type { PfAction, PfDecision, PfFile, PfRiverDeal, RiverInfo } from './format'
import {
  advance,
  classEv,
  comboDetail,
  flopClassName,
  fmtChips,
  followLine,
  gridView,
  lineTokens,
  pfColours,
  pfOrder,
  playerRange,
  type PfState,
} from './game'
import { MORE_SPOTS, PF_SPOTS, describeLoadError, isCustomSpot, isKnownSpot, liveSpots, loadFlop, loadIndex, type PfFlopRecord, type PfIndex } from './load'
import { CustomFlopPanel } from './CustomSolve'
import { PostflopTable } from './PostflopTable'
import { checkSizes, decodeRiverTree, graftRiver, graftSubgame, riverInputs, riverSettings, solvedRiver, subgameInputs, type RiverSettings } from './river'
import { cachedRiver, cancelPrefetches, describeRiverError, prefetchRiver, solveRiver, warmSolver, type RiverProgress } from './riverClient'

// ---------- URL state: #/solver?pf=<spot>&f=<flop>&pl=<line> (shared with the preflop browser's s and l) ----------

function readUrl(): { pf: string; f: string | null; pl: string[] } {
  const q = typeof window === 'undefined' ? '' : (window.location.hash.split('?')[1] ?? '')
  const p = new URLSearchParams(q)
  const pl = p.get('pl')
  return { pf: p.get('pf') ?? PF_SPOTS[0].id, f: p.get('f'), pl: pl ? pl.split('-') : [] }
}

function writeUrl(pf: string, f: string | null, pl: string[]) {
  const p = new URLSearchParams(window.location.hash.split('?')[1] ?? '')
  p.set('pf', pf)
  if (f) p.set('f', f)
  else p.delete('f')
  if (pl.length) p.set('pl', pl.join('-'))
  else p.delete('pl')
  window.history.replaceState(null, '', `#/solver?${p.toString()}`)
}

const STRATA: Record<string, string> = {
  rainbow: 'Rainbow',
  twotone: 'Two-tone',
  monotone: 'Monotone',
  'paired-twotone': 'Paired, two-tone',
  'paired-rainbow': 'Paired, rainbow',
  trips: 'Trips',
}

const pct = (x: number, d = 1) => `${(x * 100).toFixed(d)}%`
const mb = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`

/** A board written with suit symbols, for menus. */
const boardText = (flop: string) =>
  (flop.match(/../g) ?? []).map((c) => c[0] + SUIT_SYMBOLS['cdhs'.indexOf(c[1])]).join(' ')

type Load<T> = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; data: T }

// "Guess first": estimate how often the range takes its most aggressive option before seeing it.
const GUESS_KEY = 'gto-study/solver/guess-first'

function readGuessFirst(): boolean {
  try {
    return localStorage.getItem(GUESS_KEY) === '1'
  } catch {
    return false
  }
}

function saveGuessFirst(on: boolean) {
  try {
    localStorage.setItem(GUESS_KEY, on ? '1' : '0')
  } catch {
    // Storage can be unavailable (private windows); the choice then lasts for the page only.
  }
}

/** Puts EVs loaded onto one decoded copy of a flop onto another copy of the same tree. */
function copyEv(from: PfDecision[], to: PfDecision[]) {
  if (from.length !== to.length) return
  from.forEach((n, i) => {
    if (n.actionEv) to[i].actionEv = n.actionEv
  })
}

/** The turn card of a line, if it has reached the turn. */
const turnCardOf = (st: PfState | null) => {
  const s = st?.steps.find((x) => x.kind === 'card')
  return s?.kind === 'card' ? s.card : null
}

export function PostflopBrowser() {
  const [initial] = useState(readUrl)
  const [spot, setSpot] = useState(isKnownSpot(initial.pf) || isCustomSpot(initial.pf) ? initial.pf : PF_SPOTS[0].id)
  const [index, setIndex] = useState<Load<PfIndex>>({ state: 'loading' })
  const [weights, setWeights] = useState<[number[], number[]] | null>(null)
  const [flop, setFlop] = useState<string | null>(initial.f)
  const [note, setNote] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  // Counts picks, so choosing a flop again (even the same one) starts from the flop.
  const [picks, setPicks] = useState(0)
  const choose = (f: string) => {
    setFlop(f)
    setPicks((n) => n + 1)
  }
  const box = useRef<HTMLDivElement>(null)
  // Every spot solves the same 80 flops, so a chosen flop carries over to the new spot.
  const changeSpot = (id: string, nextFlop: string | null = flop) => {
    if (id === spot && nextFlop === flop) return
    setSpot(id)
    setFlop(nextFlop)
    setIndex({ state: 'loading' })
    setWeights(null)
    setPicks((n) => n + 1)
    writeUrl(id, nextFlop, [])
    box.current?.scrollIntoView({ block: 'start' })
  }

  useEffect(() => {
    let live = true
    loadIndex(spot).then(
      (data) => live && setIndex({ state: 'ready', data }),
      (e) => live && setIndex({ state: 'error', message: describeLoadError(e) }),
    )
    return () => {
      live = false
    }
  }, [spot, retry])

  // Range weights come from the preflop solution's flop entry for this spot's line.
  useEffect(() => {
    if (index.state !== 'ready') return
    const s = index.data.spot
    // A built spot carries its own ranges.
    if (s.weights) {
      setWeights(s.weights)
      return
    }
    let live = true
    loadSolution(s.preflop).then(
      (sol) => {
        const entry = sol.flops?.find((x) => x.line === s.line)
        if (live && entry) setWeights([entry.ranges[s.oop], entry.ranges[s.ip]])
      },
      () => live && setIndex({ state: 'error', message: 'The preflop ranges for this spot could not be loaded.' }),
    )
    return () => {
      live = false
    }
  }, [index])

  // A shared link opens straight on the postflop browser.
  useEffect(() => {
    if (initial.f) box.current?.scrollIntoView({ block: 'start' })
  }, [initial.f])

  const pickTyped = async (text: string) => {
    let cards: number[]
    try {
      cards = parseCards(text)
    } catch {
      setNote('Type three cards, for example "Ah Kd 7c".')
      return
    }
    if (cards.length !== 3 || new Set(cards).size !== 3) {
      setNote('Type three different cards, for example "Ah Kd 7c".')
      return
    }
    await pickCards(cards)
  }

  const pickCards = async (cards: number[]) => {
    const flops = (await import('../../engine/postflop/flops.json')).default as { represents: Record<string, string> }
    const name = flopClassName(cards)
    const solved = flops.represents[name]
    if (!solved) {
      setNote('That flop could not be matched.')
      return
    }
    const typed = cards.map(cardStr).join(' ')
    setNote(
      solved === name
        ? `${typed} is solved: it is the same flop as ${boardText(solved)} with the suits renamed, so the strategy is identical.`
        : `${typed} is not one of the 80 solved flops. Showing the closest solved flop, ${boardText(solved)}, which stands in for it (same board type, nearby ranks). Strategies on the two boards are similar but not identical.`,
    )
    choose(solved)
  }

  return (
    <div ref={box} className="stack" style={{ gap: 14 }}>
      <SpotPicker spot={spot} onChange={changeSpot} />
      {index.state === 'loading' && <p className="muted">Loading the flop library…</p>}
      {index.state === 'error' && (
        <Panel title="Flop library unavailable">
          <p className="bad" style={{ marginTop: 0 }}>
            {index.message}
          </p>
          <button className="btn btn-sm" onClick={() => setRetry(retry + 1)}>
            Try again
          </button>
        </Panel>
      )}
      {index.state === 'ready' && (
        <>
          <FlopPicker
            index={index.data}
            flop={flop}
            onPick={(f) => {
              setNote(null)
              choose(f)
            }}
            onType={pickTyped}
            onCards={pickCards}
          />
          {note && <p className="small">{note}</p>}
          <CustomFlopPanel spot={spot} flop={flop} onOpen={(id, f) => changeSpot(`custom/${id}`, f)} />
          {flop && weights ? (
            <FlopView
              key={`${flop}-${picks}`}
              index={index.data}
              record={index.data.flops.find((x) => x.flop === flop) ?? null}
              weights={weights}
              initialLine={picks === 0 && flop === initial.f ? initial.pl : []}
            />
          ) : flop ? (
            <p className="muted">Loading ranges…</p>
          ) : (
            <p className="muted small">
              Pick a flop to load it. Each flop is a {mb(index.data.flops[0]?.bytes ?? 2.5e6)}-ish download holding every
              flop and turn decision; rivers are solved in your browser when you reach them.
            </p>
          )}
          <LibraryInfo index={index.data} />
        </>
      )}
    </div>
  )
}

function SpotPicker({ spot, onChange }: { spot: string; onChange: (id: string) => void }) {
  const [more, setMore] = useState<typeof MORE_SPOTS>([])
  useEffect(() => {
    let on = true
    void liveSpots().then((m) => on && setMore(m))
    return () => {
      on = false
    }
  }, [])
  // A spot opened from a link shows in the list even before the list of solved spots arrives.
  const listed = more.some((s) => s.id === spot) ? more : [...MORE_SPOTS.filter((s) => s.id === spot), ...more]
  const groups = [...new Set(listed.map((s) => s.group))]
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
      <div className="segmented" role="group" aria-label="Postflop spot" style={{ alignSelf: 'flex-start' }}>
        {PF_SPOTS.map((s) => (
          <button key={s.id} aria-pressed={s.id === spot} onClick={() => onChange(s.id)}>
            {s.label}
          </button>
        ))}
      </div>
      {listed.length > 0 && (
        <select
          aria-label="More spots"
          value={listed.some((s) => s.id === spot) ? spot : ''}
          onChange={(e) => e.target.value && onChange(e.target.value)}
          style={{ width: 'auto', maxWidth: '100%' }}
        >
          <option value="">More spots ({listed.length})…</option>
          {groups.map((g) => (
            <optgroup key={g} label={g}>
              {listed
                .filter((s) => s.group === g)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
            </optgroup>
          ))}
        </select>
      )}
    </div>
  )
}

function FlopPicker({
  index,
  flop,
  onPick,
  onType,
  onCards,
}: {
  index: PfIndex
  flop: string | null
  onPick: (f: string) => void
  onType: (text: string) => void
  onCards: (cards: number[]) => void
}) {
  const [text, setText] = useState('')
  const [chosen, setChosen] = useState<number[]>([])
  const [open, setOpen] = useState(!flop)
  const custom = isCustomSpot(index.spot.id)
  const toggle = (c: number) => {
    const next = chosen.includes(c) ? chosen.filter((x) => x !== c) : chosen.length < 3 ? [...chosen, c] : chosen
    setChosen(next)
    if (next.length === 3) {
      onCards(next)
      setOpen(false)
    }
  }
  const groups = useMemo(() => {
    const m = new Map<string, PfFlopRecord[]>()
    for (const f of index.flops) m.set(f.stratum, [...(m.get(f.stratum) ?? []), f])
    return [...m.entries()]
  }, [index])
  return (
    <Panel title={index.spot.label} tag={<span className="tag">{index.flops.length} solved flops</span>}>
      <div className="btn-row" style={{ gap: 10 }}>
        <label className="btn-row small">
          <span className="muted">Flop</span>
          <select
            className="field"
            aria-label="Solved flop"
            value={flop ?? ''}
            onChange={(e) => e.target.value && onPick(e.target.value)}
            style={{ minWidth: 150 }}
          >
            <option value="">Choose a flop…</option>
            {groups.map(([stratum, list]) => (
              <optgroup key={stratum} label={STRATA[stratum] ?? 'Solved on request'}>
                {list.map((f) => (
                  <option key={f.flop} value={f.flop}>
                    {boardText(f.flop)}
                    {hasEv(f) ? ' · EV' : ''}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        {custom ? (
          <span className="muted small">Solved on request with your sizes. Pick a library spot above to go back.</span>
        ) : (
          <>
        <button
          className="btn btn-sm"
          onClick={() => onPick(index.flops[Math.floor(Math.random() * index.flops.length)].flop)}
        >
          Random flop
        </button>
        <form
          className="btn-row small"
          onSubmit={(e) => {
            e.preventDefault()
            onType(text)
          }}
        >
          <input
            className="field"
            aria-label="Any flop"
            placeholder="Any flop, e.g. Ah Kd 7c"
            value={text}
            onChange={(e) => setText(e.target.value)}
            style={{ width: 170 }}
          />
          <button className="btn btn-sm" type="submit">
            Find
          </button>
        </form>
        <button className="btn btn-sm" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Hide cards' : 'Pick the cards'}
        </button>
          </>
        )}
      </div>
      {open && !custom && (
        <div style={{ marginTop: 12 }}>
          <div className="btn-row small" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
            <span className="muted">
              {chosen.length === 0
                ? 'Tap three cards for the flop.'
                : chosen.length < 3
                  ? `Picked ${chosen.map(cardStr).join(' ')} · ${3 - chosen.length} more`
                  : `Flop ${chosen.map(cardStr).join(' ')}`}
            </span>
            {chosen.length > 0 && (
              <button className="btn btn-sm btn-ghost" onClick={() => setChosen([])}>
                Clear
              </button>
            )}
          </div>
          <div className="turn-picker flop-picker" role="group" aria-label="Flop cards">
            {[3, 2, 1, 0].map((suit) =>
              [12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0].map((rank) => {
                const c = makeCard(rank, suit)
                const on = chosen.includes(c)
                return (
                  <button
                    key={c}
                    className={`turn-card suit-${suit}${on ? ' on' : ''}`}
                    aria-pressed={on}
                    onClick={() => toggle(c)}
                    aria-label={cardStr(c)}
                  >
                    {RANKS[rank]}
                    <span>{SUIT_SYMBOLS[suit]}</span>
                  </button>
                )
              }),
            )}
          </div>
        </div>
      )}
    </Panel>
  )
}

function FlopView({
  index,
  record,
  weights,
  initialLine,
}: {
  index: PfIndex
  record: PfFlopRecord | null
  weights: [number[], number[]]
  initialLine: string[]
}) {
  const [file, setFile] = useState<Load<PfFile>>({ state: 'loading' })
  const [st, setStRaw] = useState<PfState | null>(null)
  const [retry, setRetry] = useState(0)
  const spot = index.spot
  const players: [string, string] = [spot.oop, spot.ip]
  // A player whose range is shown instead of the strategy at this point.
  const [viewing, setViewing] = useState<0 | 1 | null>(null)
  // A turn re-solved in the browser with the user's own sizes, spliced into the tree.
  const [custom, setCustom] = useState<CustomTurn | null>(null)
  const setSt = (next: PfState | null) => {
    setStRaw(next)
    setViewing(null)
  }

  useEffect(() => {
    if (!record) return
    let live = true
    loadFlop(spot.id, record.file).then(
      (f) => {
        if (!live) return
        setFile({ state: 'ready', data: f })
        setSt(followLine(f, initialLine))
      },
      (e) => live && setFile({ state: 'error', message: describeLoadError(e) }),
    )
    return () => {
      live = false
    }
    // The initial line is only applied on first load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spot.id, record, retry])

  useEffect(() => {
    if (st && record) writeUrl(spot.id, record.flop, lineTokens(st))
  }, [st, record, spot.id])

  // Rivers are solved in the browser: load the solver once a hand reaches the turn.
  const street = st?.street
  useEffect(() => {
    if (street === 'turn' || street === 'river') warmSolver()
  }, [street])

  // Guess first: the guesses made at each point of the line (by line), which reveal that point.
  const [guessFirst, setGuessFirst] = useState(readGuessFirst)
  const [guesses, setGuesses] = useState<Map<string, number>>(() => new Map())
  const [gridMode, setGridMode] = useState<GridMode>('strategy')

  // Per-hand EVs, for flops whose library record has them: the flop decisions load with the flop,
  // each turn's when that turn card is dealt. Loading never blocks the view, and a failure only
  // means no EVs are shown. `evVersion` re-renders once a chunk has landed on the tree.
  const [evVersion, setEvVersion] = useState(0)
  const evSpot = record && hasEv(record) ? spot.id : null
  const evFlop = record?.flop ?? null
  const loaded = file.state === 'ready' ? file.data : null
  useEffect(() => {
    if (!evSpot || !evFlop || !loaded) return
    let live = true
    loadFlopEv(evSpot, evFlop).then(
      (g) => {
        // The flop cache may have decoded the file again; the EVs belong on the copy shown here.
        if (g !== loaded) copyEv(flopDecisions(g), flopDecisions(loaded))
        if (live) setEvVersion((v) => v + 1)
      },
      () => {},
    )
    return () => {
      live = false
    }
  }, [evSpot, evFlop, loaded])
  const turnCard = turnCardOf(st)
  useEffect(() => {
    if (!evSpot || !evFlop || !loaded || turnCard === null) return
    let live = true
    loadTurnEv(evSpot, evFlop, turnCard).then(
      (g) => {
        if (g !== loaded) copyEv(turnDecisions(g, turnCard), turnDecisions(loaded, turnCard))
        if (live) setEvVersion((v) => v + 1)
      },
      () => {},
    )
    return () => {
      live = false
    }
  }, [evSpot, evFlop, loaded, turnCard])

  if (!record) return <p className="bad">This flop is not in the library.</p>
  if (file.state === 'loading')
    return (
      <p className="muted">
        Loading {boardText(record.flop)} ({mb(record.bytes)})…
      </p>
    )
  if (file.state === 'error')
    return (
      <Panel title="Could not load this flop">
        <p className="bad" style={{ marginTop: 0 }}>
          {file.message}
        </p>
        <button className="btn btn-sm" onClick={() => setRetry(retry + 1)}>
          Try again
        </button>
      </Panel>
    )
  if (!st) return null
  const f = custom?.file ?? file.data
  const inCustom = !!custom && custom.line.every((t, i) => lineTokens(st)[i] === t)
  const settings = inCustom ? custom!.settings : riverSettings(index)
  const atTurnStart = st.street === 'turn' && st.node.tag === 0 && st.steps[st.steps.length - 1]?.kind === 'card'
  // A shared link whose line continues past a river deal: that river has to be solved first.
  let pendingRiver: number | null = null
  if (st.node.tag === 2 && initialLine.length > st.steps.length && lineTokens(st).every((t, i) => t === initialLine[i])) {
    try {
      pendingRiver = parseCards(initialLine[st.steps.length])[0] ?? null
    } catch {
      pendingRiver = null
    }
  }
  const go = (n: number) => {
    // Replay the first n steps.
    setSt(followLine(f, lineTokens(st).slice(0, n)))
  }
  const lineKey = lineTokens(st).join('-')
  const guessed = guesses.get(lineKey)
  const hideFreq = guessFirst && st.node.tag === 0 && guessed === undefined

  return (
    <div className="stack" style={{ gap: 12 }} data-testid="pf-view">
      <TreeHeader
        f={f}
        st={st}
        players={players}
        weights={weights}
        viewing={viewing}
        onViewing={setViewing}
        onStep={setSt}
        go={go}
        hideFreq={hideFreq}
        info={
          inCustom
            ? `Turn solved in your browser with your sizes: ${custom!.info.exploitabilityPctPot.toFixed(2)}% of the pot after ${custom!.info.iterations} iterations, ${(custom!.info.ms / 1000).toFixed(1)} s`
            : `Solved to ${record.exploitabilityPctPot.toFixed(2)}% of the pot in ${record.iterations} iterations`
        }
      />

      {inCustom && (
        <p className="small" style={{ margin: 0 }}>
          <span className="tag tag-warn">Your sizes</span> From the turn: bets {custom!.settings.turnBet}, raises {custom!.settings.turnRaise};
          river bets {custom!.settings.bet}, raises {custom!.settings.raise}.{' '}
          <button
            className="btn btn-ghost btn-sm"
            onClick={() => {
              setCustom(null)
              setSt(followLine(file.data, custom!.line))
            }}
          >
            Back to the library sizes
          </button>
        </p>
      )}
      {atTurnStart && (
        <CustomTurnPanel
          key={`custom-${lineTokens(st).join('-')}`}
          f={file.data}
          st={followLine(file.data, lineTokens(st))}
          weights={weights}
          base={riverSettings(index)}
          current={inCustom ? custom!.settings : null}
          onSolved={(c) => {
            setCustom(c)
            setSt(followLine(c.file, c.line))
          }}
        />
      )}
      <label className="btn-row small" style={{ cursor: 'pointer', gap: 6 }}>
        <input
          type="checkbox"
          checked={guessFirst}
          onChange={(e) => {
            setGuessFirst(e.target.checked)
            saveGuessFirst(e.target.checked)
          }}
        />
        <span>Guess first</span>
        <span className="muted">· estimate how often the player bets or raises before the strategy is shown</span>
      </label>
      {viewing !== null && !(st.node.tag === 0 && st.node.player === viewing) ? (
        <PfRangeView
          f={f}
          st={st}
          p={viewing}
          name={players[viewing]}
          weights={weights[viewing]}
          actor={st.node.tag === 0 ? players[st.node.player] : null}
          onBack={() => setViewing(null)}
        />
      ) : (
      <NodeView
        key={lineTokens(st).join('-')}
        f={f}
        st={st}
        players={players}
        weights={weights}
        settings={settings}
        guess={guessFirst ? { value: guessed, onGuess: (v) => setGuesses(new Map(guesses).set(lineKey, v)) } : undefined}
        gridMode={gridMode}
        onGridMode={setGridMode}
        evVersion={evVersion}
        autoRiver={pendingRiver}
        onStep={setSt}
        onRiverReady={() => {
          // A shared link that goes into a river: once that river is solved, follow the rest of the line.
          if (pendingRiver !== null) setSt(followLine(f, initialLine))
        }}
        onBack={() => go(st.steps.length - 1)}
      />
      )}
    </div>
  )
}

/**
 * The table, the actor's buttons, pot and stacks, and the line of play so far. Shared by the
 * library browser and the spot builder. Steps before `minSteps` (a custom spot's preset turn and
 * river cards) are not shown and cannot be stepped back past.
 */
export function TreeHeader({
  f,
  st,
  players,
  weights,
  viewing,
  onViewing,
  onStep,
  go,
  info,
  minSteps = 0,
  hideFreq = false,
}: {
  f: PfFile
  st: PfState
  players: [string, string]
  weights: [number[], number[]]
  viewing: 0 | 1 | null
  onViewing: (p: 0 | 1 | null) => void
  onStep: (s: PfState) => void
  go: (n: number) => void
  /** How the current tree was solved (river solves describe themselves). */
  info: string
  minSteps?: number
  /** Leave the frequencies off the action buttons (while a guess is pending). */
  hideFreq?: boolean
}) {
  const [bottom, setBottom] = useState(players[0])
  const streetName = (i: number) => (st.steps.slice(0, i).some((x) => x.kind === 'card') ? 'River' : 'Turn')
  const startName = minSteps === 0 ? 'Flop' : streetName(minSteps - 1)
  return (
    <>
      <PostflopTable
        st={st}
        players={players}
        bottom={bottom}
        viewing={viewing}
        onSeat={(p) => onViewing(st.node.tag === 0 && st.node.player === p ? null : viewing === p ? null : p)}
      />
      <TableActions f={f} st={st} players={players} weights={weights} onStep={onStep} hideFreq={hideFreq} />
      <div className="btn-row small muted" style={{ justifyContent: 'center' }}>
        <span>Tap a seat to see that player’s range. Seat at the bottom:</span>
        <select className="field" style={{ width: 80 }} value={bottom} onChange={(e) => setBottom(e.target.value)} aria-label="Seat at the bottom">
          {players.map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
      </div>
      <div className="pf-board">
        <div className="small">
          <div>
            Pot <b>{fmtChips(st.pot + st.invested[0] + st.invested[1])}</b>
            {st.invested[0] + st.invested[1] > 0 ? (
              <span className="muted"> ({fmtChips(st.pot)} at the start of the {st.street})</span>
            ) : null}
          </div>
          <div className="muted">
            Behind: {players[0]} {fmtChips(st.stacks[0])} · {players[1]} {fmtChips(st.stacks[1])}
          </div>
          <div className="faint">
            {st.street === 'river' && st.river
              ? `River solved in your browser: ${st.river.exploitabilityPctPot.toFixed(2)}% of the pot after ${st.river.iterations} iterations, ${Math.round(st.river.ms)} ms`
              : info}
          </div>
        </div>
      </div>

      <div className="line-bar" aria-label="Action so far">
        <button className={`line-step${st.steps.length === minSteps ? ' current' : ''}`} onClick={() => go(minSteps)}>
          {startName}
          {minSteps > 0 && st.steps[minSteps - 1]?.kind === 'card' ? (
            <>
              {' '}
              {RANKS[(st.steps[minSteps - 1] as { card: number }).card >> 2]}
              {SUIT_SYMBOLS[(st.steps[minSteps - 1] as { card: number }).card & 3]}
            </>
          ) : null}
        </button>
        {st.steps.map((s, i) =>
          i < minSteps ? null : s.kind === 'card' ? (
            <button key={i} className={`line-step${i === st.steps.length - 1 ? ' current' : ''}`} onClick={() => go(i + 1)}>
              <b>{streetName(i)}</b> {RANKS[s.card >> 2]}
              {SUIT_SYMBOLS[s.card & 3]}
            </button>
          ) : (
            <button
              key={i}
              className={`line-step${s.action.kind === 'fold' ? ' fold' : ''}${i === st.steps.length - 1 ? ' current' : ''}`}
              onClick={() => go(i + 1)}
            >
              <b>{players[s.player]}</b> {s.label}
            </button>
          ),
        )}
      </div>
    </>
  )
}

/** The actor's options as buttons under the table, with how often the range takes each. */
function TableActions({
  f,
  st,
  players,
  weights,
  onStep,
  hideFreq,
}: {
  f: PfFile
  st: PfState
  players: [string, string]
  weights: [number[], number[]]
  onStep: (s: PfState) => void
  hideFreq: boolean
}) {
  const node = st.node
  const g = useMemo(() => (node.tag === 0 ? gridView(f, st, weights[node.player]) : null), [f, st, node, weights])
  if (node.tag !== 0 || !g) return null
  const colours = pfColours(node.actions)
  return (
    <div className="table-actions" aria-label={`${players[node.player]}'s actions`}>
      {node.actions.map((_, i) => {
        const next = advance(f, st, { action: i })
        const step = next?.steps[next.steps.length - 1]
        const label = step?.kind === 'action' ? step.label : node.actions[i].kind
        return (
          <button
            key={i}
            className="btn btn-sm"
            style={{ borderColor: colours[i] }}
            disabled={!next}
            onClick={() => next && onStep(next)}
          >
            {players[node.player]} {label.toLowerCase()}
            {hideFreq ? '' : ` · ${pct(g.totals[i], 0)}`}
          </button>
        )
      })}
    </div>
  )
}

/** One player's range at this point, by hand class. */
export function PfRangeView({
  f,
  st,
  p,
  name,
  weights,
  actor,
  onBack,
}: {
  f: PfFile
  st: PfState
  p: 0 | 1
  name: string
  weights: number[]
  actor: string | null
  onBack: () => void
}) {
  const r = useMemo(() => playerRange(f, st, weights, p), [f, st, weights, p])
  const ones = useMemo(() => r.reach.map(() => [1]), [r])
  const [hover, setHover] = useState<number | null>(null)
  return (
    <div className="solver-layout">
      <div className="stack" style={{ gap: 10 }}>
        <div>
          <strong>{name}’s range</strong> on the {st.street} · {r.combos.toFixed(0)} combos
        </div>
        <StrategyGrid strategy={ones} colours={['var(--info)']} order={[0]} reach={r.reach} rangeHeight onHover={setHover} label={`${name} range`} />
      </div>
      <div className="stack" style={{ gap: 12 }}>
        <Panel title={`${name}’s range`} tag={<span className="tag">Viewing</span>}>
          <p style={{ marginTop: 0 }}>
            The hands {name} can hold here, given the preflop range and {name}’s own actions so far. Each cell fills by how
            much of that hand is left (hands that use a board card are out).
          </p>
          <p className="small" style={{ minHeight: '1.5em' }}>
            {hover === null ? (
              <span className="muted">Hover over or tap a hand for its weight.</span>
            ) : (
              <>
                <code>{HAND_CLASSES[hover].name}</code>: {pct(r.reach[hover], 0)} of its combos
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

export function NodeView({
  f,
  st,
  players,
  weights,
  settings,
  autoRiver,
  onStep,
  onRiverReady,
  onBack,
  guess,
  gridMode = 'strategy',
  onGridMode,
  evVersion = 0,
}: {
  f: PfFile
  st: PfState
  players: string[]
  weights: [number[], number[]]
  settings: RiverSettings
  autoRiver: number | null
  onStep: (s: PfState) => void
  onRiverReady: () => void
  onBack: () => void
  /** Guess first is on: the guess made here, if any (the strategy stays hidden until there is one). */
  guess?: { value: number | undefined; onGuess: (v: number) => void }
  /** Colour the grid by strategy or, where the node has EVs, by each hand's EV. */
  gridMode?: GridMode
  onGridMode?: (m: GridMode) => void
  /** Bumped when EVs arrive on the tree, which is changed in place. */
  evVersion?: number
}) {
  const node = st.node
  const [selected, setSelected] = useState<number | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const [only, setOnly] = useState<number | null>(null)
  const grid = useMemo(() => (node.tag === 0 ? gridView(f, st, weights[node.player]) : null), [f, st, node, weights])
  const evs = useMemo(
    () => (node.tag === 0 ? classEv(f, st, weights[node.player]) : null),
    // evVersion: the EVs are attached to the node in place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [f, st, node, weights, evVersion],
  )

  if (node.tag === 3) {
    const last = st.steps[st.steps.length - 1]
    const folded = last?.kind === 'action' && last.action.kind === 'fold'
    const folder = last?.kind === 'action' ? players[last.player] : '?'
    const winner = last?.kind === 'action' ? players[1 - last.player] : '?'
    return (
      <Panel title="Hand over">
        <p style={{ marginTop: 0 }}>
          {folded
            ? `${folder} folds and ${winner} wins the pot.`
            : `Showdown: the best hand wins the ${fmtChips(st.pot + st.invested[0] + st.invested[1])} pot.`}
        </p>
        <button className="btn btn-sm" onClick={onBack}>
          ← Back
        </button>
      </Panel>
    )
  }
  if (node.tag === 2) {
    return (
      <RiverPicker
        key={`${lineTokens(st).join('-')}|${settings.turnBet ?? ''}|${settings.bet}|${settings.raise}`}
        f={f}
        st={st}
        node={node}
        weights={weights}
        settings={settings}
        auto={autoRiver}
        onSolved={(card) => {
          if (autoRiver !== null) {
            onRiverReady()
            return
          }
          const next = advance(f, st, { card })
          if (next) onStep(next)
        }}
        onBack={onBack}
      />
    )
  }
  if (node.tag === 1) {
    const board = new Set(st.board)
    return (
      <Panel title="Choose the turn card">
        <div className="turn-picker" role="group" aria-label="Turn card">
          {[3, 2, 1, 0].map((suit) =>
            [12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0].map((rank) => {
              const c = makeCard(rank, suit)
              const ok = !board.has(c) && node.cards.includes(c)
              return (
                <button
                  key={c}
                  className={`turn-card suit-${suit}`}
                  disabled={!ok}
                  onClick={() => {
                    const next = advance(f, st, { card: c })
                    if (next) onStep(next)
                  }}
                  aria-label={cardStr(c)}
                >
                  {RANKS[rank]}
                  <span>{SUIT_SYMBOLS[suit]}</span>
                </button>
              )
            }),
          )}
        </div>
      </Panel>
    )
  }

  const colours = pfColours(node.actions)
  const order = pfOrder(node.actions)
  const g = grid!
  const detail = hover ?? selected
  const p = node.player
  const toCall = st.invested[1 - p] - st.invested[p]
  // The same labels as the line bar.
  const labels = node.actions.map((a, i) => {
    const next = advance(f, st, { action: i })
    const step = next?.steps[next.steps.length - 1]
    return step?.kind === 'action' ? step.label : a.kind
  })

  const hidden = !!guess && guess.value === undefined
  const potNow = st.pot + st.invested[0] + st.invested[1]
  const evView = !hidden && gridMode === 'ev' && evs ? evGrid(evs, potNow) : null
  const heading = (
    <div>
      <strong>{players[p]}</strong> to act on the {st.street}
      {toCall > 0 ? ` · ${fmtChips(toCall)} to call` : ''}
      <span className="muted small"> · {g.combos.toFixed(0)} combos in range</span>
    </div>
  )
  const aggr = aggressiveGroup(node.actions, players[p], toCall > 0)
  const share = aggr.actions.reduce((sum, i) => sum + g.totals[i], 0)

  return (
    <div className="solver-layout">
      <div className="stack" style={{ gap: 10 }}>
        {evs && onGridMode && !hidden ? (
          <div className="btn-row" style={{ justifyContent: 'space-between' }}>
            {heading}
            <Segmented<GridMode>
              label="Colour the grid by"
              value={gridMode}
              onChange={onGridMode}
              options={[
                { value: 'strategy', label: 'Strategy' },
                { value: 'ev', label: 'EV' },
              ]}
            />
          </div>
        ) : (
          heading
        )}
        {hidden ? (
          <StrategyGrid
            strategy={g.reach.map(() => [1])}
            colours={['var(--info)']}
            order={[0]}
            reach={g.reach}
            rangeHeight
            label={`${players[p]} range`}
          />
        ) : evView ? (
          <>
            <StrategyGrid
              strategy={evView.strategy}
              colours={EV_COLOURS}
              order={EV_ORDER}
              reach={g.reach}
              rangeHeight
              selected={selected}
              onSelect={(i) => setSelected(i === selected ? null : i)}
              onHover={setHover}
              label={`${players[p]} EV by hand`}
            />
            <EvLegend labels={evView.labels} value={detail !== null ? evs![detail] : null} name={detail !== null ? HAND_CLASSES[detail].name : null} />
          </>
        ) : (
          <StrategyGrid
            strategy={g.strategy}
            colours={colours}
            order={order}
            reach={g.reach}
            rangeHeight
            only={only}
            selected={selected}
            onSelect={(i) => setSelected(i === selected ? null : i)}
            onHover={setHover}
            label={`${players[p]} strategy`}
          />
        )}
      </div>
      {hidden ? (
        <div className="stack" style={{ gap: 12 }}>
          <GuessPanel question={aggr.question} onGuess={guess.onGuess} />
        </div>
      ) : (
      <div className="stack" style={{ gap: 12 }}>
        {guess?.value !== undefined && <GuessResult guess={guess.value} actual={share} verb={aggr.verb} />}
        <Panel title="Actions" tag={<span className="tag">{players[p]}</span>}>
          <div className="stack" style={{ gap: 6 }}>
            {node.actions.map((_, i) => (
              <div key={i} className={`act-row${only === i ? ' on' : ''}`}>
                <button className="act-filter" onClick={() => setOnly(only === i ? null : i)} title="Highlight the hands that take this action">
                  <span className="swatch" style={{ background: colours[i] }} />
                  <span>{labels[i]}</span>
                  <span className="num muted">{pct(g.totals[i])}</span>
                  <span className="num faint small">{(g.totals[i] * g.combos).toFixed(0)} combos</span>
                </button>
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    const next = advance(f, st, { action: i })
                    if (next) onStep(next)
                  }}
                >
                  Play →
                </button>
              </div>
            ))}
          </div>
          <div className="bar-split" style={{ marginTop: 12 }} aria-hidden>
            {order.map((i) =>
              g.totals[i] > 0.004 ? (
                <div key={i} style={{ flexGrow: g.totals[i], flexBasis: 0, background: colours[i] }}>
                  {g.totals[i] > 0.09 ? pct(g.totals[i], 0) : ''}
                </div>
              ) : null,
            )}
          </div>
        </Panel>
        <ComboPanel f={f} st={st} weights={weights[p]} cls={detail} colours={colours} labels={labels} />
      </div>
      )}
    </div>
  )
}

type GridMode = 'strategy' | 'ev'

/**
 * The option group a guess is about: every bet or raise size together (all-in included), or
 * calling when the player can only call or fold.
 */
function aggressiveGroup(actions: readonly PfAction[], player: string, facingBet: boolean) {
  let idx = actions.map((a, i) => ({ a, i })).filter((x) => x.a.kind === 'bet' || x.a.kind === 'raise' || x.a.kind === 'allin')
  let verb: string
  if (!idx.length) {
    idx = actions.map((a, i) => ({ a, i })).filter((x) => x.a.kind === 'call' || x.a.kind === 'check')
    verb = facingBet ? 'call' : 'check'
  } else if (idx.every((x) => x.a.kind === 'allin')) verb = 'go all-in'
  else verb = facingBet ? 'raise' : 'bet'
  const many = idx.length > 1
  return {
    actions: idx.map((x) => x.i),
    verb,
    question: `How often does ${player} ${verb} here${many ? ' (any size)' : ''}?`,
  }
}

/** "bet" → "bets", "go all-in" → "goes all-in". */
const thirdPerson = (verb: string) => (verb.startsWith('go ') ? `goes ${verb.slice(3)}` : `${verb}s`)

function GuessPanel({ question, onGuess }: { question: string; onGuess: (v: number) => void }) {
  const [value, setValue] = useState(50)
  return (
    <Panel title="Guess first" tag={<span className="tag">Strategy hidden</span>}>
      <p style={{ marginTop: 0 }}>{question}</p>
      <Slider label="Your estimate" value={value} min={0} max={100} format={(v) => `${v}%`} onChange={setValue} />
      <div className="btn-row" style={{ marginTop: 10 }}>
        <button className="btn btn-primary btn-sm" onClick={() => onGuess(value)}>
          Reveal
        </button>
      </div>
      <p className="muted small" style={{ marginBottom: 0 }}>
        Think about who has the stronger range on this board, and how many strong hands and draws each side holds.
      </p>
    </Panel>
  )
}

function GuessResult({ guess, actual, verb }: { guess: number; actual: number; verb: string }) {
  const real = Math.round(actual * 100)
  const off = guess - real
  const ok = Math.abs(off) <= 10
  return (
    <div className={`q-feedback ${ok ? 'ok' : 'no'}`} role="status" style={{ marginTop: 0 }}>
      <div className={`q-verdict ${ok ? 'good' : 'bad'}`}>{Math.abs(off) <= 5 ? 'Right' : ok ? 'Close' : 'Not quite'}</div>
      <p style={{ margin: '4px 0 0' }}>
        You said {guess}%, the range {thirdPerson(verb)} {real}%
        {off === 0 ? ': spot on.' : `: ${Math.abs(off)} point${Math.abs(off) === 1 ? '' : 's'} ${off > 0 ? 'high' : 'low'}.`}
      </p>
    </div>
  )
}

// EV view: each hand class coloured by its EV as a share of the pot at this decision.
const EV_STEPS = [0, 0.25, 0.5, 0.75, 1, 1.5]
const EV_COLOURS = [
  'color-mix(in srgb, var(--bad) 75%, var(--surface-2))',
  ...[22, 38, 54, 70, 85, 100].map((x) => `color-mix(in srgb, var(--good) ${x}%, var(--surface-2))`),
]
const EV_ORDER = EV_COLOURS.map((_, i) => i)

function evGrid(evs: number[], pot: number) {
  const edges = EV_STEPS.map((x) => x * pot)
  const bucket = (v: number) => {
    let b = 0
    while (b < edges.length && v >= edges[b]) b++
    return b
  }
  const bb = (chips: number) => fmtChips(chips).replace('bb', '')
  const labels = EV_COLOURS.map((_, b) =>
    b === 0 ? 'below 0' : b === edges.length ? `${bb(edges[b - 1])}+` : `${bb(edges[b - 1])}–${bb(edges[b])}`,
  )
  return {
    strategy: evs.map((v) => EV_COLOURS.map((_, b) => (!Number.isNaN(v) && bucket(v) === b ? 1 : 0))),
    labels,
  }
}

function EvLegend({ labels, value, name }: { labels: string[]; value: number | null; name: string | null }) {
  return (
    <div className="small">
      <div className="ev-legend" aria-label="EV colours, in big blinds">
        {labels.map((l, i) => (
          <span key={i}>
            <span className="swatch" style={{ background: EV_COLOURS[i] }} /> {l}
          </span>
        ))}
        <span className="muted">bb</span>
      </div>
      <div className="muted" style={{ minHeight: '1.5em' }}>
        {name && value !== null && !Number.isNaN(value)
          ? `${name}: ${evText(value)} on average, playing its strategy here`
          : 'Each hand’s EV if it plays the strategy: chips won from this decision on, minus chips put in from here.'}
      </div>
    </div>
  )
}

const evText = (chips: number) => `${chips >= 0 ? '+' : '−'}${fmtChips(Math.abs(chips))}`

interface CustomTurn {
  file: PfFile
  /** Line from the flop to the turn card where the custom solve starts. */
  line: string[]
  settings: RiverSettings
  info: RiverInfo
}

/** Re-solves the turn (and later rivers) from this point with the user's own bet sizes, in the browser. */
function CustomTurnPanel({
  f,
  st,
  weights,
  base,
  current,
  onSolved,
}: {
  f: PfFile
  st: PfState
  weights: [number[], number[]]
  base: RiverSettings
  current: RiverSettings | null
  onSolved: (c: CustomTurn) => void
}) {
  const [open, setOpen] = useState(false)
  const [sizes, setSizes] = useState({
    turnBet: current?.turnBet ?? '50%, 100%',
    turnRaise: current?.turnRaise ?? '3x',
    bet: current?.bet ?? base.bet,
    raise: current?.raise ?? base.raise,
  })
  const [busy, setBusy] = useState<RiverProgress | 'starting' | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Leaving this turn stops its solve.
  const stop = useRef<AbortController | null>(null)
  useEffect(() => () => stop.current?.abort(), [])
  const problems = [
    checkSizes(sizes.turnBet, false),
    checkSizes(sizes.turnRaise, true),
    checkSizes(sizes.bet, false),
    checkSizes(sizes.raise, true),
  ].filter(Boolean)
  const allIn = Math.min(st.stacks[0], st.stacks[1]) <= 0

  if (allIn) return null
  if (!open)
    return (
      <div className="btn-row">
        <button className="btn btn-sm" onClick={() => setOpen(true)}>
          {current ? 'Change your sizes for this turn' : 'Re-solve this turn with your own bet sizes'}
        </button>
      </div>
    )

  const solve = () => {
    setError(null)
    setBusy('starting')
    const settings: RiverSettings = { ...base, ...sizes, targetPctPot: 0.5, maxIterations: 400 }
    stop.current = new AbortController()
    solveRiver(subgameInputs(f, st, weights), settings, (p) => setBusy(p), stop.current.signal)
      .then((r) => {
        const root = decodeRiverTree(r.tree, r.hands, f)
        const line = lineTokens(st)
        setBusy(null)
        setOpen(false)
        onSolved({ file: graftSubgame(f, line, root), line, settings, info: r.info })
      })
      .catch((e) => {
        setBusy(null)
        setError(describeRiverError(e).replace('The river could not', 'The turn could not'))
      })
  }

  const field = (key: keyof typeof sizes, label: string) => (
    <label className="stack small" style={{ gap: 2 }}>
      <span className="muted">{label}</span>
      <input
        className="field"
        style={{ width: 130 }}
        value={sizes[key]}
        disabled={!!busy}
        onChange={(e) => setSizes({ ...sizes, [key]: e.target.value })}
      />
    </label>
  )

  return (
    <Panel title="Your own bet sizes from this turn" tag={<span className="tag">Solved in your browser</span>}>
      <p className="muted small" style={{ marginTop: 0 }}>
        Both players keep the ranges they reach this turn with. The turn is solved again with your sizes to 0.5% of the pot,
        usually in a few seconds (longer on a phone or with more sizes); rivers after it are solved with your river sizes when you pick them. Sizes are % of the pot,
        raises can also be "3x"; "a" is all-in.
      </p>
      <div className="btn-row" style={{ alignItems: 'flex-end', gap: 10 }}>
        {field('turnBet', 'Turn bets')}
        {field('turnRaise', 'Turn raises')}
        {field('bet', 'River bets')}
        {field('raise', 'River raises')}
      </div>
      {problems.length > 0 && <p className="bad small">{problems[0]}</p>}
      <div className="btn-row" style={{ marginTop: 10 }}>
        <button className="btn btn-primary btn-sm" disabled={!!busy || problems.length > 0} onClick={solve}>
          Solve
        </button>
        <button className="btn btn-ghost btn-sm" disabled={!!busy} onClick={() => setOpen(false)}>
          Cancel
        </button>
        {busy && (
          <span className="small" role="status">
            Solving…
            {busy !== 'starting' ? ` ${busy.iterations} iterations, ${busy.exploitabilityPctPot.toFixed(2)}% of the pot, ${(busy.ms / 1000).toFixed(1)} s` : ''}
          </span>
        )}
      </div>
      {error && <p className="bad small">{error}</p>}
    </Panel>
  )
}

function RiverPicker({
  f,
  st,
  node,
  weights,
  settings,
  auto,
  onSolved,
  onBack,
}: {
  f: PfFile
  st: PfState
  node: PfRiverDeal
  weights: [number[], number[]]
  settings: RiverSettings
  auto: number | null
  onSolved: (card: number) => void
  onBack: () => void
}) {
  const [busy, setBusy] = useState<{ card: number; progress: RiverProgress | null } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const board = new Set(st.board)
  const allIn = Math.min(st.stacks[0], st.stacks[1]) <= 0
  // How much of each range reaches this point (before the river card removes a few combos).
  const combos = useMemo(() => {
    const w = riverInputs(f, st, weights, -1)
    return [w.oop, w.ip].map((r) => r.reduce((a, b) => a + b, 0))
  }, [f, st, weights])
  const thin = combos.findIndex((c) => c < 1)

  const pick = (card: number) => {
    if (busy) return
    setError(null)
    // A river that is ready opens in a fresh task, after the browser has finished the click: on a
    // slow phone that shows it about a third sooner than rendering inside the click.
    const open = (graft?: () => void) =>
      setTimeout(() => {
        graft?.()
        onSolved(card)
      }, 0)
    if (solvedRiver(node, card)) return open()
    // Nobody has chips left: the river is just dealt and the hand goes to showdown.
    if (allIn) return open(() => graftRiver(node, card, { tag: 3 }, null))
    const inputs = riverInputs(f, st, weights, card)
    // Usually solved already in the background (see below), so there is nothing to wait for.
    const ready = cachedRiver(inputs, settings)
    if (ready) return open(() => graftRiver(node, card, decodeRiverTree(ready.tree, ready.hands, f), ready.info))
    setBusy({ card, progress: null })
    solveRiver(inputs, settings, (progress) => setBusy({ card, progress }))
      .then((r) => {
        graftRiver(node, card, decodeRiverTree(r.tree, r.hands, f), r.info)
        setBusy(null)
        onSolved(card)
      })
      .catch((e) => {
        setBusy(null)
        setError(describeRiverError(e))
      })
  }

  // While the player looks at the cards, solve every river in the background (a few ms each), so
  // the one they pick is ready. Unstarted ones are dropped when the picker closes.
  useEffect(() => {
    warmSolver()
    if (allIn) return
    for (let c = 51; c >= 0; c--)
      if (!board.has(c) && !solvedRiver(node, c)) prefetchRiver(riverInputs(f, st, weights, c), settings, { group: 'browser-rivers' })
    return () => cancelPrefetches('browser-rivers')
    // The picker is mounted per river deal; these do not change while it is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // A shared link into a river solves that card straight away.
  const started = useRef(false)
  useEffect(() => {
    if (auto !== null && !started.current) {
      started.current = true
      pick(auto)
    }
    // pick only depends on props that are fixed for this mounted picker.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto])

  return (
    <Panel title="Choose the river card" tag={<span className="tag">Solved in your browser</span>}>
      <p className="muted small" style={{ marginTop: 0 }}>
        {allIn
          ? 'Both players are all-in, so the river is simply dealt.'
          : `Pick a river and it is solved here, from both players’ ranges at this point, to ${settings.targetPctPot}% of the pot (river bets ${settings.bet}, raises ${settings.raise}). It usually takes well under a second.`}
      </p>
      {thin >= 0 && !allIn && (
        <p className="small warn" style={{ marginTop: 0 }}>
          This line is almost never played: {thin === 0 ? 'the out-of-position player' : 'the in-position player'} reaches
          the river with only {combos[thin].toFixed(2)} combos, so a river solve here says little.
        </p>
      )}
      <div className="turn-picker" role="group" aria-label="River card">
        {[3, 2, 1, 0].map((suit) =>
          [12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0].map((rank) => {
            const c = makeCard(rank, suit)
            return (
              <button
                key={c}
                className={`turn-card suit-${suit}${busy?.card === c ? ' busy' : ''}`}
                disabled={board.has(c) || !!busy}
                onClick={() => pick(c)}
                aria-label={cardStr(c)}
              >
                {RANKS[rank]}
                <span>{SUIT_SYMBOLS[suit]}</span>
              </button>
            )
          }),
        )}
      </div>
      {busy && (
        <p className="small" role="status" style={{ marginBottom: 0 }}>
          Solving the {RANKS[busy.card >> 2]}
          {SUIT_SYMBOLS[busy.card & 3]} river…
          {busy.progress
            ? ` ${busy.progress.iterations} iterations, ${busy.progress.exploitabilityPctPot.toFixed(2)}% of the pot, ${Math.round(busy.progress.ms)} ms`
            : ''}
        </p>
      )}
      {error && (
        <p className="bad small" style={{ marginBottom: 0 }}>
          {error}
        </p>
      )}
      <div className="btn-row" style={{ marginTop: 10 }}>
        <button className="btn btn-sm" onClick={onBack}>
          ← Back
        </button>
      </div>
    </Panel>
  )
}

function ComboPanel({
  f,
  st,
  weights,
  cls,
  colours,
  labels,
}: {
  f: PfFile
  st: PfState
  weights: number[]
  cls: number | null
  colours: string[]
  labels: string[]
}) {
  if (cls === null)
    return (
      <Panel title="Hand detail">
        <p className="muted small" style={{ margin: 0 }}>
          Hover over or tap a hand on the grid to see each suit combination.
        </p>
      </Panel>
    )
  const combos = comboDetail(f, st, weights, cls)
  const live = combos.filter((c) => !c.blocked && c.weight > 0.0005)
  return (
    <Panel title={HAND_CLASSES[cls].name} tag={<span className="tag">{live.length} combos in range</span>}>
      {live.length === 0 ? (
        <p className="muted small" style={{ margin: 0 }}>
          Not in this player’s range here.
        </p>
      ) : (
        <div className="stack" style={{ gap: 6 }}>
          {combos.map((c) => (
            <div key={`${c.cards[0]}-${c.cards[1]}`} className="combo-row">
              <Cards cards={c.cards} size="sm" />
              {c.blocked ? (
                <span className="faint small">uses a board card</span>
              ) : c.weight <= 0.0005 ? (
                <span className="faint small">not in range here</span>
              ) : (
                <>
                  <div className="combo-bar" title={labels.map((l, i) => `${l} ${pct(c.mix[i], 0)}`).join(', ')}>
                    {c.mix.map((m, i) =>
                      m > 0.004 ? <i key={i} style={{ flexGrow: m, background: colours[i] }} /> : null,
                    )}
                  </div>
                  <span className="small num" style={{ minWidth: 0 }}>
                    {labels
                      .map((l, i) => ({ l, m: c.mix[i] }))
                      .filter((x) => x.m >= 0.05)
                      .sort((x, y) => y.m - x.m)
                      .map((x) => `${x.l.split(' (')[0]} ${pct(x.m, 0)}`)
                      .join(' · ')}
                    {c.equity !== undefined && !Number.isNaN(c.equity) ? (
                      <span className="combo-ev">
                        Equity {pct(c.equity, 0)}
                        {c.ev &&
                          ` · EV ${labels
                            .map((l, i) => ({ l: l.split(' (')[0], v: c.ev![i] }))
                            .filter((x) => !Number.isNaN(x.v))
                            .map((x) => `${x.l.toLowerCase()} ${evText(x.v)}`)
                            .join(', ')}`}
                      </span>
                    ) : (
                      // Flop and turn: the library's EVs, without equity.
                      c.ev &&
                      c.ev.some((v) => !Number.isNaN(v)) && (
                        <span className="combo-ev">
                          EV{' '}
                          {labels
                            .map((l, i) => ({ l: l.split(' (')[0], v: c.ev![i] }))
                            .filter((x) => !Number.isNaN(x.v))
                            .map((x) => `${x.l.toLowerCase()} ${evText(x.v)}`)
                            .join(', ')}
                        </span>
                      )
                    )}
                  </span>
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </Panel>
  )
}

function LibraryInfo({ index }: { index: PfIndex }) {
  const s = index.settings
  const sizes = (street: string) => {
    const [bets, raises] = s.sizes[street] ?? []
    return `${street}: bets ${bets ?? '–'}, raises ${raises ?? '–'}`
  }
  return (
    <details className="small muted">
      <summary>About these solutions</summary>
      <ul>
        <li>
          {index.spot.weights ? (
            <>
              Ranges: your own, from Build a spot, with a {fmtChips(s.pot)} pot and {fmtChips(s.stack)} stacks.
            </>
          ) : (
            <>
              Ranges: {index.spot.ip} and {index.spot.oop} reach the flop with the ranges from this site’s GTOpen preflop
              solution ({index.spot.preflop}, line {index.spot.line}), {fmtChips(s.pot)} pot and {fmtChips(s.stack)} stacks.
            </>
          )}
        </li>
        <li>
          Betting tree ({s.tree}): {sizes('flop')}; {sizes('turn')}; {sizes('river')}. Real games allow more sizes, so
          treat these as a simplified model.
        </li>
        <li>
          Solved with {index.solver.name} to at most {s.targetPctPot}% of the pot in exploitability. The library holds{' '}
          {index.flops.length} representative flops chosen from the 1,755 distinct flops; typed flops are mapped to the
          closest one.
        </li>
        <li>Strategies are stored to the nearest 1/255, so very small frequencies can read as 0%.</li>
        <li>
          Rivers are not stored: each one is solved in your browser (WebAssembly, in a background thread) from both
          players’ ranges at the start of the river, with the river sizes above, to {s.targetPctPot}% of the river pot.
          This is a fresh river solve, so it can differ slightly from what a full solve of the whole hand would play.
        </li>
        <li>
          On the river, hand detail also shows each combo’s equity and the EV of each action: the chips it expects to
          collect from the pot from that point, minus any it still puts in. Folding is 0.
        </li>
        {index.flops.some(hasEv) && (
          <li>
            Flops marked “EV” in the list also carry the solver’s EV of every action for every hand on the flop and turn
            ({index.flops.filter(hasEv).length} of {index.flops.length} so far). Hand detail shows them in big blinds, and
            the grid can be coloured by each hand’s EV. EV here means chips won from this decision on, minus chips put in
            from here; folding is 0.
          </li>
        )}
      </ul>
    </details>
  )
}
