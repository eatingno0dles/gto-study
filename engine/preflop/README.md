# Preflop ranges (GTOpen)

Generates solved 6-max no-limit hold'em cash preflop ranges for the study site and exports them as one
JSON file per configuration: `public/data/preflop/<id>.json`, in the format specified in
[FORMAT.md](FORMAT.md).

The solver is [GTOpen](https://github.com/MatthewPDingle/GTOpen) (Apache-2.0), used unmodified as an
external program at a pinned commit. Nothing from GTOpen is copied into this repository.

| File | What it does |
| --- | --- |
| `GTOPEN_COMMIT` | The pinned GTOpen commit |
| `fetch_gtopen.sh` | Shallow, sparse checkout of that commit (about 270 MB instead of 1.1 GB), plus copying our dumper into GTOpen's `examples/` |
| `configs/<id>.json` | One solve: the GTOpen game config (`game`), build options, solve settings, export limits |
| `run.py` | Starts GTOpen's local server, builds and solves the game over its HTTP API, saves it, runs the dumper, then export, validate and summarize |
| `dump/gtostudy_dump.rs` | Rust program built against GTOpen's solver library: loads the save and writes every reached decision node (strategy, range, per-action EV) and terminal |
| `export.py` | Raw dump to the public JSON (version 1) |
| `validate.py` | Checks a public JSON file against FORMAT.md |
| `summarize.py` | Sanity numbers: RFI by seat, blind defence, responses to 3-bets, spot checks |
| `ci.json` | What a push to `preflop-gen` solves |

Python scripts use the standard library only.

## Pinned GTOpen

`5689234e74e517b7fc6a4f26d3c9fc51fa7f9300` (GTOpen 1.18.0, 3 December 2026; after the Apache-2.0
licence was added on 19 November 2026). Upstream CI (`cargo check` stable and 1.98, clippy, fmt) passed
on that commit. It is built for the CPU: `cargo build --release --locked -p server` and
`cargo build --release --locked -p solver --example gtostudy_dump`, with Rust stable. The build needs
one research file the solver crate embeds at compile time
(`research/preflop-evolution/behavior/pass3/evidence-metadata.json`); the sparse checkout keeps it.

## The game and tree

Both configurations use the same tree; only the rake differs.

| | |
| --- | --- |
| Players | 6: UTG, HJ, CO, BTN, SB, BB; 100bb each; blinds 0.5/1; no ante |
| Opens | 2.5bb from UTG, HJ, CO, BTN; 3bb from the SB. Raise or fold: **no limps** (see below) |
| 3-bets | 3x the open in position, 4x out of position (vs 2.5: 7.5 IP, 10 from the blinds; BB vs SB's 3: 9) |
| Squeezes | Same multipliers plus every caller's money (vs 2.5 and one caller: 10 IP, 12.5 OOP) |
| 4-bets | 2.3x in position, 2.7x out of position (vs 10: 23 IP; vs 7.5: 20.25 OOP); cold 4-bets allowed |
| 5-bets | All-in only (the raise cap is 4 raises, and any raise to 30% of the stack or more becomes all-in) |
| Calls | Allowed at every stage, including cold calls and over-calls |
| Rake | `6max-100bb-nl`: none. `6max-100bb-rake`: 5% capped at 3bb, no flop no drop |
| Tree size | 18,134 nodes, 8,461 decision nodes (24.5 MB of regret/strategy tables) |

These are GTOpen's own sizing rules from its built-in "6-max 100bb low-stakes" scenario (3x in position,
4x out of position, callers' money added to squeezes, 4-bets 2.3x/2.7x, the 30% jam rule), with that
scenario's second open size and its limps removed. GTOpen config fields: `open_raises [2.5]`,
`open_raises_by_seat` (SB `[3]`), `raise_mults [3]`, `raise_mults_oop [4]`, `fourbet_mults [2.3]`,
`fourbet_mults_oop [2.7]`, `caller_extra 1`, `max_raises 4`, `allin_threshold 0.30`, `limp false`.

**Why no SB limp.** GTOpen's `limp` switch is table-wide: it cannot allow limping from the SB only. Turning
it on adds open-limps and limp-behinds for every seat and many multiway limped pots, which GTOpen values
with its rougher multiway model; its documentation also says the SB's split between limping and raising
is not well determined by its flop-value net. So the SB plays raise-or-fold. This is a deviation from a
modern solver chart where the SB limps part of its range.

**Model settings** (what GTOpen's Preflop Lab uses for a new cash game): `realization: leafnet` with
`leaf_net: v4` (heads-up flops valued by a neural net trained on exact flop solves), `card_removal: true`
(blockers), multiway model `coupled_deck_v1`. Solved with Discounted CFR (GTOpen's default), checking
accuracy every 50 iterations, to the Preflop Lab's target of 0.005 bb (sum of the six best-response gaps),
capped at 3,000 iterations.

## Results (measured)

From workflow run [47239385168](https://github.com/eatingno0dles/gto-study/actions/runs/47239385168)
(4 solver threads on a 4-vCPU `ubuntu-latest` runner, 16 GB).

| | `6max-100bb-nl` | `6max-100bb-rake` |
| --- | --- | --- |
| Iterations | 1,300 | 1,450 |
| Best-response gap (sum over seats) | 0.00482 bb/hand | 0.00496 bb/hand |
| Largest single seat's gap | 0.00106 bb/hand (BTN) | 0.00099 bb/hand (BTN) |
| Solve time | 108 min (Intel Xeon Platinum 8573C runner) | 59 min (AMD EPYC 9V45 runner) |
| Server peak memory (RSS) | 153 MB | 162 MB |
| Dumper: time / peak memory | 21 s / 191 MB | 8 s / 191 MB |
| Build of the server | 1:47 min, 0.86 GB peak | 1:09 min, 0.91 GB peak |
| Public JSON | 4.32 MB, 748 nodes, 317 flops | 3.91 MB, 615 nodes, 267 flops |

**Reproducible.** Workflow run [47254445485](https://github.com/eatingno0dles/gto-study/actions/runs/47254445485),
on the final code, solved both games again from scratch and stopped at the same iteration with the same gap;
its no-rake JSON is byte-for-byte identical in every node, and the raked one has the same summary numbers.
The solves took 112 and 86 minutes there.

Runner CPUs differ and so do times. The first 100 iterations took 465 s (Intel Xeon 6975P) and 620 s
(AMD EPYC 7763) with GTOpen's default of 2 threads (one per physical core), and 545 s (Xeon 8573C) and
300 s (EPYC 9V45) with 4 threads, so whether 4 threads beats 2 on these 2-core/4-thread runners is not
settled by these runs; the workflow uses `SOLVER_THREADS=4`. Later iterations are cheaper (about 1.8 to
4.5 s each). Both solves fit comfortably inside the 6-hour job limit.

**Accuracy.** GTOpen reports, for each seat, how many bb per hand it could gain by switching to a best
response while the other five keep the solved strategies (measured inside GTOpen's preflop model); the
solve stops when the sum over the six seats drops below 0.005 bb. That is GTOpen's Preflop Lab default. It
says nothing about how well the model itself matches real poker (see limitations).

**Checks on the output** (`validate.py`, `summarize.py`, and the dumper's own checks):

- Both files pass `validate.py`: hand order, every strategy row sums to 1, keys and parents consistent,
  actors, pot and amount to call agree with replaying each line under no-limit rules.
- The UTG class-weighted EV from the exported `ev` equals GTOpen's own seat EV (0.11482 vs 0.11482 bb
  no rake; 0.09636 vs 0.09636 with rake), and the per-action EV of folding comes out at 0 within 1e-4 bb
  at every node, as it must.
- RFI (share of all hands opened when folded to): no rake UTG 17.5%, HJ 21.3%, CO 28.0%, BTN 40.9%,
  SB 47.8%. With rake: 18.0%, 22.5%, 29.0%, 41.8%, 46.6%.
- BB vs a BTN 2.5bb open: no rake fold 46.1%, call 42.0%, 3-bet 11.9%. With rake fold 60.6%, call 24.9%,
  3-bet 14.5%.
- AA never folds at any node where it is in range (largest fold frequency 0.0000); 72o folds 100% UTG.

## Running it

**On GitHub Actions** (`.github/workflows/preflop.yml`). A push to the `preflop-gen` branch that touches
`engine/preflop/` (other than `.md` files) or the workflow solves the configs in `ci.json`;
`workflow_dispatch` takes config ids, an iteration override, a thread count and an estimate-only switch
(dispatch needs the workflow on the default branch). One job per config builds GTOpen (cached by commit
and dumper source), solves and uploads an artifact `preflop-<id>` with the public JSON, the gzipped raw
dump, logs, the solve record (`<id>.solve.json`: settings, the convergence history, timings, memory) and
GTOpen's save file (`<id>.gtop`, 25 MB, loadable in GTOpen's Preflop Lab). Artifacts are kept 30 days.
Copy the JSON into `public/data/preflop/` and commit it.

**Locally** (Linux or macOS with Rust 1.98+, Python 3; a solve needs about 200 MB of RAM but one to two
hours of four CPU cores):

```sh
engine/preflop/fetch_gtopen.sh /tmp/gtopen
(cd /tmp/gtopen && cargo build --release --locked -p server \
  && cargo build --release --locked -p solver --example gtostudy_dump)
python3 engine/preflop/run.py --config engine/preflop/configs/6max-100bb-nl.json \
  --gtopen /tmp/gtopen --out engine/preflop/out --threads 4
cp engine/preflop/out/6max-100bb-nl.json public/data/preflop/
```

`run.py --iterations 100` makes a quick, unconverged test file; `--estimate-only` prints the tree size;
`--resume <id>.gtop --resume-meta <id>.solve.json` continues a saved solve (for example one stopped by
`--timeout-min`). To re-export without solving, run `dump`, `export.py`, `validate.py` by hand on a save.

## How the numbers are exported

- **Strategies** are GTOpen's average strategies per hand class, as its Preflop Lab shows them.
- **Per-action EVs** (`actionEv`, and `ev` from them) come from GTOpen's
  `PreflopSolver::diagnostic_action_evs(path, false)`: take one action, then every seat follows the solved
  strategy. GTOpen normalises these by the opponents' plain reach; because the game uses card removal, the
  dumper divides by the opponents' reach conditioned on the actor's own cards (GTOpen's public
  `removal::conditioned_mass`), which gives the EV given that hand. Units: bb relative to folding at that
  node. The UTG check above confirms the result.
- **Hands not in the actor's range** at a node (it folded them earlier) have no solver strategy (GTOpen
  returns a uniform row); the exporter shows the action with the highest EV instead.
- **Which nodes**: those reached at least 1e-6 of the time (product of every player's frequencies,
  ignoring card removal). The 8 MB fallback (3 decimals and reach at least 1e-5) was not needed for the
  converged solves.

## Known limitations

- GTOpen's preflop is a model, not a solve through the river. It works on 169 hand classes with a
  blocker correction. Heads-up flops are valued by a net trained on exact flop solves (v4); pots with three
  or more players and all-in pots use showdown equity with no postflop play. Multiway calls are the least
  reliable part (in these solutions 8.5% of hands reach a multiway flop with no rake, 3.7% with rake).
- GTOpen documents that flatting ranges against an open come out tighter than full-tree solutions, and that
  close mixes are approximate. The BB's defence against a BTN open with rake (fold 60.6%) looks tight
  compared with commonly published raked solutions; treat flat-calling ranges, especially in the raked
  game, with care.
- Six players: no guarantee of a Nash equilibrium, and it need not be unique. The gap measures how much any
  one seat could still gain by deviating, not distance to a unique answer.
- Lines taken less than about 0.1% of the time are not converged in any CFR solve (GTOpen marks them in its
  UI). Rare nodes are in the file but their strategies mean little.
- No SB limping (see above), one open size, one 3-bet and one 4-bet size per situation, 5-bets all-in only.
- Rake: no flop no drop. Heads-up flops take rake on the final pot as learned by the net (trained on raked
  flop solves with caps); multiway and all-in pots take the rake once on the pot.
- The workflow solves on whichever CPU the runner has; times vary about 2x between runner types.
