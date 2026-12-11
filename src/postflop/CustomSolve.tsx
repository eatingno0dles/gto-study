import { useEffect, useState } from 'react'
import { parseCards, cardStr } from '../poker/cards'
import { Panel } from '../ui/lesson'
import { LIBRARY_BASE, PF_SPOTS, SOLVE_URL } from './load'
import { checkSizes } from './river'

// Requests for exact-flop solves with custom sizes. The site posts to the solve-request Worker
// (engine/solve-request), which starts the "Custom flop solve" workflow; results land in R2 at
// postflop/v1/custom/<id>/ and open in the postflop browser as the spot "custom/<id>".


interface Request {
  id: string
  spot: string
  flop: string
  sizes: string
  requestedAt: string
}
interface Status {
  state: 'queued' | 'running' | 'done' | 'failed'
  message?: string
  runUrl?: string
  updatedAt?: string
}

const LIST_KEY = 'gto-study/custom-solves/v1'
const PASS_KEY = 'gto-study/solve-passcode'

function read<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key)
    return v === null ? fallback : (JSON.parse(v) as T)
  } catch {
    return fallback
  }
}
function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Storage blocked: the list just is not remembered.
  }
}

const DEFAULTS = { flopBet: '33%, 75%', flopRaise: '3x', turnBet: '66%', turnRaise: '3x', riverBet: '75%', riverRaise: '3x' }
const FIELDS: [keyof typeof DEFAULTS, string, boolean][] = [
  ['flopBet', 'Flop bets', false],
  ['flopRaise', 'Flop raises', true],
  ['turnBet', 'Turn bets', false],
  ['turnRaise', 'Turn raises', true],
  ['riverBet', 'River bets', false],
  ['riverRaise', 'River raises', true],
]

/** "Qh 8h 3c" or "Qh8h3c" → "Qh8h3c", or null. */
function normaliseFlop(text: string): string | null {
  try {
    const cards = parseCards(text)
    if (cards.length !== 3 || new Set(cards).size !== 3) return null
    return cards.map(cardStr).join('')
  } catch {
    return null
  }
}

export function CustomFlopPanel({ spot, flop, onOpen }: { spot: string; flop: string | null; onOpen: (id: string, flop: string) => void }) {
  const [open, setOpen] = useState(false)
  const [list, setList] = useState<Request[]>(() => read(LIST_KEY, []))
  const [statuses, setStatuses] = useState<Record<string, Status>>({})
  const [form, setForm] = useState({ ...DEFAULTS, flop: flop ?? '', spot: PF_SPOTS.some((s) => s.id === spot) ? spot : PF_SPOTS[0].id })
  const [passcode, setPasscode] = useState<string>(() => read(PASS_KEY, ''))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Poll the status of requests that are not finished yet.
  useEffect(() => {
    if (!list.length) return
    let live = true
    const poll = async () => {
      const next: Record<string, Status> = {}
      await Promise.all(
        list.map(async (r) => {
          if (statuses[r.id]?.state === 'done' || statuses[r.id]?.state === 'failed') return
          try {
            const res = await fetch(`${LIBRARY_BASE}/custom/${r.id}/status.json`, { cache: 'no-store' })
            if (res.ok) next[r.id] = (await res.json()) as Status
          } catch {
            // Offline: try again on the next poll.
          }
        }),
      )
      if (live && Object.keys(next).length) setStatuses((s) => ({ ...s, ...next }))
    }
    void poll()
    const t = setInterval(poll, 30000)
    return () => {
      live = false
      clearInterval(t)
    }
    // statuses is read only to skip finished requests; polling restarts when the list changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list])

  const problems = [
    form.flop && !normaliseFlop(form.flop) ? 'The flop must be three different cards, like "Qh 8h 3c".' : null,
    ...FIELDS.map(([k, , raise]) => checkSizes(form[k], raise)),
  ].filter(Boolean)

  const submit = async () => {
    const f = normaliseFlop(form.flop)
    if (!f) return setError('Type the flop, like "Qh 8h 3c".')
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`${SOLVE_URL.replace(/\/$/, '')}/solve`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          passcode,
          spot: form.spot,
          flop: f,
          sizes: Object.fromEntries(FIELDS.map(([k]) => [k, form[k]])),
        }),
      })
      const body = (await res.json().catch(() => ({}))) as { id?: string; state?: Status['state']; error?: string }
      if (!res.ok || !body.id) throw new Error(body.error ?? `The request failed (${res.status}).`)
      write(PASS_KEY, passcode)
      const req: Request = {
        id: body.id,
        spot: form.spot,
        flop: f,
        sizes: FIELDS.map(([k]) => form[k]).join(' / '),
        requestedAt: new Date().toISOString(),
      }
      const next = [req, ...list.filter((r) => r.id !== req.id)].slice(0, 20)
      setList(next)
      write(LIST_KEY, next)
      setStatuses((s) => ({ ...s, [req.id]: { state: body.state ?? 'queued' } }))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const label = (id: string) => PF_SPOTS.find((s) => s.id === id)?.label ?? id

  return (
    <Panel title="Solve an exact flop with your own sizes" tag={<span className="tag">About 5–30 minutes</span>}>
      {!open ? (
        <div className="btn-row">
          <button className="btn btn-sm" onClick={() => setOpen(true)}>
            {list.length ? `Request a solve · ${list.length} requested` : 'Request a solve'}
          </button>
          <span className="muted small">Any flop, your bet sizes on every street, solved on a GitHub runner.</span>
        </div>
      ) : (
        <div className="stack">
          {!SOLVE_URL ? (
            <p className="muted small" style={{ margin: 0 }}>
              Requests are not set up on this copy of the site yet (the solve-request Worker is not deployed).
            </p>
          ) : (
            <>
              <p className="muted small" style={{ margin: 0 }}>
                The flop is solved with the ranges of the chosen spot and your sizes on every street, to 0.3% of the pot. Each
                extra size makes the solve slower and larger; one or two per street is quick, three per street can run out of
                memory. Sizes are % of the pot; raises can be "3x"; "a" is all-in.
              </p>
              <div className="btn-row" style={{ alignItems: 'flex-end', gap: 10 }}>
                <label className="stack small" style={{ gap: 2 }}>
                  <span className="muted">Spot</span>
                  <select className="field" value={form.spot} onChange={(e) => setForm({ ...form, spot: e.target.value })}>
                    {PF_SPOTS.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="stack small" style={{ gap: 2 }}>
                  <span className="muted">Flop</span>
                  <input className="field" style={{ width: 110 }} placeholder="Qh 8h 3c" value={form.flop} onChange={(e) => setForm({ ...form, flop: e.target.value })} />
                </label>
              </div>
              <div className="btn-row" style={{ alignItems: 'flex-end', gap: 10 }}>
                {FIELDS.map(([k, text]) => (
                  <label key={k} className="stack small" style={{ gap: 2 }}>
                    <span className="muted">{text}</span>
                    <input className="field" style={{ width: 100 }} value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
                  </label>
                ))}
              </div>
              <div className="btn-row" style={{ alignItems: 'flex-end', gap: 10 }}>
                <label className="stack small" style={{ gap: 2 }}>
                  <span className="muted">Passcode</span>
                  <input className="field" type="password" style={{ width: 160 }} value={passcode} onChange={(e) => setPasscode(e.target.value)} />
                </label>
                <button className="btn btn-primary btn-sm" disabled={busy || problems.length > 0 || !form.flop || !passcode} onClick={submit}>
                  {busy ? 'Sending…' : 'Request the solve'}
                </button>
              </div>
              {problems.length > 0 && <p className="bad small" style={{ margin: 0 }}>{problems[0]}</p>}
              {error && <p className="bad small" style={{ margin: 0 }}>{error}</p>}
            </>
          )}
          {list.length > 0 && (
            <div className="table-scroll">
              <table className="data">
                <thead>
                  <tr>
                    <th>Flop</th>
                    <th>Spot</th>
                    <th>Sizes (flop / turn / river)</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((r) => {
                    const st = statuses[r.id]
                    return (
                      <tr key={r.id}>
                        <td className="num">{r.flop}</td>
                        <td>{label(r.spot)}</td>
                        <td className="small">{r.sizes}</td>
                        <td>
                          {st?.state === 'done' ? (
                            <button className="btn btn-sm" onClick={() => onOpen(r.id, r.flop)}>
                              Open
                            </button>
                          ) : st?.state === 'failed' ? (
                            <span className="bad small">{st.message || 'Failed'}</span>
                          ) : st?.state === 'running' ? (
                            <span className="small">
                              Solving…{' '}
                              {st.runUrl && (
                                <a href={st.runUrl} target="_blank" rel="noreferrer">
                                  progress
                                </a>
                              )}
                            </span>
                          ) : (
                            <span className="muted small">Queued</span>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
          <div className="btn-row">
            <button className="btn btn-ghost btn-sm" onClick={() => setOpen(false)}>
              Hide
            </button>
          </div>
        </div>
      )}
    </Panel>
  )
}
