#!/usr/bin/env node
// Validates postflop library files against FORMAT.md, and doubles as the reference decoder.
//
//   node engine/postflop/validate.mjs DIR            every <flop>.bin.zst in DIR, plus DIR/index.json if present
//   node engine/postflop/validate.mjs DIR --summary  also prints the root strategy decoded from each file
//   --allow-missing: index entries whose file is not in DIR are accepted (an index merged with earlier runs)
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

function check(file, record) {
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
  return { problems: [...new Set(problems)], g, count, worstSum }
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

const dir = process.argv[2]
if (!dir) {
  console.error('usage: validate.mjs DIR [--summary]')
  process.exit(2)
}
const summary = process.argv.includes('--summary')
const allowMissing = process.argv.includes('--allow-missing')
let failed = 0
const records = readdirSync(dir)
  .filter((f) => f.endsWith('.json') && !['index.json'].includes(f) && !f.endsWith('.failed.json') && !f.endsWith('.meta.json'))
  .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')))
  .filter((r) => r.file)
for (const rec of records) {
  try {
    const { problems, g, count, worstSum } = check(join(dir, rec.file), rec)
    const status = problems.length ? 'FAIL' : 'OK  '
    if (problems.length) failed++
    console.log(
      `${status} ${rec.flop}: ${count.flopNodes} flop + ${count.turnNodes} turn nodes, ${count.cells} cells, ` +
        `max rounding ${worstSum}/255, ${(rec.export.bytes / 1e6).toFixed(2)} MB` +
        (problems.length ? `\n     ${problems.slice(0, 8).join('\n     ')}` : ''),
    )
    if (summary) console.log(`     root (unweighted): ${rootSummary(g)}`)
  } catch (e) {
    failed++
    console.log(`FAIL ${rec.flop}: ${e.message}`)
  }
}
const indexPath = join(dir, 'index.json')
if (existsSync(indexPath)) {
  const idx = JSON.parse(readFileSync(indexPath, 'utf8'))
  const problems = []
  if (idx.version !== 1) problems.push('index version')
  for (const f of idx.flops ?? []) {
    const p = join(dir, f.file)
    if (!existsSync(p)) {
      if (!allowMissing) problems.push(`index lists ${f.file}, which is missing`)
      continue
    }
    if (statSync(p).size !== f.bytes) problems.push(`${f.file}: size differs from index`)
  }
  for (const r of records) if (!(idx.flops ?? []).some((f) => f.flop === r.flop)) problems.push(`${r.flop} is not in the index`)
  if (problems.length) failed++
  console.log(`${problems.length ? 'FAIL' : 'OK  '} index.json: ${idx.flops?.length ?? 0} flops` + (problems.length ? `\n     ${problems.join('\n     ')}` : ''))
}
if (!records.length) {
  console.log('no solved flops found')
  failed++
}
process.exit(failed ? 1 : 0)
