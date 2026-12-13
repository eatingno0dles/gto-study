#!/usr/bin/env python3
"""Prepares a postflop library run.

  plan.py spot   --spot ID --out out/postflop/ID.spot
      Writes the solver spot file (ranges, pot, stack) from the preflop solution named in
      spots.json. Ranges are the two players' 169-class reach weights on the preflop line,
      written in postflop-solver range syntax ("AKs:0.523,...").

  plan.py request --request request.json --id ID --out out/spot/custom.spot
      Writes the spot file for a built spot (the site's spot builder) from the request the
      solve-request Worker stored: {"players": [oop, ip], "oop": range, "ip": range, "pot": chips,
      "stack": chips}. The meta file carries the 169-class weights, so the site needs no preflop
      solution to show the ranges.

  plan.py matrix --spot ID --set proof|full|<flop,flop,...> [--jobs 5]
      Prints the GitHub Actions matrix: the flops split into at most --jobs chunks, solved
      one after another inside each job.

Standard library only.
"""

import argparse
import json
import re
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


RANGE_TOKEN = re.compile(r"^([2-9TJQKA]{2}[so]?)(?::(0(?:\.\d{1,4})?|1(?:\.0{1,4})?))?$")
NAME = re.compile(r"^[A-Z0-9+]{1,6}$")


def parse_class_range(text, names):
    """'AA,AKs:0.52' -> 169 weights in the order of `names` (the preflop file's hand list)."""
    at = {n: i for i, n in enumerate(names)}
    weights = [0.0] * len(names)
    if not 0 < len(text) <= 3000:
        sys.exit("range is empty or too long")
    for tok in text.split(","):
        m = RANGE_TOKEN.match(tok)
        if not m or m.group(1) not in at:
            sys.exit(f"bad range token {tok[:20]!r}")
        weights[at[m.group(1)]] = float(m.group(2)) if m.group(2) is not None else 1.0
    if sum(weights) <= 0:
        sys.exit("range is empty")
    return weights


def cmd_request(args):
    req = json.loads(Path(args.request).read_text())
    players = req.get("players")
    if not (isinstance(players, list) and len(players) == 2 and all(isinstance(p, str) and NAME.match(p) for p in players)):
        sys.exit("bad players")
    pot, stack = req.get("pot"), req.get("stack")
    if not (isinstance(pot, int) and 1 <= pot <= 10000 and isinstance(stack, int) and 1 <= stack <= 5000):
        sys.exit("bad pot or stack")
    names = json.loads((ROOT / "public/data/preflop/6max-100bb-nl.json").read_text())["hands"]
    weights = [parse_class_range(req.get(k, ""), names) for k in ("oop", "ip")]
    oop, ip = players
    lines = [
        f"# built spot {args.id}: {oop} vs {ip}; 1bb = 10 chips",
        f"oop = {range_string(names, weights[0])}",
        f"ip = {range_string(names, weights[1])}",
        f"pot = {pot}",
        f"stack = {stack}",
        "",
    ]
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("\n".join(lines))
    meta = {
        "id": "custom",
        "label": f"Your spot: {oop} vs {ip}",
        "preflop": "",
        "line": "",
        "oop": oop,
        "ip": ip,
        "potBb": pot / 10,
        "stackBb": stack / 10,
        "reach": 0,
        "weights": [[round(w, 4) for w in weights[0]], [round(w, 4) for w in weights[1]]],
    }
    out.with_suffix(".meta.json").write_text(json.dumps(meta) + "\n")
    print(f"wrote {out} ({oop} vs {ip}, pot {pot / 10}bb, stack {stack / 10}bb)")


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
    r = sub.add_parser("request")
    r.add_argument("--request", required=True)
    r.add_argument("--id", required=True)
    r.add_argument("--out", required=True)
    b = sub.add_parser("matrix")
    b.add_argument("--spot", required=True)
    b.add_argument("--set", default="proof")
    b.add_argument("--jobs", type=int, default=5)
    args = ap.parse_args()
    {"spot": cmd_spot, "request": cmd_request, "matrix": cmd_matrix}[args.cmd](args)


if __name__ == "__main__":
    main()
