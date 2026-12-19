#!/usr/bin/env python3
"""Builds DIR/index.json, the manifest of one spot's solved flops (see FORMAT.md).

  build_index.py --dir out/postflop/ID --spot-meta out/postflop/ID.meta.json [--merge previous-index.json]

--merge keeps flops from an earlier run (for example the index already in R2) that this run did
not solve; entries from this run replace older ones for the same flop (whole entries, so a flop
re-solved without an EV sidecar loses its old evBytes/evUnit). Standard library only.
"""

import argparse
import datetime
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", required=True)
    ap.add_argument("--spot-meta", required=True)
    ap.add_argument("--merge")
    ap.add_argument("--run-url", default="")
    args = ap.parse_args()

    d = Path(args.dir)
    meta = json.loads(Path(args.spot_meta).read_text())
    flopset = json.loads((HERE / "flops.json").read_text())
    by_flop = {f["flop"]: f for f in flopset["selected"]}

    entries = {}
    if args.merge and Path(args.merge).exists():
        try:
            for f in json.loads(Path(args.merge).read_text()).get("flops", []):
                entries[f["flop"]] = f
        except json.JSONDecodeError:
            pass

    settings = None
    for p in sorted(d.glob("*.json")):
        if p.name == "index.json" or p.name.endswith((".failed.json", ".meta.json")):
            continue
        r = json.loads(p.read_text())
        if "file" not in r:
            continue
        settings = settings or {
            "tree": r["tree"],
            "sizes": r["sizes"],
            "addAllinThreshold": r["addAllinThreshold"],
            "forceAllinThreshold": r["forceAllinThreshold"],
            "mergingThreshold": r["mergingThreshold"],
            "targetPctPot": r["targetPctPot"],
            "pot": r["pot"],
            "stack": r["stack"],
            "chipsPerBb": 10,
        }
        sel = by_flop.get(r["flop"], {})
        entry = entries[r["flop"]] = {
            "flop": r["flop"],
            "file": r["file"],
            "bytes": r["export"]["bytes"],
            "rawBytes": r["export"]["rawBytes"],
            "stratum": sel.get("stratum"),
            "share": sel.get("share"),
            "hands": r["hands"],
            "iterations": r["iterations"],
            "exploitabilityPctPot": r["exploitabilityPctPot"],
            "reachedTarget": r["reachedTarget"],
            "compressed": r["compressed"],
            "solveS": r["solveS"],
            "wallS": r.get("wallS"),
            "peakRssBytes": r.get("peakRssBytes"),
            "ev": r["ev"],
            "equity": r["equity"],
            "root": r["root"],
        }
        if "evBytes" in r:
            # EV sidecar: postflop/v1/<spot>/ev/<flop>/{flop,<card>}.zst (FORMAT.md)
            entry["evBytes"] = r["evBytes"]
            entry["evUnit"] = r["evUnit"]

    failed = [json.loads(p.read_text()) for p in sorted(d.glob("*.failed.json"))]
    order = {f["flop"]: f["index"] for f in flopset["selected"]}
    flops = sorted(entries.values(), key=lambda f: (order.get(f["flop"], 10**6), f["flop"]))
    index = {
        "version": 1,
        "format": 1,
        "spot": meta,
        "settings": settings,
        "solver": {
            "name": "postflop-solver",
            "repo": "https://github.com/b-inary/postflop-solver",
            "commit": "9d1509fe5077d019825f833eed04b16d342dfda1",
        },
        "flopSet": {"count": flopset["count"], "classes": flopset["classes"], "file": "engine/postflop/flops.json"},
        "generatedAt": datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat(),
        "runUrl": args.run_url,
        "flops": flops,
        "failed": [{"flop": f["flop"], "exitCode": f.get("exitCode")} for f in failed],
    }
    (d / "index.json").write_text(json.dumps(index, indent=1) + "\n")
    total = sum(f["bytes"] for f in flops)
    ev_total = sum(f.get("evBytes", 0) for f in flops)
    ev_count = sum(1 for f in flops if "evBytes" in f)
    print(
        f"index.json: {len(flops)} flops, {total / 1e6:.1f} MB, EV sidecars for {ev_count} ({ev_total / 1e6:.1f} MB), "
        f"{len(failed)} failed in this run"
    )


if __name__ == "__main__":
    main()
