#!/bin/sh
# The full native benchmark matrix planned for the proof run (sequential; roughly an hour).
# Needs about 5 GB of genuinely free RAM: on the 8 GB proof machine only the first run completed,
# the others were stopped by the swap watchdog in bench_native.sh.
# Runs that do not fit the 4.5 GB limit print their estimate and are skipped by solver-cli itself.
set -eu
cd "$(dirname "$0")/.."
# LEAN tree, three flops. Only the monotone flop fits uncompressed on 8 GB.
scripts/bench_native.sh Ks9s4s lean --compress off --export out/export --save out/save
scripts/bench_native.sh Ks9s4s lean --compress on
scripts/bench_native.sh Td9d6h lean --compress on --export out/export --save out/save
scripts/bench_native.sh Qs8h3d lean --compress on --export out/export --save out/save
# MEDIUM tree. `auto` = uncompressed if it fits, else 16-bit, else skip.
scripts/bench_native.sh Ks9s4s medium --compress auto
scripts/bench_native.sh Td9d6h medium --compress auto
scripts/bench_native.sh Qs8h3d medium --compress auto
