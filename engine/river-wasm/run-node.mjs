// Node driver for the single-threaded WASM solver (river-wasm/pkg, built by scripts/build_wasm.sh).
//
//   node river-wasm/run-node.mjs --all                 one fresh process per spot x tree, prints a table
//   node river-wasm/run-node.mjs --spot R1 --tree rich one spot in this process, prints JSON
//   node river-wasm/run-node.mjs --crosscheck R1 lean  WASM vs native CLI on the identical spot
//
// Options: --target-pct 0.3  --max-iter 1000  --repeats 3  --wasm <path to .wasm>  --compress
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const argv = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : dflt;
};
const flag = (name) => argv.includes(`--${name}`);

const cfg = JSON.parse(await readFile(join(root, 'spots/postflop_spots.json'), 'utf8'));
const targetPct = Number(opt('target-pct', '0.3'));
const maxIter = Number(opt('max-iter', '1000'));
const compress = flag('compress');
const wasmPath = opt('wasm', join(here, 'pkg/river_wasm_bg.wasm'));

function spotArgs(spot, tree) {
  return [spot.oop, spot.ip, spot.board, spot.pot, spot.stack, '', '',
    tree.turn_bet, tree.turn_raise, tree.river_bet, tree.river_raise, targetPct, maxIter, compress];
}

function pick(res) {
  const out = {
    iterations: res.iterations,
    exploitability: res.exploitability,
    exploitability_pct_pot: res.exploitabilityPctPot,
    player: res.player,
    actions: res.actions,
    frequencies: Array.from(res.frequencies),
    ev: Array.from(res.ev),
    equity: Array.from(res.equity),
    num_hands: Array.from(res.numHands),
    memory_estimate: res.memoryEstimate,
    hands: res.handNames,
    weights: Array.from(res.weights),
    strategy: Array.from(res.strategy),
  };
  res.free();
  return out;
}

async function runOne(spotId, treeName, repeats) {
  const spot = cfg.spots.find((s) => s.id === spotId);
  const tree = cfg.trees[treeName];
  if (!spot || !tree) throw new Error(`unknown spot/tree ${spotId}/${treeName}`);
  const mod = await import('./pkg/river_wasm.js');
  const bytes = await readFile(wasmPath);
  const t0 = performance.now();
  const wasm = await mod.default({ module_or_path: bytes });
  const instantiateMs = performance.now() - t0;
  const memStart = wasm.memory.buffer.byteLength;

  const args = spotArgs(spot, tree);
  let t = performance.now();
  const first = pick(mod.solve_spot(...args));
  const coldMs = performance.now() - t;
  const memAfterFirst = wasm.memory.buffer.byteLength;

  const warm = [];
  for (let i = 0; i < repeats; i++) {
    t = performance.now();
    pick(mod.solve_spot(...args));
    warm.push(performance.now() - t);
  }
  warm.sort((a, b) => a - b);

  // exercise the weight-array entry point once and make sure it agrees
  const ow = mod.range_to_weights(spot.oop);
  const iw = mod.range_to_weights(spot.ip);
  const cards = [];
  for (let i = 0; i < spot.board.length; i += 2) {
    cards.push('23456789TJQKA'.indexOf(spot.board[i]) * 4 + 'cdhs'.indexOf(spot.board[i + 1]));
  }
  const viaWeights = pick(mod.solve_spot_weights(ow, iw, new Uint8Array(cards), ...args.slice(3)));
  let apiDiff = 0;
  for (let i = 0; i < first.strategy.length; i++) apiDiff = Math.max(apiDiff, Math.abs(first.strategy[i] - viaWeights.strategy[i]));

  return {
    spot: spotId, tree: treeName, street: spot.street, board: spot.board, pot: spot.pot, stack: spot.stack,
    wasm_file: wasmPath, wasm_bytes: bytes.length, target_pct: targetPct,
    instantiate_ms: instantiateMs, cold_ms: coldMs, warm_ms_median: warm.length ? warm[Math.floor(warm.length / 2)] : null,
    wasm_memory_start: memStart, wasm_memory_after_first: memAfterFirst, wasm_memory_end: wasm.memory.buffer.byteLength,
    node_max_rss: process.resourceUsage().maxRSS * 1024,
    string_vs_weights_api_max_diff: apiDiff,
    ...first,
  };
}

function nativeSpot(spotId, treeName, extra = []) {
  const spot = cfg.spots.find((s) => s.id === spotId);
  const tree = cfg.trees[treeName];
  const out = execFileSync(join(root, 'target/release/solver-cli'), [
    'spot', '--oop', spot.oop, '--ip', spot.ip, '--board', spot.board, '--pot', String(spot.pot), '--stack', String(spot.stack),
    '--turn-bet', tree.turn_bet, '--turn-raise', tree.turn_raise, '--river-bet', tree.river_bet, '--river-raise', tree.river_raise,
    '--target-pct', String(targetPct), '--max-iter', String(maxIter), ...(compress ? ['--compress'] : []), ...extra,
  ], { maxBuffer: 1 << 28 });
  return JSON.parse(out.toString());
}

const mb = (b) => (b / 1048576).toFixed(1);
const pct = (a) => a.map((x) => (100 * x).toFixed(1) + '%').join(' / ');

if (flag('all')) {
  const rows = [];
  for (const spot of cfg.spots) {
    for (const treeName of Object.keys(cfg.trees)) {
      const repeats = spot.street === 'river' ? 3 : 1;
      const out = execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--spot', spot.id, '--tree', treeName,
        '--repeats', String(repeats), '--target-pct', String(targetPct), '--max-iter', String(maxIter), '--wasm', wasmPath,
        ...(compress ? ['--compress'] : [])], { maxBuffer: 1 << 28 });
      const r = JSON.parse(out.toString());
      rows.push(r);
      console.log(`${r.spot} ${r.street} ${r.board} tree=${r.tree} hands=${r.num_hands.join('/')} ` +
        `iters=${r.iterations} expl=${r.exploitability_pct_pot.toFixed(3)}%pot cold=${r.cold_ms.toFixed(0)}ms ` +
        `warm=${r.warm_ms_median === null ? 'n/a' : r.warm_ms_median.toFixed(0) + 'ms'} ` +
        `solverEst=${mb(r.memory_estimate)}MB wasmMem(after 1st)=${mb(r.wasm_memory_after_first)}MB wasmMem(end)=${mb(r.wasm_memory_end)}MB nodeRSS=${mb(r.node_max_rss)}MB`);
      console.log(`    root P${r.player}: ${r.actions.join(' / ')} = ${pct(r.frequencies)}; EV ${r.ev.map((x) => x.toFixed(2)).join('/')}; apiDiff=${r.string_vs_weights_api_max_diff}`);
    }
  }
  if (opt('json-out')) {
    const { writeFile } = await import('node:fs/promises');
    const slim = rows.map(({ hands, weights, strategy, ...rest }) => rest);
    await writeFile(opt('json-out'), JSON.stringify(slim, null, 1));
  }
} else if (flag('crosscheck')) {
  const i = argv.indexOf('--crosscheck');
  const spotId = argv[i + 1] ?? 'R1';
  const treeName = argv[i + 2] ?? 'lean';
  const w = await runOne(spotId, treeName, 0);
  for (const threads of ['6', '1']) {
    const n = nativeSpot(spotId, treeName, ['--threads', threads]);
    let maxDiff = 0, sumDiff = 0, cnt = 0;
    if (n.hands.join() !== w.hands.join()) throw new Error('hand lists differ');
    for (let k = 0; k < w.strategy.length; k++) {
      if (w.weights[k % w.hands.length] <= 0) continue;
      const d = Math.abs(w.strategy[k] - n.strategy[k]);
      maxDiff = Math.max(maxDiff, d); sumDiff += d; cnt++;
    }
    const freqDiff = Math.max(...w.frequencies.map((f, k) => Math.abs(f - n.frequencies[k])));
    console.log(`crosscheck ${spotId}/${treeName} WASM vs native(${n.threads} thread${n.threads > 1 ? 's' : ''}):`);
    console.log(`  iterations ${w.iterations} vs ${n.iterations}; exploitability ${w.exploitability.toFixed(6)} vs ${n.exploitability.toFixed(6)} chips`);
    console.log(`  actions ${JSON.stringify(w.actions)} vs ${JSON.stringify(n.actions)}`);
    console.log(`  root frequencies wasm   ${pct(w.frequencies)}`);
    console.log(`  root frequencies native ${pct(n.frequencies)}  (max freq diff ${freqDiff.toExponential(2)})`);
    console.log(`  per-(hand,action) strategy: max |diff| ${maxDiff.toExponential(2)}, mean |diff| ${(sumDiff / cnt).toExponential(2)} over ${cnt} cells`);
    console.log(`  time: wasm cold ${w.cold_ms.toFixed(0)} ms vs native ${n.ms.toFixed(0)} ms`);
    console.log(maxDiff < 1e-3 ? '  PASS (tolerance 1e-3)' : '  FAIL (tolerance 1e-3)');
    if (maxDiff >= 1e-3) process.exitCode = 1;
  }
} else {
  const r = await runOne(opt('spot', 'R1'), opt('tree', 'lean'), Number(opt('repeats', '3')));
  console.log(JSON.stringify(r));
}
