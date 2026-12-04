#!/usr/bin/env python3
"""Sanity numbers for a gto-study preflop JSON file. Python 3 standard library only.

  python3 engine/preflop/summarize.py public/data/preflop/6max-100bb-nl.json [--json out.json]

Prints: first-in raise (RFI) % by seat, the big blind's and small blind's defence against
each open, the opener's response to 3-bets, spot checks (AA never folds where it is in range,
72o folds UTG), EV checks, and the overall size of the file.
"""
import argparse
import json
import os


def combos(hand):
    return 6 if len(hand) == 2 else (4 if hand[2] == "s" else 12)


class Study:
    def __init__(self, doc):
        self.doc = doc
        self.nodes = doc["nodes"]
        self.hands = doc["hands"]
        self.w = [combos(h) / 1326 for h in self.hands]

    def own_range(self, key):
        """The actor's own weights (0..1 per class) arriving at `key`, from its earlier decisions."""
        actor = self.nodes[key]["actor"]
        r = [1.0] * 169
        ids = key.split("/") if key else []
        for d in range(len(ids)):
            pk = "/".join(ids[:d])
            nd = self.nodes.get(pk)
            if nd is None or nd["actor"] != actor:
                continue
            a = [x["id"] for x in nd["actions"]].index(ids[d])
            r = [r[h] * nd["strategy"][h][a] for h in range(169)]
        return r

    def freqs(self, key):
        """Overall action frequencies (share of the actor's arriving combos)."""
        nd = self.nodes[key]
        r = self.own_range(key)
        tot = sum(r[h] * self.w[h] for h in range(169)) or 1.0
        out = {}
        for a, act in enumerate(nd["actions"]):
            out[act["id"]] = sum(r[h] * self.w[h] * nd["strategy"][h][a] for h in range(169)) / tot
        return out

    def grouped(self, key):
        f = self.freqs(key)
        g = {"fold": 0.0, "call": 0.0, "raise": 0.0}
        for act in self.nodes[key]["actions"]:
            g[{"fold": "fold", "call": "call"}.get(act["kind"], "raise")] += f[act["id"]]
        return g


def pct(x):
    return f"{100 * x:5.1f}%"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("file")
    ap.add_argument("--json")
    args = ap.parse_args()
    doc = json.load(open(args.file))
    s = Study(doc)
    players = doc["players"]
    out = {"id": doc["id"], "fileBytes": os.path.getsize(args.file), "nodes": len(s.nodes),
           "flops": len(doc["flops"]), "accuracy": doc["solver"]["accuracy"]}
    print(f"== {doc['id']}: {doc['title']}")
    print(f"accuracy {doc['solver']['accuracy']['value']} {doc['solver']['accuracy']['unit']}")

    # RFI by seat: everyone before folds.
    rfi = {}
    for i, p in enumerate(players[:-1]):
        key = "/".join(["F"] * i)
        if key in s.nodes:
            g = s.grouped(key)
            rfi[p] = {"raise": g["raise"], "limp": g["call"], "fold": g["fold"],
                      "sizes": {a: round(v, 4) for a, v in s.freqs(key).items() if a != "F"}}
            print(f"RFI {p:3s} {pct(g['raise'])}" + (f" (limp {pct(g['call'])})" if g["call"] > 0 else ""))
    out["rfi"] = rfi

    # Blind defence vs each first-in open (folds to the opener; SB folds for the BB numbers).
    defence = {}
    for i, opener in enumerate(players[:-2]):
        open_node = "/".join(["F"] * i)
        if open_node not in s.nodes:
            continue
        for act in s.nodes[open_node]["actions"]:
            if act["kind"] != "raise":
                continue
            folds_after = ["F"] * (len(players) - 3 - i)
            sb_key = "/".join(["F"] * i + [act["id"]] + folds_after)
            bb_key = sb_key + "/F"
            for who, key in (("SB", sb_key), ("BB", bb_key)):
                if key in s.nodes:
                    g = s.grouped(key)
                    defence[f"{who} vs {opener} {act['id']}"] = g
                    print(f"{who} vs {opener:3s} {act['id']:5s}: fold {pct(g['fold'])} call {pct(g['call'])} "
                          f"3-bet {pct(g['raise'])}")
    # SB vs BB
    sbopen = "/".join(["F"] * (len(players) - 2))
    if sbopen in s.nodes:
        for act in s.nodes[sbopen]["actions"]:
            key = sbopen + "/" + act["id"]
            if act["kind"] in ("raise", "call") and key in s.nodes:
                g = s.grouped(key)
                defence[f"BB vs SB {act['id']}"] = g
                print(f"BB vs SB  {act['id']:5s}: fold {pct(g['fold'])} call {pct(g['call'])} raise {pct(g['raise'])}")
    out["defence"] = defence

    # Opener facing a 3-bet from the BB (everyone else folded).
    vs3 = {}
    for i, opener in enumerate(players[:-2]):
        open_node = "/".join(["F"] * i)
        if open_node not in s.nodes:
            continue
        o = next((a["id"] for a in s.nodes[open_node]["actions"] if a["kind"] == "raise"), None)
        base = ["F"] * i + [o] + ["F"] * (len(players) - 3 - i)
        bb = "/".join(base + ["F"])
        if bb in s.nodes:
            for act in s.nodes[bb]["actions"]:
                key = bb + "/" + act["id"]
                if act["kind"] == "raise" and key in s.nodes:
                    g = s.grouped(key)
                    vs3[f"{opener} vs BB {act['id']}"] = g
                    print(f"{opener:3s} vs BB {act['id']:5s}: fold {pct(g['fold'])} call {pct(g['call'])} "
                          f"4-bet {pct(g['raise'])}")
    out["vs3bet"] = vs3

    # Spot checks.
    aa = s.hands.index("AA")
    worst = (0.0, None)
    for key, nd in s.nodes.items():
        ids = [a["id"] for a in nd["actions"]]
        if "F" not in ids:
            continue
        reach = s.own_range(key)[aa]
        if reach < 0.01:
            continue
        f = nd["strategy"][aa][ids.index("F")]
        if f > worst[0]:
            worst = (f, key)
    print(f"AA: largest fold frequency where AA is in range: {worst[0]:.4f} at '{worst[1]}'")
    out["aa_max_fold"] = {"freq": worst[0], "node": worst[1]}
    i72 = s.hands.index("72o")
    root = s.nodes[""]
    f72 = root["strategy"][i72][[a["id"] for a in root["actions"]].index("F")]
    print(f"72o UTG fold frequency: {f72}")
    out["utg_72o_fold"] = f72
    bad_rows = sum(1 for nd in s.nodes.values() for row in nd["strategy"] if abs(sum(row) - 1) > 1e-3)
    print(f"strategy rows not summing to 1: {bad_rows}")
    out["bad_rows"] = bad_rows
    if "actionEv" in root:
        # EV of the open-raise vs fold for the strongest and weakest hands UTG
        ia = [a["id"] for a in root["actions"]]
        for h in ("AA", "AKs", "72o"):
            row = root["actionEv"][s.hands.index(h)]
            print(f"UTG EV {h}: " + ", ".join(f"{a} {v:+.3f}" for a, v in zip(ia, row)))
        ev_utg = sum(s.w[h] * root["ev"][h] for h in range(169))
        print(f"UTG EV from the file {ev_utg:+.4f} bb vs GTOpen's seat EV "
              f"{doc['solver']['settings'].get('perSeatEvBb', {}).get(players[0])}")
        out["utg_ev_file"] = ev_utg
    print(f"file {out['fileBytes'] / 1e6:.2f} MB, {out['nodes']} nodes, {out['flops']} flops")
    if args.json:
        with open(args.json, "w") as f:
            json.dump(out, f, indent=1)


if __name__ == "__main__":
    main()
