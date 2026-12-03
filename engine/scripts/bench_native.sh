#!/bin/sh
# Runs one native flop benchmark under /usr/bin/time -l and stores the log in out/.
#   scripts/bench_native.sh <flop> <lean|medium> [extra solver-cli bench options...]
# e.g. scripts/bench_native.sh Ks9s4s lean --compress off --export out/export --save out/save
#
# Safety net for small-RAM machines: a watchdog samples `vm_stat` every 5 s and
# kills the solver if the system swaps out more than SWAP_LIMIT_MB (default
# 1024) during the run. Swap activity before/after is appended to the log.
set -eu
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
cd "$(dirname "$0")/.."
flop="$1"; tree="$2"; shift 2
mkdir -p out
tag="${flop}_${tree}$(printf '%s' "$*" | tr -c 'A-Za-z0-9' '_' | cut -c1-40)"
log="out/bench_${tag}.log"
cargo build --release -q

swapouts() { vm_stat | awk '/Swapouts/ {gsub("\\.","",$2); print $2}'; }
page_mb() { echo $(( $1 * 16384 / 1048576 )); }
limit_pages=$(( ${SWAP_LIMIT_MB:-1024} * 1048576 / 16384 ))
before=$(swapouts)

/usr/bin/time -l ./target/release/solver-cli bench --flop "$flop" --tree "$tree" "$@" > "$log" 2>&1 &
pid=$!
(
  while kill -0 "$pid" 2>/dev/null; do
    now=$(swapouts)
    if [ $(( now - before )) -gt "$limit_pages" ]; then
      echo "WATCHDOG: more than ${SWAP_LIMIT_MB:-1024} MB swapped out during the run; killing solver" >> "$log"
      pkill -f "solver-cli bench --flop $flop --tree $tree" || true
      break
    fi
    sleep 5
  done
) &
wait "$pid" || true
after=$(swapouts)
echo "swapouts during run: $(page_mb $(( after - before ))) MB (system-wide, all processes)" >> "$log"

grep -v '^  iter' "$log" | grep -E '^(==|action tree|private|memory estimate|mode|SKIPPED|WATCHDOG|swapouts|reached|did NOT|alloc|root|IP|EV|export|library save|RESULT)|real|maximum resident|peak memory footprint' | cut -c1-900
