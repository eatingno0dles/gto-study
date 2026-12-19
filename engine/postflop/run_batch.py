#!/usr/bin/env python3
"""Solves a list of flops one after another and records time and peak memory for each.

  run_batch.py --spot out/postflop/ID.spot --flops AsKh7d,Ks4h2d --out out/postflop/ID
               [--tree lean] [--target-pct 0.3] [--max-iter 1000] [--ev-unit 0.2]
               [--solver target/release/solver-cli]

For every flop the solver writes <out>/<flop>.bin.zst, the EV sidecar <out>/ev/<flop>/*.zst and
<out>/<flop>.json; this script adds the measured wall time and peak resident memory (from
/usr/bin/time) to the JSON and keeps the log in <out>/logs/<flop>.log. A failed flop is recorded in
<out>/<flop>.failed.json, any files it left behind are removed (so a failed re-solve never
publishes half its files over the old ones) and the batch goes on; the exit status is non-zero if
any flop failed. Standard library only.
"""

import argparse
import json
import platform
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path


def peak_rss_bytes(text):
    m = re.search(r"Maximum resident set size \(kbytes\): (\d+)", text)  # GNU time -v
    if m:
        return int(m.group(1)) * 1024
    m = re.search(r"^\s*(\d+)\s+maximum resident set size", text, re.M)  # BSD time -l (bytes)
    if m:
        return int(m.group(1))
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--spot", required=True)
    ap.add_argument("--flops", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--tree", default="lean")
    ap.add_argument("--target-pct", default="0.3")
    ap.add_argument("--max-iter", default="1000")
    ap.add_argument("--limit-gb", default="13")
    ap.add_argument("--ev-unit", default="0.2", help="EV sidecar resolution in chips; 0 writes no sidecar")
    ap.add_argument("--solver", default="target/release/solver-cli")
    args = ap.parse_args()

    out = Path(args.out)
    (out / "logs").mkdir(parents=True, exist_ok=True)
    time_flag = "-l" if platform.system() == "Darwin" else "-v"
    failures = 0
    for flop in [f.strip() for f in args.flops.split(",") if f.strip()]:
        log_path = out / "logs" / f"{flop}.log"
        cmd = [
            "/usr/bin/time", time_flag, args.solver, "solve",
            "--spot", args.spot, "--flop", flop, "--tree", args.tree,
            "--target-pct", args.target_pct, "--max-iter", args.max_iter,
            "--limit-gb", args.limit_gb, "--ev-unit", args.ev_unit, "--out", str(out),
        ]
        print(f"== {flop}: {' '.join(cmd)}", flush=True)
        t0 = time.time()
        with open(log_path, "w") as log:
            proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
            lines = []
            for line in proc.stdout:
                log.write(line)
                lines.append(line)
                # Progress every 50 iterations, plus everything that is not a progress line.
                m = re.match(r"\s+iter\s+(\d+)", line)
                if not m or int(m.group(1)) % 50 == 0:
                    print(line, end="", flush=True)
            code = proc.wait()
        wall = time.time() - t0
        text = "".join(lines)
        rss = peak_rss_bytes(text)
        record_path = out / f"{flop}.json"
        if code != 0 or not record_path.exists():
            failures += 1
            (out / f"{flop}.bin.zst").unlink(missing_ok=True)
            record_path.unlink(missing_ok=True)
            shutil.rmtree(out / "ev" / flop, ignore_errors=True)
            (out / f"{flop}.failed.json").write_text(
                json.dumps({"flop": flop, "exitCode": code, "wallS": round(wall, 1), "peakRssBytes": rss, "tail": lines[-20:]}, indent=1)
            )
            print(f"!! {flop} failed with exit code {code}", flush=True)
            continue
        record = json.loads(record_path.read_text())
        record["wallS"] = round(wall, 1)
        record["peakRssBytes"] = rss
        record["runner"] = {"os": platform.system(), "machine": platform.machine()}
        record_path.write_text(json.dumps(record) + "\n")
        gb = f"{rss / 2**30:.2f} GB" if rss else "unknown"
        ev = f", EV {record['evBytes'] / 1e6:.2f} MB" if "evBytes" in record else ""
        print(
            f"== {flop}: {record['iterations']} iterations, {record['exploitabilityPctPot']:.3f}% pot, "
            f"{wall / 60:.1f} min, peak {gb}, file {record['export']['bytes'] / 1e6:.2f} MB{ev}",
            flush=True,
        )
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
