import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useRoute } from '../lib/router'
import {
  DRILLS,
  applyPreset,
  loadSetup,
  saveSetup,
  type DrillId,
  type PostSetup,
  type PracticeSetup,
  type PreflopSetup,
  type Seat,
} from '../practice/setup'
import { useDecisionLog } from '../postflop/decisionLog'
import { potGroup, summarize, type PfDecisionRec } from '../postflop/leaks'
import { MORE_SPOTS, PF_SPOTS, liveSpots } from '../postflop/load'
import { FullHandDrill, SingleDrill } from '../postflop/PostflopTrainer'
import type { TrainStreet } from '../postflop/trainer'
import { WorkItOut } from '../postflop/WorkItOut'
import { evLost, setDetail, setFeedback, setRangeInput, useWalkProgress, type FeedbackMode, type RangeInput } from '../postflop/walkStore'
import { SOLUTIONS, type SpotType } from '../preflop/data'
import { drillSpots, preflopStats, usePreflopSolution } from '../preflop/drill'
import { PreflopDrill, SolutionStatus } from '../preflop/PreflopTrainer'
import { SPOT_LABEL, listSpots } from '../preflop/trainer'
import { Segmented } from '../ui/controls'

// The Practice hub: one menu of four drills. Selecting a drill shows its options and a Start
// button; while a drill runs, only the drill is on the page.

const INFO: Record<DrillId, { name: string; kind: string; line: string; keys: string }> = {
  preflop: { name: 'Preflop ranges', kind: 'Preflop', line: 'Open, call, 3-bet or fold from every seat, checked against solved ranges.', keys: '1–4 to answer, Space for the next hand' },
  single: { name: 'Single decisions', kind: 'Postflop', line: 'One flop or turn decision at a time, graded by the EV you give up.', keys: '1–5 to answer, Space for the next hand' },
  full: { name: 'Play full hands', kind: 'Postflop', line: 'Play your seat from the flop to the end of the hand against the solver.', keys: '1–5 to act, Space to continue' },
  steps: { name: 'Work it out', kind: 'Postflop', line: 'Estimate their range, your equity and the price at each step, then decide.', keys: 'Enter to check an answer, 1–5 to act' },
}

const TYPES: SpotType[] = ['open', 'vsOpen', 'vs3bet', 'vs4bet']
const GROUPS = ['Single-raised pots', '3-bet pots', '4-bet pots'] as const

const toggle = <T,>(list: readonly T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v])
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/**
 * A short chip label within its group, actor first: "BB calls BTN", "BB 3-bets BTN", "CO 4-bets BTN"
 * (the full label is the chip's tooltip).
 */
function shortLabel(id: string, label: string): string {
  const m = /^(srp|3bp|4bp)-([a-z]+)-([a-z]+)$/.exec(id)
  if (!m) return label
  const [a, b] = [m[2].toUpperCase(), m[3].toUpperCase()]
  if (m[1] === 'srp') return `${b} calls ${a}`
  if (m[1] === '3bp') return `${a} 3-bets ${b}`
  return `${a} 4-bets ${b}`
}

const PREFLOP_ORDER = ['UTG', 'HJ', 'CO', 'BTN', 'SB', 'BB']
/** Sorts "BB calls BTN" chips by the first seat, then the last, in preflop order. */
const seatOrder = (label: string) => {
  const w = label.split(' ')
  return PREFLOP_ORDER.indexOf(w[0]) * 10 + PREFLOP_ORDER.indexOf(w[w.length - 1])
}

export function Practice() {
  const route = useRoute()
  const [preset] = useState(() => route.includes('?'))
  const [setup, setSetupState] = useState<PracticeSetup>(() => {
    const s = loadSetup()
    const q = route.split('?')[1]
    const p = q ? applyPreset(s, q) : null
    if (p) saveSetup(p)
    return p ?? s
  })
  const [running, setRunning] = useState(false)
  const [more, setMore] = useState<typeof MORE_SPOTS>([])

  // A preset from the weak-spots page is applied once; the address goes back to the plain hub.
  useEffect(() => {
    if (route.includes('?')) window.history.replaceState(null, '', '#/practice')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    let on = true
    void liveSpots().then((m) => on && setMore(m))
    return () => {
      on = false
    }
  }, [])

  const setSetup = (s: PracticeSetup) => {
    setSetupState(s)
    saveSetup(s)
  }
  const setPost = (p: Partial<PostSetup>) => setSetup({ ...setup, post: { ...setup.post, ...p } })
  const setPre = (p: Partial<PreflopSetup>) => setSetup({ ...setup, preflop: { ...setup.preflop, ...p } })

  const available = useMemo(() => [...PF_SPOTS.map((s) => ({ ...s, group: potGroup(s.id) as string })), ...more], [more])
  // Saved spots the library does not offer right now are left out of the drill.
  const spots = setup.post.spots.filter((id) => available.some((s) => s.id === id))
  const post: PostSetup = { ...setup.post, spots }

  useEffect(() => {
    if (running) window.scrollTo(0, 0)
  }, [running])

  if (running) {
    const d = setup.drill
    return (
      <div className="page practice">
        <div className="drill-bar">
          <button className="btn btn-ghost btn-sm" onClick={() => setRunning(false)}>
            ← Change drill
          </button>
          <span className="drill-bar-name">{INFO[d].name}</span>
          <span className="drill-bar-meta muted small">{summaryText(setup, spots.length)}</span>
        </div>
        {d === 'preflop' ? (
          <PreflopDrill setup={setup.preflop} />
        ) : d === 'single' ? (
          <SingleDrill setup={post} />
        ) : d === 'full' ? (
          <FullHandDrill setup={post} />
        ) : (
          <WorkItOut spots={post.spots} seats={post.seats} />
        )}
      </div>
    )
  }

  return (
    <div className="page practice">
      <div className="practice-head">
        <h1>Practice</h1>
        <p className="muted">Choose a drill. Every answer is checked against the solver.</p>
      </div>

      <DrillCards selected={setup.drill} onSelect={(drill) => setSetup({ ...setup, drill })} />

      <section className="panel drill-options" aria-label={`${INFO[setup.drill].name} options`}>
        {preset && setup.drill !== 'preflop' && (
          <p className="preset-note small">
            <span className="tag tag-accent">From weak spots</span> Spots, seat and street are set to where you lose the most.
          </p>
        )}
        {setup.drill === 'preflop' ? (
          <PreflopOptions setup={setup.preflop} onChange={setPre} onStart={() => setRunning(true)} />
        ) : (
          <>
            {setup.drill === 'single' && (
              <>
                <OptRow label="Street">
                  <ChipSet
                    items={[
                      ['flop', 'Flop'],
                      ['turn', 'Turn'],
                    ]}
                    on={setup.post.streets}
                    onToggle={(v) => setPost({ streets: toggle(setup.post.streets, v as TrainStreet) })}
                  />
                </OptRow>
                <OptRow label="Automatic spots">
                  <label className="check">
                    <input type="checkbox" checked={setup.post.skipPure} onChange={(e) => setPost({ skipPure: e.target.checked })} />
                    <span>Skip most hands the solution plays one way</span>
                  </label>
                </OptRow>
              </>
            )}
            {setup.drill === 'full' && (
              <OptRow label="Feedback" hint={setup.post.feedback === 'end' ? 'Decisions are graded once the hand is over; nothing shows while you play.' : undefined}>
                <Segmented
                  label="Feedback"
                  value={setup.post.feedback}
                  onChange={(v) => setPost({ feedback: v })}
                  options={[
                    { value: 'step', label: 'After each decision' },
                    { value: 'end', label: 'At the end of the hand' },
                  ]}
                />
              </OptRow>
            )}
            {(setup.drill === 'single' || setup.drill === 'full') && (
              <OptRow label="Preflop">
                <label className="check">
                  <input type="checkbox" checked={setup.post.replay} onChange={(e) => setPost({ replay: e.target.checked })} />
                  <span>Play out the preflop action before each hand</span>
                </label>
              </OptRow>
            )}
            {setup.drill === 'steps' && <WalkOptions />}
            <OptRow label="Your seat">
              <ChipSet
                items={[
                  ['oop', 'Out of position'],
                  ['ip', 'In position'],
                ]}
                on={setup.post.seats}
                onToggle={(v) => setPost({ seats: toggle(setup.post.seats, v as Seat) })}
              />
            </OptRow>
            <SpotPicker available={available} on={setup.post.spots} onChange={(s) => setPost({ spots: s })} />
            <StartRow
              ready={spots.length > 0 && setup.post.seats.length > 0 && (setup.drill !== 'single' || setup.post.streets.length > 0)}
              label="Start"
              keys={INFO[setup.drill].keys}
              note="Each new flop is a 1–3 MB download."
              onStart={() => setRunning(true)}
            />
          </>
        )}
      </section>

      <nav className="practice-links" aria-label="More practice">
        <Link to="/practice/weak-spots">Weak spots</Link>
        <Link to="/study/review">Review deck</Link>
        <Link to="/study">Course</Link>
      </nav>
    </div>
  )
}

function summaryText(s: PracticeSetup, spots: number): string {
  if (s.drill === 'preflop') return `${SOLUTIONS.find((x) => x.id === s.preflop.solution)?.label ?? ''} · ${s.preflop.types.map((t) => SPOT_LABEL[t]).join(', ')}`
  const seats = s.post.seats.length === 2 ? 'both seats' : s.post.seats[0] === 'oop' ? 'out of position' : 'in position'
  const parts = [plural(spots, 'spot'), seats]
  if (s.drill === 'single') parts.push(s.post.streets.join(' and '))
  if (s.drill === 'full') parts.push(s.post.feedback === 'end' ? 'feedback at the end' : 'feedback after each decision')
  return parts.join(' · ')
}

// ---------- Cards ----------

function DrillCards({ selected, onSelect }: { selected: DrillId; onSelect: (d: DrillId) => void }) {
  const log = useDecisionLog()
  const walk = useWalkProgress()
  const stats = useMemo(() => {
    const pre = preflopStats()
    const by = (m: PfDecisionRec['m']) => log.filter((r) => r.m === m)
    const loss = (recs: PfDecisionRec[]) => {
      const s = summarize(recs)
      return s.evN ? ` · ${s.perDec.toFixed(2)}bb lost per decision` : ''
    }
    const single = by('single')
    const full = by('full')
    const hands = new Set(full.map((r) => r.k)).size
    const wl = evLost(walk.dec)
    return {
      preflop: pre.answers ? `${plural(pre.spots, 'spot')} practised · ${Math.round((100 * pre.good) / pre.answers)}% without a miss lately` : null,
      single: single.length ? `${plural(single.length, 'decision')}${loss(single)}` : null,
      full: full.length ? `${plural(hands, 'hand')}${loss(full)}` : null,
      steps: walk.dec.length || walk.est.length ? `${plural(walk.est.length, 'estimate')}${wl.all.n ? ` · ${wl.all.bb.toFixed(2)}bb lost per decision` : ''}` : null,
    } satisfies Record<DrillId, string | null>
  }, [log, walk])

  return (
    <div className="drill-cards" role="radiogroup" aria-label="Drill">
      {DRILLS.map((d) => (
        <button key={d} type="button" role="radio" aria-checked={selected === d} className={`drill-card${selected === d ? ' on' : ''}`} onClick={() => onSelect(d)}>
          <span className="drill-kind">{INFO[d].kind}</span>
          <span className="drill-name">{INFO[d].name}</span>
          <span className="drill-line">{INFO[d].line}</span>
          <span className={`drill-stat${stats[d] ? '' : ' none'}`}>{stats[d] ?? 'Not played yet'}</span>
        </button>
      ))}
    </div>
  )
}

// ---------- Options ----------

function OptRow({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="opt-row">
      <div className="opt-label">{label}</div>
      <div className="opt-body">
        {children}
        {hint && <p className="opt-hint">{hint}</p>}
      </div>
    </div>
  )
}

function ChipSet({ items, on, onToggle, titles }: { items: [string, string][]; on: readonly string[]; onToggle: (v: string) => void; titles?: Record<string, string> }) {
  return (
    <div className="chip-set">
      {items.map(([id, text]) => (
        <button key={id} type="button" className={`chip${on.includes(id) ? ' on' : ''}`} aria-pressed={on.includes(id)} title={titles?.[id]} onClick={() => onToggle(id)}>
          {text}
        </button>
      ))}
    </div>
  )
}

function SpotPicker({ available, on, onChange }: { available: { id: string; label: string; group: string }[]; on: string[]; onChange: (s: string[]) => void }) {
  const titles = Object.fromEntries(available.map((s) => [s.id, s.label]))
  return (
    <OptRow label="Spots">
      <div className="spot-groups">
        {GROUPS.map((g) => {
          const list = available.filter((s) => s.group === g).sort((x, y) => seatOrder(shortLabel(x.id, x.label)) - seatOrder(shortLabel(y.id, y.label)))
          if (!list.length) return null
          const ids = list.map((s) => s.id)
          const n = ids.filter((id) => on.includes(id)).length
          return (
            <div key={g} className="spot-group">
              <div className="spot-group-head">
                <span className="spot-group-name">{g}</span>
                <span className="spot-group-count">
                  {n} of {ids.length}
                </span>
                <button type="button" className="link-btn" onClick={() => onChange(n === ids.length ? on.filter((id) => !ids.includes(id)) : [...new Set([...on, ...ids])])}>
                  {n === ids.length ? 'none' : 'all'}
                </button>
              </div>
              <ChipSet items={list.map((s) => [s.id, shortLabel(s.id, s.label)])} on={on} titles={titles} onToggle={(id) => onChange(toggle(on, id))} />
            </div>
          )
        })}
      </div>
    </OptRow>
  )
}

function StartRow({ ready, label, keys, note, onStart }: { ready: boolean; label: string; keys: string; note?: string; onStart: () => void }) {
  return (
    <div className="start-row">
      <button className="btn btn-primary btn-start" disabled={!ready} onClick={onStart}>
        {label}
      </button>
      <span className="muted small">
        <span className="start-keys">Keys: {keys}. </span>
        {note}
      </span>
    </div>
  )
}

function PreflopOptions({ setup, onChange, onStart }: { setup: PreflopSetup; onChange: (p: Partial<PreflopSetup>) => void; onStart: () => void }) {
  const state = usePreflopSolution(setup.solution)
  const all = useMemo(() => (state?.data ? listSpots(state.data) : []), [state])
  const spots = drillSpots(all, setup)
  const heroOptions = [...new Set(all.filter((s) => setup.types.includes(s.type)).map((s) => s.hero))]
  return (
    <>
      <OptRow label="Solution">
        <Segmented label="Solution" value={setup.solution} onChange={(solution) => onChange({ solution, heroes: [] })} options={SOLUTIONS.map((s) => ({ value: s.id, label: s.label }))} />
      </OptRow>
      {!state?.data ? (
        <SolutionStatus state={state} />
      ) : (
        <>
          <OptRow label="Spots">
            <ChipSet items={TYPES.map((t) => [t, SPOT_LABEL[t]])} on={setup.types} onToggle={(t) => onChange({ types: toggle(setup.types, t as SpotType) })} />
          </OptRow>
          <OptRow label="Your position">
            <div className="chip-set">
              <button type="button" className={`chip${setup.heroes.length === 0 ? ' on' : ''}`} aria-pressed={setup.heroes.length === 0} onClick={() => onChange({ heroes: [] })}>
                All
              </button>
              {heroOptions.map((p) => (
                <button key={p} type="button" className={`chip${setup.heroes.includes(p) ? ' on' : ''}`} aria-pressed={setup.heroes.includes(p)} onClick={() => onChange({ heroes: toggle(setup.heroes, p) })}>
                  {p}
                </button>
              ))}
            </div>
          </OptRow>
          <OptRow label="Obvious folds">
            <label className="check">
              <input type="checkbox" checked={setup.skipObvious} onChange={(e) => onChange({ skipObvious: e.target.checked })} />
              <span>Skip folds surrounded by folds on the grid</span>
            </label>
          </OptRow>
          <StartRow ready={spots.length > 0} label={`Start · ${plural(spots.length, 'spot')}`} keys={INFO.preflop.keys} onStart={onStart} />
        </>
      )}
    </>
  )
}

function WalkOptions() {
  const p = useWalkProgress()
  return (
    <>
      <OptRow label="Detail" hint={p.detail === 'key' ? 'About 6–9 questions a hand; the price question fades once you get it right.' : 'Every range question, equity at every decision, the price every time.'}>
        <Segmented
          label="Detail"
          value={p.detail}
          onChange={(v) => setDetail(v)}
          options={[
            { value: 'key', label: 'Key steps' },
            { value: 'every', label: 'Every step' },
          ]}
        />
      </OptRow>
      <OptRow label="Range questions">
        <Segmented<RangeInput>
          label="Range questions"
          value={p.rangeInput}
          onChange={(v) => setRangeInput(v)}
          options={[
            { value: 'paint', label: 'Paint the range' },
            { value: 'type', label: 'Type a percentage' },
          ]}
        />
      </OptRow>
      <OptRow label="Feedback" hint={p.feedback === 'end' ? 'Nothing is checked until the hand is over; early mistakes carry forward.' : undefined}>
        <Segmented<FeedbackMode>
          label="Feedback"
          value={p.feedback}
          onChange={(v) => setFeedback(v)}
          options={[
            { value: 'step', label: 'After each step' },
            { value: 'end', label: 'At the end of the hand' },
          ]}
        />
      </OptRow>
    </>
  )
}
