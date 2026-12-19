#!/usr/bin/env node
// Validates postflop library files against FORMAT.md, and doubles as the reference decoder.
//
//   node engine/postflop/validate.mjs DIR            every <flop>.bin.zst in DIR and its EV sidecar
//                                                    DIR/ev/<flop>/, plus DIR/index.json if present
//   node engine/postflop/validate.mjs DIR --summary  also prints the root strategy decoded from each file
//                                                    and the strategy and action EVs of a few root hands
//   --allow-missing: index entries whose files are not in DIR are accepted (an index merged with earlier runs)
//   --allow-no-ev: solve records without an EV sidecar (solved with --ev-unit 0) are accepted
//
// The flop-root EV check needs the ranges: they come from index.json's spot (its `weights`, or the
// preflop solution under public/data/preflop/), so it is skipped when DIR has no index.json.
//
// Needs Node 23.8 or later (zlib zstd). Exit status 1 if anything fails.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

const RANKS = '23456789TJQKA'
const SUITS = 'cdhs' // card id = rank * 4 + suit
const cardName = (c) => RANKS[c >> 2] + SUITS[c & 3]
const parseBoard = (s) =>
  s.match(/../g).map((t) => RANKS.indexOf(t[0]) * 4 + SUITS.indexOf(t[1]))
const KINDS = ['Fold', 'Check', 'Call', 'Bet', 'Raise', 'AllIn']
const TAG = { DECISION: 0, TURN: 1, RIVER: 2, TERMINAL: 3 }
const EV_MISSING = -32768

/** Decodes a library file into { header, root }, where nodes are plain objects. */
export function decode(buf) {
  let o = 0
  const u8 = () => buf[o++]
  const u16 = () => {
    const v = buf.readUInt16LE(o)
    o += 2
    return v
  }
  const u32 = () => {
    const v = buf.readUInt32LE(o)
    o += 4
    return v
  }
  const magic = buf.subarray(0, 4).toString('latin1')
  o = 4
  if (magic !== 'GTOF') throw new Error(`bad magic ${JSON.stringify(magic)}`)
  const version = u8()
  if (version !== 1) throw new Error(`unsupported version ${version}`)
  const flop = [u8(), u8(), u8()]
  const pot = u32()
  const stack = u32()
  const hands = [0, 1].map(() => {
    const n = u16()
    const list = []
    for (let i = 0; i < n; i++) list.push([u8(), u8()])
    return list
  })
  const node = () => {
    const tag = u8()
    if (tag === TAG.TERMINAL) return { tag }
    if (tag === TAG.RIVER) return { tag }
    if (tag === TAG.TURN) {
      const n = u8()
      const cards = []
      for (let i = 0; i < n; i++) cards.push(u8())
      return { tag, cards, children: cards.map(() => node()) }
    }
    if (tag !== TAG.DECISION) throw new Error(`bad node tag ${tag} at byte ${o - 1}`)
    const player = u8()
    const nActions = u8()
    const actions = []
    for (let i = 0; i < nActions; i++) actions.push({ kind: u8(), amount: u32() })
    const n = hands[player].length
    const strategy = buf.subarray(o, o + nActions * n)
    o += nActions * n
    return { tag, player, actions, strategy, children: actions.map(() => node()) }
  }
  const root = node()
  if (o !== buf.length) throw new Error(`${buf.length - o} trailing bytes`)
  return { version, flop, pot, stack, hands, root }
}

/**
 * Decodes one EV sidecar chunk (decompressed): { kind, card, unit, count, values }, where `values`
 * holds every node's k × n table back to back (the byte planes joined into signed 16-bit values).
 */
export function decodeEv(buf) {
  const magic = buf.subarray(0, 4).toString('latin1')
  if (magic !== 'GTOE') throw new Error(`bad EV magic ${JSON.stringify(magic)}`)
  if (buf[4] !== 1) throw new Error(`unsupported EV version ${buf[4]}`)
  if (buf.length < 16 || (buf.length - 16) % 2) throw new Error(`bad EV chunk length ${buf.length}`)
  const kind = buf[5]
  const card = buf[6]
  const unit = buf.readFloatLE(8)
  const count = buf.readUInt32LE(12)
  const m = (buf.length - 16) / 2
  const values = new Int16Array(m)
  for (let i = 0; i < m; i++) values[i] = (buf[16 + i] | (buf[16 + m + i] << 8)) << 16 >> 16
  return { kind, card, unit, count, values }
}

/** 169-class name of a two-card hand, as in the preflop files ("AA", "AKs", "AKo"). */
function className(c1, c2) {
  const [hi, lo] = c1 >> 2 >= c2 >> 2 ? [c1, c2] : [c2, c1]
  if (hi >> 2 === lo >> 2) return RANKS[hi >> 2] + RANKS[lo >> 2]
  return RANKS[hi >> 2] + RANKS[lo >> 2] + ((hi & 3) === (lo & 3) ? 's' : 'o')
}

/** Both players' 169-class weights as the solver got them (plan.py rounds to 4 decimals), or null. */
function spotWeights(spot) {
  if (!spot) return null
  let names
  let classes
  if (spot.weights) {
    names = JSON.parse(readFileSync(new URL('../../public/data/preflop/6max-100bb-nl.json', import.meta.url), 'utf8')).hands
    classes = spot.weights
  } else {
    const url = new URL(`../../public/data/preflop/${spot.preflop}.json`, import.meta.url)
    if (!existsSync(url)) return null
    const pre = JSON.parse(readFileSync(url, 'utf8'))
    const entry = (pre.flops ?? []).find((f) => f.line === spot.line)
    if (!entry) return null
    names = pre.hands
    classes = [entry.ranges[entry.oop], entry.ranges[entry.ip]]
  }
  return classes.map((ws) => {
    const at = new Map(names.map((n, i) => [n, Math.min(1, Math.max(0, Math.round(ws[i] * 1e4) / 1e4))]))
    return (c1, c2) => at.get(className(c1, c2)) ?? 0
  })
}

/** Strategy-weighted EV of hand h at a decision node (chips), NaN if undefined. */
function handEv(node, n, h, ev, unit) {
  let s = 0
  let v = 0
  for (let a = 0; a < node.actions.length; a++) {
    const p = node.strategy[a * n + h]
    const x = ev[a * n + h]
    if (x === EV_MISSING) return NaN
    s += p
    v += p * x * unit
  }
  return s ? v / s : NaN
}

/**
 * Checks DIR/ev/<flop>/ against the decoded main file: one chunk for the flop and one per turn
 * card, node counts and table sizes as in the tree, the missing marker exactly on board-blocked
 * hands (and on whole hands the opponent cannot meet), fold EVs 0, finite strategy-weighted EVs
 * in a plausible range, and at the flop root the range-average EVs against the solver's (record.ev).
 */
function checkEv(dir, rec, g, weights, problems) {
  const evDir = join(dir, 'ev', rec.flop)
  if (!existsSync(evDir)) {
    problems.push(`EV sidecar ${join('ev', rec.flop)} is missing`)
    return null
  }
  // Decision nodes per chunk, in depth-first order.
  const chunks = new Map([['flop', { kind: 0, card: 255, nodes: [], board: g.flop }]])
  const walk = (node, chunk) => {
    if (node.tag === TAG.TURN) {
      node.cards.forEach((c, i) => {
        const name = cardName(c)
        if (!chunks.has(name)) chunks.set(name, { kind: 1, card: c, nodes: [], board: [...g.flop, c] })
        walk(node.children[i], chunks.get(name))
      })
      return
    }
    if (node.tag !== TAG.DECISION) return
    chunk.nodes.push(node)
    node.children.forEach((ch) => walk(ch, chunk))
  }
  walk(g.root, chunks.get('flop'))

  const expected = new Set([...chunks.keys()].map((k) => `${k}.zst`))
  for (const f of readdirSync(evDir)) if (!expected.has(f)) problems.push(`unexpected EV file ${f}`)
  const bound = g.pot + 2 * g.stack
  let bytes = 0
  let cells = 0
  let undefinedHands = 0
  let foldCells = 0
  const rootEv = new Map() // flop-chunk node -> its EV table, for the root check
  for (const [name, chunk] of chunks) {
    const path = join(evDir, `${name}.zst`)
    if (!existsSync(path)) {
      problems.push(`EV chunk ${name}.zst is missing`)
      continue
    }
    bytes += statSync(path).size
    const ev = decodeEv(zstdDecompressSync(readFileSync(path)))
    if (ev.kind !== chunk.kind || ev.card !== chunk.card) problems.push(`${name}.zst: kind/card ${ev.kind}/${ev.card}`)
    if (ev.unit !== Math.fround(rec.evUnit)) problems.push(`${name}.zst: unit ${ev.unit} != record ${rec.evUnit}`)
    if (ev.count !== chunk.nodes.length) {
      problems.push(`${name}.zst: ${ev.count} nodes, the tree has ${chunk.nodes.length}`)
      continue
    }
    const total = chunk.nodes.reduce((s, nd) => s + nd.actions.length * g.hands[nd.player].length, 0)
    if (ev.values.length !== total) {
      problems.push(`${name}.zst: ${ev.values.length} values, the tree needs ${total}`)
      continue
    }
    let o = 0
    for (const node of chunk.nodes) {
      const hands = g.hands[node.player]
      const n = hands.length
      const k = node.actions.length
      const t = ev.values.subarray(o, o + k * n)
      o += k * n
      cells += k * n
      if (name === 'flop') rootEv.set(node, t)
      for (let h = 0; h < n; h++) {
        const [c1, c2] = hands[h]
        const blocked = chunk.board.includes(c1) || chunk.board.includes(c2)
        let missing = 0
        for (let a = 0; a < k; a++) if (t[a * n + h] === EV_MISSING) missing++
        if (blocked) {
          if (missing !== k) problems.push(`${name}: a board-blocked hand has an EV`)
          continue
        }
        if (missing === k) {
          undefinedHands++
          continue
        }
        if (missing) problems.push(`${name}: a hand has EVs for some actions only`)
        for (let a = 0; a < k; a++) {
          const x = t[a * n + h]
          if (node.actions[a].kind === 0) {
            foldCells++
            if (x !== 0) problems.push(`${name}: fold EV ${(x * ev.unit).toFixed(1)} is not 0`)
          } else if (Math.abs(x * ev.unit) > bound) problems.push(`${name}: EV ${(x * ev.unit).toFixed(1)} outside ±${bound}`)
        }
        const avg = handEv(node, n, h, t, ev.unit)
        const sum = node.actions.reduce((s, _, a) => s + node.strategy[a * n + h], 0)
        if (sum && !Number.isFinite(avg)) problems.push(`${name}: strategy-weighted EV is not finite`)
      }
    }
  }
  if (bytes !== rec.evBytes) problems.push(`EV sidecar is ${bytes} bytes, record says ${rec.evBytes}`)

  // Flop root: OOP's range-average EV straight from the root table; IP's from its tables after
  // each OOP action, weighted by how often OOP takes it against each IP hand (card removal).
  let root = null
  const r = g.root
  if (weights && rootEv.has(r)) {
    const [h0, h1] = g.hands
    const w0 = h0.map(([a, b]) => weights[0](a, b))
    const w1 = h1.map(([a, b]) => weights[1](a, b))
    const disjoint = (x, y) => x[0] !== y[0] && x[0] !== y[1] && x[1] !== y[0] && x[1] !== y[1]
    const n0 = h0.length
    const k = r.actions.length
    const strat = (node, n, h) => {
      const s = node.actions.map((_, a) => node.strategy[a * n + h])
      const tot = s.reduce((x, y) => x + y, 0) || 1
      return s.map((x) => x / tot)
    }
    let num = 0
    let den = 0
    for (let i = 0; i < n0; i++) {
      if (!w0[i]) continue
      let o = 0
      for (let j = 0; j < h1.length; j++) if (disjoint(h0[i], h1[j])) o += w1[j]
      const e = handEv(r, n0, i, rootEv.get(r), rec.evUnit)
      if (!Number.isFinite(e)) problems.push('root: a hand in the range has no EV')
      num += w0[i] * o * e
      den += w0[i] * o
    }
    root = { oop: num / den, ip: NaN }
    const kids = r.children
    if (kids.every((c) => c.tag === TAG.DECISION && c.player === 1 && rootEv.has(c))) {
      const s0 = h0.map((_, i) => strat(r, n0, i))
      const n1 = h1.length
      num = 0
      den = 0
      for (let j = 0; j < n1; j++) {
        if (!w1[j]) continue
        const reach = new Array(k).fill(0)
        let o = 0
        for (let i = 0; i < n0; i++) {
          if (!w0[i] || !disjoint(h0[i], h1[j])) continue
          o += w0[i]
          for (let a = 0; a < k; a++) reach[a] += w0[i] * s0[i][a]
        }
        if (!o) continue
        let e = 0
        for (let a = 0; a < k; a++) if (reach[a]) e += (reach[a] / o) * handEv(kids[a], n1, j, rootEv.get(kids[a]), rec.evUnit)
        if (!Number.isFinite(e)) problems.push('root: an IP hand in the range has no EV')
        num += w1[j] * o * e
        den += w1[j] * o
      }
      root.ip = num / den
    }
    // Strategies are rounded to 1/255 and EVs to the unit: allow a little more than that noise.
    const tol = 0.05 + 0.002 * g.pot
    if (Math.abs(root.oop - rec.ev[0]) > tol) problems.push(`root OOP EV ${root.oop.toFixed(2)} != solver ${rec.ev[0]}`)
    if (Number.isFinite(root.ip) && Math.abs(root.ip - rec.ev[1]) > tol) problems.push(`root IP EV ${root.ip.toFixed(2)} != solver ${rec.ev[1]}`)
  }
  return { bytes, cells, undefinedHands, foldCells, chunks: chunks.size, root, rootTable: rootEv.get(r) }
}

function check(file, record, dir, weights) {
  const raw = zstdDecompressSync(readFileSync(file))
  const g = decode(raw)
  const problems = []
  const want = parseBoard(record.flop)
  if (g.flop.join() !== want.join()) problems.push(`board ${g.flop.map(cardName).join('')} != ${record.flop}`)
  if (g.pot !== record.pot || g.stack !== record.stack) problems.push('pot/stack differ from the record')
  if (g.hands[0].length !== record.hands[0] || g.hands[1].length !== record.hands[1])
    problems.push('hand counts differ from the record')
  if (raw.length !== record.export.rawBytes) problems.push(`raw size ${raw.length} != ${record.export.rawBytes}`)
  if (statSync(file).size !== record.export.bytes) problems.push('file size differs from the record')
  for (const p of [0, 1]) {
    const seen = new Set()
    for (const [a, b] of g.hands[p]) {
      if (a >= b || b > 51) problems.push(`player ${p}: bad hand ${a},${b}`)
      if (seen.has(a * 64 + b)) problems.push(`player ${p}: duplicate hand`)
      seen.add(a * 64 + b)
    }
  }
  if (g.root.tag !== TAG.DECISION || g.root.player !== 0) problems.push('root is not an OOP decision')

  const count = { flopNodes: 0, turnNodes: 0, turnChanceNodes: 0, riverCuts: 0, terminals: 0, cells: 0 }
  let worstSum = 0
  const walk = (node, board, street) => {
    if (node.tag === TAG.TERMINAL) return count.terminals++
    if (node.tag === TAG.RIVER) {
      if (street !== 'turn') problems.push('river cut before the turn')
      return count.riverCuts++
    }
    if (node.tag === TAG.TURN) {
      count.turnChanceNodes++
      if (street !== 'flop') problems.push('turn deal after the flop')
      const expected = 52 - 3
      if (node.cards.length !== expected) problems.push(`turn deal lists ${node.cards.length} cards, expected ${expected}`)
      if (node.cards.some((c) => board.includes(c) || c > 51)) problems.push('turn deal includes a board card')
      node.children.forEach((ch, i) => walk(ch, [...board, node.cards[i]], 'turn'))
      return
    }
    if (street === 'flop') count.flopNodes++
    else count.turnNodes++
    const hands = g.hands[node.player]
    const n = hands.length
    const k = node.actions.length
    count.cells += k * n
    for (const a of node.actions) {
      if (a.kind > 5) problems.push(`bad action kind ${a.kind}`)
      if (a.kind >= 3 && a.amount <= 0) problems.push(`${KINDS[a.kind]} with amount ${a.amount}`)
      if (a.kind < 3 && a.amount !== 0) problems.push(`${KINDS[a.kind]} with amount ${a.amount}`)
    }
    for (let h = 0; h < n; h++) {
      const [c1, c2] = hands[h]
      const blocked = board.includes(c1) || board.includes(c2)
      let sum = 0
      for (let a = 0; a < k; a++) sum += node.strategy[a * n + h]
      if (blocked) {
        if (sum !== 0) problems.push('blocked combo has a strategy')
      } else {
        worstSum = Math.max(worstSum, Math.abs(sum - 255))
        if (Math.abs(sum - 255) > Math.ceil(k / 2)) problems.push(`strategy sums to ${sum}/255`)
      }
    }
    node.children.forEach((ch) => walk(ch, board, street))
  }
  walk(g.root, g.flop, 'flop')
  for (const key of Object.keys(count))
    if (count[key] !== record.export[key]) problems.push(`${key}: decoded ${count[key]}, record says ${record.export[key]}`)
  let ev = null
  if (record.evBytes !== undefined) ev = checkEv(dir, record, g, weights, problems)
  else if (!allowNoEv) problems.push('no EV sidecar (pass --allow-no-ev to accept)')
  return { problems: [...new Set(problems)], g, count, worstSum, ev }
}

function rootSummary(g) {
  const r = g.root
  const n = g.hands[0].length
  const names = r.actions.map((a) => (a.kind >= 3 ? `${KINDS[a.kind]} ${a.amount}` : KINDS[a.kind]))
  // Unweighted average over the OOP hands (the file has no range weights); for a quick look only.
  return names
    .map((name, a) => {
      let s = 0
      for (let h = 0; h < n; h++) s += r.strategy[a * n + h]
      return `${name} ${((100 * s) / (255 * n)).toFixed(1)}%`
    })
    .join(' | ')
}

/** A few root hands: strategy and per-action EVs, for eyeballing that in-support actions tie. */
function rootHands(g, table, unit) {
  const r = g.root
  const hands = g.hands[0]
  const n = hands.length
  const names = r.actions.map((a) => (a.kind >= 3 ? `${KINDS[a.kind]} ${a.amount}` : KINDS[a.kind]))
  const out = []
  for (const h of [0, 1, 2, 3, 4].map((i) => Math.floor(((2 * i + 1) * n) / 10))) {
    const parts = names.map((name, a) => {
      const x = table[a * n + h]
      return `${name} ${((100 * r.strategy[a * n + h]) / 255).toFixed(0)}% ${x === EV_MISSING ? '-' : (x * unit).toFixed(1)}`
    })
    out.push(`${cardName(hands[h][0])}${cardName(hands[h][1])}: ${parts.join(' | ')}`)
  }
  return out
}

const dir = process.argv[2]
const summary = process.argv.includes('--summary')
const allowMissing = process.argv.includes('--allow-missing')
const allowNoEv = process.argv.includes('--allow-no-ev')
if (import.meta.main) main()

function main() {
  if (!dir) {
    console.error('usage: validate.mjs DIR [--summary] [--allow-missing] [--allow-no-ev]')
    process.exit(2)
  }
  let failed = 0
  const records = readdirSync(dir)
    .filter((f) => f.endsWith('.json') && !['index.json'].includes(f) && !f.endsWith('.failed.json') && !f.endsWith('.meta.json'))
    .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')))
    .filter((r) => r.file)
  const indexPath = join(dir, 'index.json')
  const idx = existsSync(indexPath) ? JSON.parse(readFileSync(indexPath, 'utf8')) : null
  let weights = null
  try {
    weights = spotWeights(idx?.spot)
  } catch (e) {
    console.log(`note: no ranges for the root EV check (${e.message})`)
  }
  if (!weights) console.log('note: the flop-root EV check is skipped (no index.json with a known spot in DIR)')
  for (const rec of records) {
    try {
      const { problems, g, count, worstSum, ev } = check(join(dir, rec.file), rec, dir, weights)
      const status = problems.length ? 'FAIL' : 'OK  '
      if (problems.length) failed++
      const evText = !ev
        ? ', no EV sidecar'
        : `, EV ${ev.chunks} chunks ${(ev.bytes / 1e6).toFixed(2)} MB (${(ev.bytes / rec.export.bytes).toFixed(2)}x), ` +
          `${ev.undefinedHands} undefined hand-nodes` +
          (ev.root ? `, root EV ${ev.root.oop.toFixed(2)}/${ev.root.ip.toFixed(2)} vs solver ${rec.ev[0]}/${rec.ev[1]}` : '')
      console.log(
        `${status} ${rec.flop}: ${count.flopNodes} flop + ${count.turnNodes} turn nodes, ${count.cells} cells, ` +
          `max rounding ${worstSum}/255, ${(rec.export.bytes / 1e6).toFixed(2)} MB` + evText +
          (problems.length ? `\n     ${problems.slice(0, 8).join('\n     ')}` : ''),
      )
      if (summary) console.log(`     root (unweighted): ${rootSummary(g)}`)
      if (summary && ev?.rootTable) for (const line of rootHands(g, ev.rootTable, rec.evUnit)) console.log(`     ${line}`)
    } catch (e) {
      failed++
      console.log(`FAIL ${rec.flop}: ${e.message}`)
    }
  }
  if (idx) {
    const problems = []
    if (idx.version !== 1) problems.push('index version')
    for (const f of idx.flops ?? []) {
      const p = join(dir, f.file)
      if (!existsSync(p)) {
        if (!allowMissing) problems.push(`index lists ${f.file}, which is missing`)
      } else if (statSync(p).size !== f.bytes) problems.push(`${f.file}: size differs from index`)
      if ((f.evBytes === undefined) !== (f.evUnit === undefined)) problems.push(`${f.flop}: evBytes and evUnit must come together`)
      if (f.evBytes === undefined) continue
      const evDir = join(dir, 'ev', f.flop)
      if (!existsSync(evDir)) {
        if (!allowMissing) problems.push(`index lists an EV sidecar for ${f.flop}, which is missing`)
        continue
      }
      const size = readdirSync(evDir).reduce((s, x) => s + statSync(join(evDir, x)).size, 0)
      if (size !== f.evBytes) problems.push(`${f.flop}: EV sidecar size ${size} differs from index ${f.evBytes}`)
    }
    for (const r of records) {
      const e = (idx.flops ?? []).find((f) => f.flop === r.flop)
      if (!e) problems.push(`${r.flop} is not in the index`)
      else if (e.evBytes !== r.evBytes || e.evUnit !== r.evUnit) problems.push(`${r.flop}: index EV fields differ from the record`)
    }
    if (problems.length) failed++
    console.log(`${problems.length ? 'FAIL' : 'OK  '} index.json: ${idx.flops?.length ?? 0} flops` + (problems.length ? `\n     ${problems.join('\n     ')}` : ''))
  }
  if (!records.length) {
    console.log('no solved flops found')
    failed++
  }
  process.exit(failed ? 1 : 0)
}
