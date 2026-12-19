# engine — solver proof run

Results from the GitHub-runner flop benchmarks are in [BENCHMARKS.md](BENCHMARKS.md).

Native pre-solve CLI and single-threaded WASM re-solver, both built on
[b-inary/postflop-solver](https://github.com/b-inary/postflop-solver) (AGPL-3.0-or-later),
pinned to upstream commit `9d1509fe5077d019825f833eed04b16d342dfda1` (2023-10-01, unmodified).

| Path | What |
| --- | --- |
| `spot-core/` | Shared wrapper: spot description, tree stats, solve loop, root-strategy extraction |
| `solver-cli/` | Native binary (rayon + bincode + zstd features): benchmarks, export sizing, cross-check, `solve` for the postflop library |
| `postflop/` | Postflop library pipeline: spot files from the preflop solution, flop subset, batch solves, export format, validator ([postflop/README.md](postflop/README.md)) |
| `river-wasm/` | `cdylib` for `wasm32-unknown-unknown` (no rayon), wasm-bindgen API, Node driver `run-node.mjs` |
| `spots/srp_btn_vs_bb.ranges` | Placeholder BTN-open / BB-defend ranges (benchmark only) |
| `spots/postflop_spots.json` | Placeholder narrowed river/turn spots and bet trees for the WASM runs |
| `scripts/` | `bench_native.sh`, `bench_all_native.sh`, `build_wasm.sh` |
| `out/` | Logs of the runs (git-ignored) |

## Toolchain notes

- Stable Rust 1.100.1, target `wasm32-unknown-unknown`. No nightly needed (the solver's
  `custom-alloc` feature is the only nightly-only part and is not used).
- `.cargo/config.toml` pins `SDKROOT` to `MacOSX26.5.sdk`: on this machine `xcrun` defaults to
  the 27.0 SDK, which the installed linker cannot read. The file is git-ignored because it is
  specific to that Mac; other machines do not need it.
- `solver-cli/Cargo.toml` pins `bincode` and `bincode_derive` to `=2.0.0-rc.3`. Upstream asks for
  `"2.0.0-rc.3"`, which Cargo now resolves to 2.0.1, and upstream does not compile against it.
- Tools installed with cargo: `wasm-bindgen-cli 0.2.130` (must equal the `wasm-bindgen` crate
  version in `river-wasm/Cargo.toml`) and `wasm-opt 0.133.0`.

All commands below are run from `engine/` after
`export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"`.

## Native

```sh
cargo build --release                      # builds solver-cli only (default member)

./target/release/solver-cli ranges         # combo counts of the placeholder ranges

# Memory estimates only (tree build, no allocation), all six flop x tree combinations
for t in lean medium; do for f in Qs8h3d Ks9s4s Td9d6h; do
  ./target/release/solver-cli bench --flop $f --tree $t --estimate-only; done; done

# One flop benchmark under /usr/bin/time -l (peak RSS), log in out/.
# --compress off|on|auto ; runs whose estimate exceeds --limit-gb (default 4.5) are skipped.
# --export: flop+turn strategies as u8 per (combo, action), raw + zstd sizes.
# --save:   the library's own bincode file truncated to the turn, raw + zstd sizes.
scripts/bench_native.sh Ks9s4s lean --compress off --export out/export --save out/save

# The whole matrix (about an hour; needs roughly 5 GB of genuinely free RAM)
scripts/bench_all_native.sh

# Exact export shape without solving (node/cell counts, raw bytes; tens to hundreds of MB RSS)
./target/release/solver-cli bench --flop Qs8h3d --tree lean --shape-only

# gzip comparison for the export blobs
for f in out/export/*.bin; do echo "$f $(gzip -9 -c $f | wc -c)"; done

# Small turn-start solves with the full ranges (4-card board), and thread scaling
./target/release/solver-cli bench --flop Qs8h3d2c --tree lean --compress off
for n in 1 2 4 6; do ./target/release/solver-cli bench --flop Qs8h3d2c --tree medium --compress off --threads $n; done
```

`bench_native.sh` has a watchdog: it samples `vm_stat` every 5 s and kills the solver if the
system swaps out more than `SWAP_LIMIT_MB` (default 1024) during the run.

Trees (`solver-cli/src/main.rs`, `tree_sizes`), 1bb = 10 chips, pot 55, stack 975,
add-all-in threshold 1.5, force-all-in threshold 0.15, merging threshold 0.1:

- `lean`: flop 33%/75%, turn 66%, river 75%, raise 3x.
- `medium`: flop 33%/75%, turn 50%/100%, river 50%/100%, raise 3x.

## WASM

```sh
scripts/build_wasm.sh                              # cargo build + wasm-bindgen + wasm-opt, prints sizes
node river-wasm/run-node.mjs --all                 # 3 river spots + 1 turn spot x lean/medium/rich trees
node river-wasm/run-node.mjs --spot R1 --tree rich # one spot, JSON
node river-wasm/run-node.mjs --crosscheck R1 lean  # WASM vs native (6 threads and 1 thread)
node river-wasm/run-node.mjs --crosscheck T1 lean
```

Exported functions (`river-wasm/pkg/river_wasm.d.ts`): `solve_spot(oopRange, ipRange, board, pot,
stack, flopBet, flopRaise, turnBet, turnRaise, riverBet, riverRaise, targetPctPot, maxIterations,
compress)`, `solve_spot_weights(...)` (1326-element weight arrays, board as card IDs) and
`range_to_weights(range)`. The result object has `actions`, `handNames`, `hands`, `weights`,
`strategy` (`strategy[action * hands.length + hand]`), `frequencies`, `ev`, `equity`,
`exploitability`, `exploitabilityPctPot`, `iterations`, `memoryEstimate`; call `.free()` on it.
`pkg/` is the `--target web` ES module; `run-node.mjs` loads the same files under Node.

`build_wasm.sh` builds with WebAssembly SIMD (`-C target-feature=+simd128`, about 30% faster turn
solves; every current browser has it). `RiverSolver` (the site's live solver) stores turn trees in
32 bits unless they need more than 500 MB, then in 16 bits; 32-bit is about a third faster and a
typical turn tree is about 40 MB. Timings on real library spots:
`LIVE_BENCH=1 LIVE_BENCH_TURN=1 npx vitest run src/postflop/solveBench.test.ts --silent=false`.
