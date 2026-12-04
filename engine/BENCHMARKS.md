# Flop solve benchmarks

Measured on 2026-12-03 with the `Flop solve benchmark` workflow
([run 47223132575](https://github.com/eatingno0dles/gto-study/actions/runs/47223132575)) on standard GitHub runners
(4 vCPU, 16 GB). Engine: b-inary/postflop-solver at `9d1509f`, 4 rayon threads.

Spot: BTN open vs BB call, single-raised pot, 100bb (pot 5.5bb, stack 97.5bb). Placeholder ranges from
`spots/srp_btn_vs_bb.ranges` (BTN 606 combos, BB 484), so these are the widest ranges the library will meet.
Trees (raise 3x everywhere, add-all-in 1.5, force-all-in 0.15):

- **lean:** flop 33%/75%, turn 66%, river 75%
- **medium:** flop 33%/75%, turn 50%/100%, river 50%/100%

Target accuracy is 0.3% of the pot. The export is flop and turn strategies only, one byte per (combo, action),
for the 23/36/49 strategically distinct turn cards, compressed with zstd level 19.

| Flop | Tree | Memory mode | Peak RSS | Time to 0.5% | Time to 0.3% | Iterations | Export (zstd-19) |
|---|---|---|---|---|---|---|---|
| Ks9s4s (monotone) | lean | 32-bit | 2.3 GB | 2.4 min | 3.8 min | 220 | 0.77 MB |
| Td9d6h (two-tone) | lean | 32-bit | 4.7 GB | 4.2 min | 5.4 min | 180 | 1.42 MB |
| Qs8h3d (rainbow) | lean | 32-bit | 7.9 GB | 7.9 min | 10.2 min | 220 | 2.38 MB |
| Ks9s4s (monotone) | medium | 32-bit | 6.7 GB | 7.0 min | 9.3 min | 290 | 1.18 MB |
| Td9d6h (two-tone) | medium | 16-bit | 7.1 GB | 27.4 min | 31.0 min | 340 | 2.41 MB |
| Qs8h3d (rainbow) | medium | 16-bit | 12.0 GB | 45.3 min | 60.5 min | 320 | 3.79 MB |

All six solves reached 0.3% of the pot and their EVs sum to the pot.

## What this means for the library

- **Lean trees** take 4–10 minutes per flop and at most 8 GB, so they run uncompressed on a free runner.
  A medium tree costs 2.5–6x the time for the same flop.
- **Root strategies barely move between trees.** The BB checks 91–96% in both. The BTN's total betting
  frequency after a check is close (Qs8h3d: 51.7% lean vs 46.0% medium), though the split between sizes shifts.
- **Concurrency observed:** five jobs ran at once; the sixth started when the first finished.
- **Rough library budget (lean, extrapolated):** about 7 minutes and 1.5 MB per single-raised-pot flop, so
  10 preflop spots x 50 flops is roughly 60 runner-hours (about 12 hours at five jobs at a time) and under 1 GB
  stored. 3-bet and 4-bet pots have narrower ranges and should be much cheaper; not yet measured.
