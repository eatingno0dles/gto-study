import { CHIPS_PER_BB, type PfAction, type PfDecision, type PfKind } from './format'
import type { PfState, PfStep, Street } from './game'
import { HAND_TYPES, handType, type HandType } from './summary'
import { PF_EV_BANDS, type PfGraded, type TrainStreet } from './trainer'

// What kind of postflop decision it was, and what went wrong when it went wrong: the situation
// (from who raised preflop and the action so far) and the leak (from the action taken against the
// best one). Pure, so the weak-spots page and its tests share it. The decision log (decisionLog.ts)
// stores one record per graded decision; the aggregation at the bottom turns those into the
// weak-spots page's rows.

// ---------- Spots ----------

/** Seats in the order they act after the flop. */
const POSTFLOP_ORDER = ['sb', 'bb', 'utg', 'hj', 'co', 'btn']

/**
 * The seats of a library spot and who raised last before the flop, from its id
 * (`srp-btn-bb`: BTN opens and BB calls; `3bp-bb-btn`: BB 3-bets; `4bp-co-btn`: CO 4-bets): the
 * first seat in the id is always the last preflop raiser. Null for ids not in that form.
 */
export function spotRoles(id: string): { oop: string; ip: string; aggressor: 0 | 1 } | null {
  const m = /^(srp|3bp|4bp)-([a-z]+)-([a-z]+)$/.exec(id)
  if (!m) return null
  const [a, b] = [m[2], m[3]]
  const ia = POSTFLOP_ORDER.indexOf(a)
  const ib = POSTFLOP_ORDER.indexOf(b)
  if (ia < 0 || ib < 0 || ia === ib) return null
  const aOop = ia < ib
  return { oop: (aOop ? a : b).toUpperCase(), ip: (aOop ? b : a).toUpperCase(), aggressor: aOop ? 0 : 1 }
}

/** "Single-raised pots", "3-bet pots" or "4-bet pots", from the spot id. */
export function potGroup(id: string): 'Single-raised pots' | '3-bet pots' | '4-bet pots' | 'Other spots' {
  if (id.startsWith('srp-')) return 'Single-raised pots'
  if (id.startsWith('3bp-')) return '3-bet pots'
  if (id.startsWith('4bp-')) return '4-bet pots'
  return 'Other spots'
}

// ---------- Situations ----------

export type SituationKind =
  | 'cbet'
  | 'vsCbet'
  | 'checkedTo'
  | 'lead'
  | 'vsCallerBet'
  | 'barrel'
  | 'vsBarrel'
  | 'checked'
  | 'vsBetAfterCheck'
  | 'afterCall'
  | 'vsRaise'
  | 'other'
export type SituationKey = `${Street}:${SituationKind}`

const FLOP_LABEL: Partial<Record<SituationKind, string>> = {
  cbet: 'C-bet decision',
  vsCbet: 'Facing a c-bet',
  checkedTo: 'Checked to you by the raiser',
  lead: 'Leading into the raiser',
  vsCallerBet: 'Facing a bet as the raiser',
  vsRaise: 'Facing a raise',
}
const LATER_LABEL: Partial<Record<SituationKind, string>> = {
  barrel: 'Barrel decision',
  vsBarrel: 'Facing a barrel',
  checked: 'After a checked street: bet or check',
  vsBetAfterCheck: 'Facing a bet after a checked street',
  afterCall: 'After calling: bet or check',
  vsRaise: 'Facing a raise',
}

/** "Flop: c-bet decision", "River: facing a barrel", "Other turn spots". */
export function situationLabel(key: SituationKey): string {
  const [street, kind] = key.split(':') as [Street, SituationKind]
  if (kind === 'other') return `Other ${street} spots`
  const name = (street === 'flop' ? FLOP_LABEL : LATER_LABEL)[kind] ?? kind
  return `${street[0].toUpperCase()}${street.slice(1)}: ${name[0].toLowerCase()}${name.slice(1)}`
}

const aggressive = (k: PfKind) => k === 'bet' || k === 'raise' || k === 'allin'
type ActStep = Extract<PfStep, { kind: 'action' }>

/** The actions of each street so far, flop first. */
function streets(steps: readonly PfStep[]): ActStep[][] {
  const out: ActStep[][] = [[]]
  for (const s of steps) {
    if (s.kind === 'card') out.push([])
    else out[out.length - 1].push(s)
  }
  return out
}

/**
 * The situation of hero's decision at `st`, from the last preflop raiser (`aggressor`, 0 OOP / 1 IP,
 * null when unknown) and the action so far.
 *
 * - Any street: you bet or raised this street and face a raise → "Facing a raise".
 * - Flop: the raiser with no bet yet → "C-bet decision"; the caller facing the raiser's bet → "Facing a
 *   c-bet"; the raiser facing the caller's bet (a lead, or a bet after you checked) → "Facing a bet as
 *   the raiser"; the caller first to act → "Leading into the raiser"; the caller after the raiser
 *   checked → "Checked to you by the raiser".
 * - Turn and river, by the street before: you made its last bet and were called → "Barrel decision";
 *   they did and bet again → "Facing a barrel"; it was checked through → "After a checked street: bet
 *   or check" or "Facing a bet after a checked street"; you called their bet and no bet yet → "After
 *   calling: bet or check"; anything else (a lead into the player who bet the last street) → other.
 */
export function situationOf(st: Pick<PfState, 'steps' | 'street' | 'invested'>, hero: 0 | 1, aggressor: 0 | 1 | null): SituationKey {
  const villain = (1 - hero) as 0 | 1
  const all = streets(st.steps)
  const cur = all[all.length - 1]
  const prev = all.length >= 2 ? all[all.length - 2] : null
  const facing = st.invested[villain] > st.invested[hero]
  const key = (k: SituationKind): SituationKey => `${st.street}:${k}`
  if (facing && cur.some((a) => a.player === hero && aggressive(a.action.kind))) return key('vsRaise')
  if (st.street === 'flop' || !prev) {
    if (aggressor === null) return key('other')
    if (facing) return key(villain === aggressor ? 'vsCbet' : 'vsCallerBet')
    if (hero === aggressor) return key('cbet')
    return key(cur.length === 0 ? 'lead' : 'checkedTo')
  }
  const lastAgg = [...prev].reverse().find((a) => aggressive(a.action.kind))?.player ?? null
  const checkedThrough = prev.length > 0 && prev.every((a) => a.action.kind === 'check')
  if (facing) {
    if (lastAgg === villain) return key('vsBarrel')
    if (checkedThrough) return key('vsBetAfterCheck')
    return key('other')
  }
  if (lastAgg === hero) return key('barrel')
  if (checkedThrough) return key('checked')
  if (lastAgg === villain) return key('afterCall')
  return key('other')
}

/** Every situation key the classifier can give, in a sensible reading order. */
export const SITUATIONS: SituationKey[] = [
  ...(['cbet', 'vsCbet', 'checkedTo', 'lead', 'vsCallerBet', 'vsRaise', 'other'] as const).map((k) => `flop:${k}` as SituationKey),
  ...(['turn', 'river'] as const).flatMap((s) =>
    (['barrel', 'vsBarrel', 'checked', 'vsBetAfterCheck', 'afterCall', 'vsRaise', 'other'] as const).map((k) => `${s}:${k}` as SituationKey),
  ),
]

// ---------- Leaks ----------

export type LeakKey = 'foldCont' | 'contFold' | 'callRaise' | 'raiseCall' | 'checkBet' | 'betCheck' | 'size'

export const LEAK_LABEL: Record<LeakKey, string> = {
  foldCont: 'Folded, should have continued',
  contFold: 'Continued, should have folded',
  callRaise: 'Called, should have raised',
  raiseCall: 'Raised, should have called',
  checkBet: 'Checked, should have bet',
  betCheck: 'Bet, should have checked',
  size: 'Wrong bet size',
}
export const LEAKS = Object.keys(LEAK_LABEL) as LeakKey[]

/** Which decisions a leak could have happened in: facing a bet, not facing one, or any bet or raise (sizes). */
export const LEAK_POSITION: Record<LeakKey, 'facing' | 'open' | 'sized'> = {
  foldCont: 'facing',
  contFold: 'facing',
  callRaise: 'facing',
  raiseCall: 'facing',
  checkBet: 'open',
  betCheck: 'open',
  size: 'sized',
}

/**
 * EV lost (bb) above which a decision counts as a leak: the trainer's "same" band (0.05bb, two
 * actions this close are equally good), raised to its "best" band in big pots (0.2% of the pot), so
 * a decision graded best is never called a leak.
 */
export const leakThreshold = (potBb: number) => Math.max(PF_EV_BANDS.same.bb, PF_EV_BANDS.best.bb, PF_EV_BANDS.best.pot * potBb)

/**
 * The leak in a decision, from the kinds of the action taken and the best action: null without EVs,
 * 'fine' when it lost no more than leakThreshold. "Wrong bet size" is a bet or raise where a bet or
 * raise of another size was clearly better (facing a bet as well as not).
 */
export function leakOf(facing: boolean, taken: PfKind, best: PfKind | null, evLoss: number | null, potBb: number): LeakKey | 'fine' | null {
  if (evLoss === null || best === null) return null
  if (evLoss <= leakThreshold(potBb)) return 'fine'
  const aggT = aggressive(taken)
  const aggB = aggressive(best)
  if (facing) {
    if (taken === 'fold') return best === 'fold' ? 'fine' : 'foldCont'
    if (best === 'fold') return 'contFold'
    if (taken === 'call' && aggB) return 'callRaise'
    if (aggT && best === 'call') return 'raiseCall'
    if (aggT && aggB) return 'size'
    return 'fine'
  }
  if (taken === 'check' && aggB) return 'checkBet'
  if (aggT && best === 'check') return 'betCheck'
  if (aggT && aggB) return 'size'
  return 'fine'
}

// ---------- Records ----------

export type LogMode = 'single' | 'full' | 'walk'

/** One graded postflop decision, as the decision log keeps it (short keys: thousands are stored). */
export interface PfDecisionRec {
  /** Epoch ms */
  d: number
  /** Drill: single decisions, full hands, Work it out. */
  m: LogMode
  /** Spot id and hero's seat (0 OOP, 1 IP). */
  sp: string
  h: 0 | 1
  s: Street
  sit: SituationKey
  /** Null when the node had no EVs. */
  lk: LeakKey | 'fine' | null
  /** Facing a bet. */
  fb: boolean
  /** Hero's hand type on this board. */
  ht: HandType
  /** Action taken and the best action: kind, and for bets and raises the chips added as a share of the pot. */
  a: PfKind
  as?: number
  b: PfKind
  bs?: number
  /** EV lost, bb (null without EVs). */
  l: number | null
  /** Pot at the decision, bb. */
  p: number
  /** Full hands and Work it out: the hand it belongs to (its deal time), to count hands. */
  k?: number
}

const r2 = (x: number) => Math.round(x * 100) / 100
const sizeOf = (a: PfAction, st: Pick<PfState, 'invested'>, hero: 0 | 1, potNow: number) =>
  aggressive(a.kind) && potNow > 0 ? r2((a.amount - st.invested[hero]) / potNow) : undefined

export interface DecisionInput {
  spot: string
  st: PfState & { node: PfDecision }
  hero: 0 | 1
  heroCards: readonly number[]
  action: number
  graded: PfGraded
  /** The hand's key (full hands, Work it out). */
  hand?: number
}

/** The decision log's record of one graded decision. */
export function decisionRecord(mode: LogMode, x: DecisionInput, now = Date.now()): PfDecisionRec {
  const { st, hero, graded } = x
  const node = st.node
  const potNow = st.pot + st.invested[0] + st.invested[1]
  const potBb = potNow / CHIPS_PER_BB
  const facing = st.invested[1 - hero] > st.invested[hero]
  const bestIdx = graded.best ?? graded.mix.indexOf(Math.max(...graded.mix))
  const taken = node.actions[x.action]
  const best = node.actions[bestIdx]
  const evLoss = graded.evLoss ?? null
  const rec: PfDecisionRec = {
    d: now,
    m: mode,
    sp: x.spot,
    h: hero,
    s: st.street,
    sit: situationOf(st, hero, spotRoles(x.spot)?.aggressor ?? null),
    lk: leakOf(facing, taken.kind, best.kind, evLoss, potBb),
    fb: facing,
    ht: handType(x.heroCards, st.board),
    a: taken.kind,
    b: best.kind,
    l: evLoss === null ? null : Math.round(evLoss * 1000) / 1000,
    p: r2(potBb),
  }
  const as = sizeOf(taken, st, hero, potNow)
  const bs = sizeOf(best, st, hero, potNow)
  if (as !== undefined) rec.as = as
  if (bs !== undefined) rec.bs = bs
  if (x.hand !== undefined) rec.k = x.hand
  return rec
}

// ---------- Aggregation (the weak-spots page) ----------

/** Rows with fewer decisions than this are shown but marked as too few to trust, and sorted last. */
export const MIN_TRUST = 8

export interface Summary {
  /** Decisions, and those with EVs. */
  n: number
  evN: number
  /** EV lost per decision with EVs, bb, and as a share of the pot. */
  perDec: number
  potShare: number
}

export function summarize(recs: readonly PfDecisionRec[]): Summary {
  const ev = recs.filter((r) => r.l !== null)
  const lost = ev.reduce((s, r) => s + r.l!, 0)
  return {
    n: recs.length,
    evN: ev.length,
    perDec: ev.length ? lost / ev.length : 0,
    potShare: ev.length ? ev.reduce((s, r) => s + r.l! / Math.max(1, r.p), 0) / ev.length : 0,
  }
}

export interface GroupRow extends Summary {
  key: string
  /** Total EV lost, bb. */
  lost: number
  /** The most common leak in the group (null when it has none). */
  topLeak: LeakKey | null
  topLeakN: number
  few: boolean
  recs: PfDecisionRec[]
}

function topOf<K extends string>(xs: readonly K[]): [K, number] | null {
  const counts = new Map<K, number>()
  for (const x of xs) counts.set(x, (counts.get(x) ?? 0) + 1)
  let best: [K, number] | null = null
  for (const [k, n] of counts) if (!best || n > best[1]) best = [k, n]
  return best
}

const leakList = (recs: readonly PfDecisionRec[]) => recs.map((r) => r.lk).filter((k): k is LeakKey => k !== null && k !== 'fine')

/** Too-few rows last; within each part, the larger `score` first. */
function rank<T extends { few: boolean }>(rows: T[], score: (r: T) => number): T[] {
  return rows.sort((a, b) => Number(a.few) - Number(b.few) || score(b) - score(a))
}

/**
 * Decisions grouped by `keyOf`, ranked by EV lost per decision. A row is too few to trust with
 * fewer than MIN_TRUST decisions with EVs (its EV numbers rest on those).
 */
export function groupRows(recs: readonly PfDecisionRec[], keyOf: (r: PfDecisionRec) => string): GroupRow[] {
  const groups = new Map<string, PfDecisionRec[]>()
  for (const r of recs) {
    const k = keyOf(r)
    let g = groups.get(k)
    if (!g) groups.set(k, (g = []))
    g.push(r)
  }
  const rows = [...groups].map(([key, list]): GroupRow => {
    const s = summarize(list)
    const top = topOf(leakList(list))
    return { key, ...s, lost: s.perDec * s.evN, topLeak: top?.[0] ?? null, topLeakN: top?.[1] ?? 0, few: s.evN < MIN_TRUST, recs: list }
  })
  return rank(rows, (r) => r.perDec)
}

export interface LeakRow {
  leak: LeakKey
  /** Times it happened, out of the decisions where it could have (with EVs). */
  n: number
  of: number
  share: number
  /** Total and average EV lost, bb. */
  lost: number
  avg: number
  /** The hand types it happens with most (up to two), with counts. */
  handTypes: { type: HandType; n: number }[]
  few: boolean
  recs: PfDecisionRec[]
}

const AGG_KINDS: readonly PfKind[] = ['bet', 'raise', 'allin']
/** Whether a decision is one where `leak` could have happened. */
export function couldLeak(r: PfDecisionRec, leak: LeakKey): boolean {
  const pos = LEAK_POSITION[leak]
  return pos === 'facing' ? r.fb : pos === 'open' ? !r.fb : AGG_KINDS.includes(r.a)
}

/** The leaks that happened, ranked by total EV lost; too-few rows (fewer than MIN_TRUST times) last. */
export function leakRows(recs: readonly PfDecisionRec[]): LeakRow[] {
  const ev = recs.filter((r) => r.l !== null)
  const rows: LeakRow[] = []
  for (const leak of LEAKS) {
    const hits = ev.filter((r) => r.lk === leak)
    if (!hits.length) continue
    const of = ev.filter((r) => couldLeak(r, leak)).length
    const lost = hits.reduce((s, r) => s + r.l!, 0)
    const types = HAND_TYPES.map((type) => ({ type, n: hits.filter((r) => r.ht === type).length }))
      .filter((t) => t.n > 0)
      .sort((a, b) => b.n - a.n)
      .slice(0, 2)
    rows.push({ leak, n: hits.length, of, share: of ? hits.length / of : 0, lost, avg: lost / hits.length, handTypes: types, few: hits.length < MIN_TRUST, recs: hits })
  }
  return rank(rows, (r) => r.lost)
}

export interface DrillPreset {
  drill: 'single' | 'full'
  spots: string[]
  seats: ('oop' | 'ip')[]
  streets: TrainStreet[]
}

/**
 * Drill settings aimed at a set of decisions: their spots (up to three, the costliest first),
 * seats and streets. Single decisions cover the flop and turn only, so river-only rows open full
 * hands in the same spots instead.
 */
export function drillPreset(recs: readonly PfDecisionRec[]): DrillPreset {
  const bySpot = new Map<string, number>()
  for (const r of recs) bySpot.set(r.sp, (bySpot.get(r.sp) ?? 0) + (r.l ?? 0) + 1e-6)
  const spots = [...bySpot].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([s]) => s)
  const seats = (['oop', 'ip'] as const).filter((s) => recs.some((r) => r.h === (s === 'oop' ? 0 : 1)))
  const streets = (['flop', 'turn'] as const).filter((s) => recs.some((r) => r.s === s))
  return { drill: streets.length ? 'single' : 'full', spots, seats: seats.length ? [...seats] : ['oop', 'ip'], streets: streets.length ? [...streets] : ['flop'] }
}
