#!/usr/bin/env python3
"""Prepares a postflop library run.

  plan.py spot   --spot ID --out out/postflop/ID.spot
      Writes the solver spot file (ranges, pot, stack) from the preflop solution named in
      spots.json. Ranges are the two players' 169-class reach weights on the preflop line,
      written in postflop-solver range syntax ("AKs:0.523,...").

  plan.py matrix --spot ID --set proof|full|<flop,flop,...> [--jobs 5]
      Prints the GitHub Actions matrix: the flops split into at most --jobs chunks, solved
      one after another inside each job.

Standard library only.
"""

import argparse
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent


def load_spot(spot_id):
    spots = json.loads((HERE / "spots.json").read_text())["spots"]
    for s in spots:
        if s["id"] == spot_id:
            return s
    sys.exit(f"unknown spot {spot_id!r}; known: {', '.join(s['id'] for s in spots)}")


def range_string(hands, weights):
    parts = []
    for name, w in zip(hands, weights):
        w = round(float(w), 4)
        if w <= 0:
            continue
        parts.append(name if w >= 1 else f"{name}:{w:.4f}".rstrip("0"))
    return ",".join(parts)


def cmd_spot(args):
    spot = load_spot(args.spot)
    pre = json.loads((ROOT / "public/data/preflop" / f"{spot['preflop']}.json").read_text())
    flop = next((f for f in pre.get("flops", []) if f["line"] == spot["line"]), None)
    if flop is None:
        sys.exit(f"{spot['preflop']} has no flop entry for line {spot['line']!r}")
    oop, ip = flop["oop"], flop["ip"]
    to_chips = lambda bb: int(round(bb * 10))
    lines = [
        f"# {spot['id']}: {spot['label']}",
        f"# from {spot['preflop']} line {spot['line']} ({oop} out of position, {ip} in position)",
        f"# reach {flop['reach']}; 1bb = 10 chips",
        f"oop = {range_string(pre['hands'], flop['ranges'][oop])}",
        f"ip = {range_string(pre['hands'], flop['ranges'][ip])}",
        f"pot = {to_chips(flop['potBb'])}",
        f"stack = {to_chips(flop['stackBb'])}",
        "",
    ]
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("\n".join(lines))
    meta = {
        "id": spot["id"],
        "label": spot["label"],
        "preflop": spot["preflop"],
        "line": spot["line"],
        "oop": oop,
        "ip": ip,
        "potBb": flop["potBb"],
        "stackBb": flop["stackBb"],
        "reach": flop["reach"],
        "preflopSolver": pre.get("solver", {}).get("name"),
        "preflopGeneratedAt": pre.get("solver", {}).get("generatedAt"),
    }
    out.with_suffix(".meta.json").write_text(json.dumps(meta, indent=1) + "\n")
    print(f"wrote {out} ({oop} vs {ip}, pot {flop['potBb']}bb, stack {flop['stackBb']}bb)")


def cmd_matrix(args):
    load_spot(args.spot)
    flops = json.loads((HERE / "flops.json").read_text())
    if args.set == "proof":
        chosen = flops["proof"]
    elif args.set == "full":
        chosen = [f["flop"] for f in flops["selected"]]
    else:
        chosen = [f.strip() for f in args.set.split(",") if f.strip()]
    jobs = max(1, min(args.jobs, len(chosen)))
    # Round-robin, so every chunk gets a mix of strata and similar total time.
    chunks = [chosen[i::jobs] for i in range(jobs)]
    matrix = {"include": [{"chunk": i, "flops": ",".join(c)} for i, c in enumerate(chunks)]}
    print(json.dumps(matrix))


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("spot")
    a.add_argument("--spot", required=True)
    a.add_argument("--out", required=True)
    b = sub.add_parser("matrix")
    b.add_argument("--spot", required=True)
    b.add_argument("--set", default="proof")
    b.add_argument("--jobs", type=int, default=5)
    args = ap.parse_args()
    {"spot": cmd_spot, "matrix": cmd_matrix}[args.cmd](args)


if __name__ == "__main__":
    main()
