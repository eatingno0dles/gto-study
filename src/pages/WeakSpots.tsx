import { useMemo, useState, type ReactNode } from 'react'
import { Link } from '../lib/router'
import { presetPath } from '../practice/setup'
import { useDecisionLog } from '../postflop/decisionLog'
import {
  LEAK_LABEL,
  MIN_TRUST,
  drillPreset,
  groupRows,
  leakRows,
  situationLabel,
  spotRoles,
  summarize,
  type GroupRow,
  type LeakKey,
  type LeakRow,
  type PfDecisionRec,
  type SituationKey,
} from '../postflop/leaks'
import { MORE_SPOTS, PF_SPOTS } from '../postflop/load'
import { HAND_TYPES, HAND_TYPE_LABEL, type HandType } from '../postflop/summary'
import { Calibration } from '../postflop/WorkItOut'
import type { Street } from '../postflop/game'
import { moduleById } from '../study/curriculum'
import { Segmented } from '../ui/controls'
import { Panel } from '../ui/lesson'

// "What do I need to work on?" for postflop, from the decision log: the leaks that cost the most,
// then the same decisions by situation, spot and hand type, and how your Work it out estimates lean.

const WINDOW = 200

// ---------- Study links ----------
// Only where a course module teaches the situation or the mistake; no link where none does.

const SITUATION_MODULE: Partial<Record<SituationKey, string>> = {
  'flop:cbet': 'm8',
  'flop:vsCbet': 'm8',
  'flop:lead': 'm8',
  'flop:vsRaise': 'm5',
  'turn:barrel': 'm10',
  'turn:vsBarrel': 'm10',
  'turn:checked': 'm10',
  'turn:vsBetAfterCheck': 'm10',
  'turn:vsRaise': 'm5',
  'river:barrel': 'm11',
  'river:vsBarrel': 'm11',
  'river:checked': 'm11',
  'river:vsBetAfterCheck': 'm11',
  'river:afterCall': 'm11',
  'river:vsRaise': 'm5',
}

/** The street most of a leak's decisions are on. */
function mainStreet(recs: readonly PfDecisionRec[]): Street {
  const n = { flop: 0, turn: 0, river: 0 }
  for (const r of recs) n[r.s]++
  return (Object.keys(n) as Street[]).sort((a, b) => n[b] - n[a])[0]
}

const BY_STREET: Record<Street, string> = { flop: 'm8', turn: 'm10', river: 'm11' }

function leakModule(leak: LeakKey, recs: readonly PfDecisionRec[]): string {
  const street = mainStreet(recs)
  switch (leak) {
    case 'foldCont':
      // Overfolding: minimum defence; on the river, choosing bluff-catchers.
      return street === 'river' ? 'm11' : 'm5'
    case 'contFold':
      // Continuing with hands that do not realize their equity; on the river, bluff-catching.
      return street === 'river' ? 'm11' : 'm6'
    case 'callRaise':
    case 'raiseCall':
      return 'm5'
    case 'checkBet':
    case 'betCheck':
      return BY_STREET[street]
    case 'size':
      return 'm9'
  }
}

// ---------- Labels ----------

function spotSeatLabel(spot: string, seat: 0 | 1): string {
  const label = [...PF_SPOTS, ...MORE_SPOTS].find((s) => s.id === spot)?.label ?? spot
  const roles = spotRoles(spot)
  return roles ? `${label} · you are ${seat === 0 ? roles.oop : roles.ip}` : `${label} · ${seat === 0 ? 'out of position' : 'in position'}`
}

const LEAK_TEXT: Record<LeakKey, (n: number, of: number) => string> = {
  foldCont: (n, of) => `Folded ${n} of ${of} times facing a bet when continuing was better`,
  contFold: (n, of) => `Continued ${n} of ${of} times facing a bet when folding was better`,
  callRaise: (n, of) => `Called ${n} of ${of} times facing a bet when raising was better`,
  raiseCall: (n, of) => `Raised ${n} of ${of} times facing a bet when calling was better`,
  checkBet: (n, of) => `Checked ${n} of ${of} times with no bet to face when betting was better`,
  betCheck: (n, of) => `Bet ${n} of ${of} times with no bet to face when checking was better`,
  size: (n, of) => `Picked the wrong size ${n} of ${of} times you bet or raised`,
}

const typeName = (t: HandType) => HAND_TYPE_LABEL[t].replace(/ \(.*\)$/, '').toLowerCase()
const bb = (x: number) => `${x.toFixed(2)}bb`
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

// ---------- Page ----------

export function WeakSpots() {
  const all = useDecisionLog()
  const [win, setWin] = useState<'recent' | 'all'>('recent')
  const recs = useMemo(() => (win === 'recent' ? all.slice(-WINDOW) : all), [all, win])
  const sum = summarize(recs)
  const leaks = useMemo(() => leakRows(recs), [recs])
  const situations = useMemo(() => groupRows(recs, (r) => r.sit), [recs])
  const spots = useMemo(() => groupRows(recs, (r) => `${r.sp}|${r.h}`), [recs])
  const types = useMemo(() => groupRows(recs, (r) => r.ht).sort((a, b) => Number(a.few) - Number(b.few) || HAND_TYPES.indexOf(a.key as HandType) - HAND_TYPES.indexOf(b.key as HandType)), [recs])

  return (
    <div className="page page-narrow weak">
      <div className="practice-head">
        <Link to="/practice" className="back-link small">
          ← Practice
        </Link>
        <h1>Weak spots</h1>
        <p className="muted">Where your postflop decisions give up the most EV, from your single-decision, full-hand and Work it out drills.</p>
      </div>

      {all.length === 0 ? (
        <Panel>
          <p style={{ marginTop: 0 }}>Nothing here yet. This page fills in as you play postflop drills: every decision you make is logged and sorted by situation, spot and mistake.</p>
          <Link to="/practice" className="btn btn-primary">
            Go to practice
          </Link>
        </Panel>
      ) : (
        <>
          <div className="weak-summary">
            <div className="weak-figures">
              <Figure label="Decisions" value={String(sum.n)} note={sum.evN < sum.n ? `${sum.evN} with EVs` : undefined} />
              <Figure label="EV lost per decision" value={sum.evN ? bb(sum.perDec) : '–'} />
              <Figure label="Share of the pot" value={sum.evN ? `${(sum.potShare * 100).toFixed(1)}%` : '–'} />
            </div>
            <Segmented
              label="Decisions counted"
              value={win}
              onChange={setWin}
              options={[
                { value: 'recent', label: `Last ${WINDOW}` },
                { value: 'all', label: `All ${all.length}` },
              ]}
            />
          </div>

          <p className="muted small weak-legend">Rows with fewer than {MIN_TRUST} decisions are greyed out and listed last: too few to trust yet.</p>

          <Block title="Leaks" note="What went wrong, by total EV lost.">
            {leaks.length === 0 ? (
              <p className="muted small">No decision lost more than a few hundredths of a big blind. Keep playing to build a picture.</p>
            ) : (
              <LeakList rows={leaks} />
            )}
          </Block>

          <Block title="Situations" note="By EV lost per decision.">
            <GroupList rows={situations} name={(k) => situationLabel(k as SituationKey)} study={(r) => SITUATION_MODULE[r.key as SituationKey]} drill />
          </Block>

          <Block title="Spots" note="By spot and your seat.">
            <GroupList
              rows={spots}
              name={(k) => {
                const [sp, h] = k.split('|')
                return spotSeatLabel(sp, Number(h) as 0 | 1)
              }}
              drill
            />
          </Block>

          <Block title="Hand types" note="What you held, by EV lost per decision.">
            <GroupList rows={types} name={(k) => HAND_TYPE_LABEL[k as HandType]} />
          </Block>
        </>
      )}

      <Block title="Estimates" note="From Work it out: how far off your estimates are, and which way they lean.">
        <Calibration />
      </Block>
    </div>
  )
}

function Figure({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="weak-figure">
      <div className="weak-figure-value">{value}</div>
      <div className="weak-figure-label">
        {label}
        {note && <span className="muted"> · {note}</span>}
      </div>
    </div>
  )
}

function Block({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="weak-block">
      <div className="weak-block-head">
        <h2>{title}</h2>
        {note && <span className="muted small">{note}</span>}
      </div>
      {children}
    </section>
  )
}

function Actions({ recs, module }: { recs?: readonly PfDecisionRec[]; module?: string }) {
  const m = module ? moduleById(module) : undefined
  if (!recs && !m) return null
  return (
    <div className="weak-actions">
      {recs && (
        <Link to={presetPath(drillPreset(recs))} className="btn btn-sm weak-drill">
          Drill
        </Link>
      )}
      {m && (
        <Link to={`/study/${m.id}`} className="btn btn-sm btn-ghost" title={`Module ${m.number}: ${m.title}`}>
          Study · M{m.number}
        </Link>
      )}
    </div>
  )
}

function Bar({ value, max }: { value: number; max: number }) {
  return (
    <div className="weak-bar" aria-hidden>
      <span style={{ width: `${max > 0 ? Math.max(2, (100 * value) / max) : 0}%` }} />
    </div>
  )
}

function FewTag({ few }: { few: boolean }) {
  return few ? <span className="weak-few"> · too few to trust</span> : null
}

function LeakList({ rows }: { rows: LeakRow[] }) {
  const max = Math.max(...rows.map((r) => r.lost))
  return (
    <div className="weak-list">
      {rows.map((r) => (
        <div key={r.leak} className={`weak-row${r.few ? ' few' : ''}`} data-testid="weak-row">
          <div className="weak-main">
            <div className="weak-name">
              {LEAK_LABEL[r.leak]}
            </div>
            <Bar value={r.lost} max={max} />
            <div className="weak-detail">
              {LEAK_TEXT[r.leak](r.n, r.of)}
              {r.handTypes.length ? ` · mostly ${r.handTypes.map((t) => `${typeName(t.type)} (${t.n})`).join(', ')}` : ''}
              <FewTag few={r.few} />
            </div>
          </div>
          <div className="weak-num">
            <strong>{bb(r.lost)}</strong>
            <span>lost in all</span>
            <span>{bb(r.avg)} each</span>
          </div>
          <Actions recs={r.recs} module={leakModule(r.leak, r.recs)} />
        </div>
      ))}
    </div>
  )
}

function GroupList({ rows, name, study, drill = false }: { rows: GroupRow[]; name: (key: string) => string; study?: (r: GroupRow) => string | undefined; drill?: boolean }) {
  const max = Math.max(...rows.map((r) => r.perDec))
  return (
    <div className="weak-list">
      {rows.map((r) => (
        <div key={r.key} className={`weak-row${r.few ? ' few' : ''}`} data-testid="weak-row">
          <div className="weak-main">
            <div className="weak-name">
              {name(r.key)}
            </div>
            <Bar value={r.perDec} max={max} />
            <div className="weak-detail">
              {plural(r.n, 'decision')}
              {r.topLeak ? ` · most common leak: ${LEAK_LABEL[r.topLeak].toLowerCase()} (${r.topLeakN})` : ' · no leaks'}
              <FewTag few={r.few} />
            </div>
          </div>
          <div className="weak-num">
            <strong>{r.evN ? bb(r.perDec) : '–'}</strong>
            <span>per decision</span>
            {r.evN > 0 && <span>{(r.potShare * 100).toFixed(1)}% of the pot</span>}
          </div>
          <Actions recs={drill ? r.recs : undefined} module={study?.(r)} />
        </div>
      ))}
    </div>
  )
}
