#!/usr/bin/env python3
"""Turn gtostudy_dump's raw output into gto-study's public preflop JSON (version 1, see FORMAT.md).

Python 3 standard library only.

  python3 export.py --config configs/6max-100bb-nl.json --raw out/6max-100bb-nl.raw.json \
      --solve out/6max-100bb-nl.solve.json --out public/data/preflop/6max-100bb-nl.json
"""
import argparse
import datetime as dt
import json
import os

RANKS = "AKQJT98765432"


def hand_order():
    """The 13x13 grid read row by row (A..2); suited above the diagonal, offsuit below."""
    out = []
    for i, r in enumerate(RANKS):
        for j, c in enumerate(RANKS):
            if i == j:
                out.append(r + c)
            elif j > i:
                out.append(r + c + "s")
            else:
                out.append(c + r + "o")
    return out


HANDS = hand_order()


def num(x):
    """Compact JSON number: integers without a decimal point."""
    return int(x) if float(x).is_integer() else x


def fmt_bb(x):
    return f"{round(x, 2):g}"


def action_of(a):
    kind = a["kind"]
    if kind == "fold":
        return {"id": "F", "kind": "fold"}
    if kind in ("call", "check"):
        return {"id": "C", "kind": "call"}
    if kind == "raise":
        return {"id": "R" + fmt_bb(a["to"]), "kind": "raise", "toBb": num(round(a["to"], 4))}
    if kind == "jam":
        return {"id": "A", "kind": "allin", "toBb": num(round(a["to"], 4))}
    raise ValueError(kind)


def round_row(row, digits):
    """Round a probability row and make it sum to exactly 1 (the largest entry absorbs the error)."""
    r = [round(max(0.0, v), digits) for v in row]
    k = max(range(len(r)), key=lambda i: r[i])
    r[k] = round(1.0 - sum(r[i] for i in range(len(r)) if i != k), digits)
    if r[k] < 0:  # pathological rounding: renormalise instead
        s = sum(max(0.0, v) for v in row) or 1.0
        r = [round(max(0.0, v) / s, digits) for v in row]
    return [num(v) for v in r]


def build(cfg, raw, solve, digits, ev_digits, prune):
    classes = raw["classes"]
    idx = [classes.index(h) for h in HANDS]  # public order -> GTOpen class index
    game = raw["config"]
    positions = game["positions"]

    def key_of(path, tree_actions):
        ids, node_actions = [], tree_actions
        for depth, a in enumerate(path):
            ids.append(node_actions[tuple(path[:depth])][a]["id"])
        return "/".join(ids)

    actions_at = {}
    for n in raw["nodes"]:
        actions_at[tuple(n["path"])] = [action_of(a) for a in n["actions"]]

    nodes = {}
    dropped = 0
    unreached_rows = 0
    for n in raw["nodes"]:
        if n["prob"] < prune:
            dropped += 1
            continue
        acts = actions_at[tuple(n["path"])]
        na = len(acts)
        actor = n["actor"]
        to_call = max(n["invested"]) - n["invested"][actor]
        strategy, ev, action_ev = [], [], []
        aev = n.get("action_ev")
        for h in idx:
            row = [n["strategy"][a][h] for a in range(na)]
            if n["range"][h] == 0 and aev is not None:
                # The actor never holds this class here: GTOpen's average strategy is undefined
                # (uniform). Show the best response by EV instead (see FORMAT.md).
                best = max(range(na), key=lambda a: aev[a][h])
                row = [1.0 if a == best else 0.0 for a in range(na)]
                unreached_rows += 1
            row = round_row(row, digits)
            strategy.append(row)
            if aev is not None:
                vals = [aev[a][h] for a in range(na)]
                action_ev.append([num(round(v, ev_digits)) for v in vals])
                ev.append(num(round(sum(p * v for p, v in zip(row, vals)), ev_digits)))
        node = {
            "actor": positions[actor],
            "potBb": num(round(n["pot"], 4)),
            "toCallBb": num(round(to_call, 4)),
            "actions": acts,
            "strategy": strategy,
        }
        if aev is not None:
            node["ev"] = ev
            node["actionEv"] = action_ev
        nodes[key_of(n["path"], actions_at)] = node

    order = raw["postflop_order"]
    flops = []
    multiway = {"lines": 0, "reach": 0.0}
    for t in raw["terminals"]:
        if t["kind"] != "pot_share":
            continue
        live = t["live"]
        if len(live) != 2 or t["side_pots"]:
            if len(live) > 2:
                multiway["lines"] += 1
                multiway["reach"] += t["prob"]
            continue
        if t["prob"] < prune:
            continue
        oop, ip = sorted(live, key=order.index)
        flops.append({
            "line": key_of(t["path"], actions_at),
            "oop": positions[oop], "ip": positions[ip],
            "potBb": num(round(t["pot"], 4)),
            "stackBb": num(round(max(0.0, min(t["left"][oop], t["left"][ip])), 4)),
            "reach": float(f"{t['prob']:.6g}"),
            "ranges": {positions[s]: [num(round(t["ranges"][s][h], digits)) for h in idx] for s in (oop, ip)},
        })
    flops.sort(key=lambda f: -f["reach"])
    return nodes, flops, {"dropped_nodes": dropped, "unreached_rows": unreached_rows, "multiway": multiway}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True)
    ap.add_argument("--raw", required=True)
    ap.add_argument("--solve", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    cfg = json.load(open(args.config))
    raw = json.load(open(args.raw))
    solve = json.load(open(args.solve))
    exp = cfg.get("export", {})
    max_bytes = exp.get("max_bytes", 8_000_000)
    game = raw["config"]
    st = solve.get("status", {})

    # First pass at 4 decimals and every dumped node; shrink only if the file is too big.
    attempts = [(4, 3, raw["min_prob"], False)]
    prune = exp.get("prune_reach", 1e-5)
    attempts += [(3, 3, prune, True)] + [(3, 3, prune * 10 ** k, True) for k in range(1, 4)]
    for digits, ev_digits, prune_at, shrunk in attempts:
        nodes, flops, info = build(cfg, raw, solve, digits, ev_digits, prune_at)
        doc = make_doc(cfg, raw, solve, game, st, nodes, flops, info, digits, prune_at, shrunk)
        text = json.dumps(doc, separators=(",", ":"))
        if len(text) <= max_bytes:
            break
        print(f"export: {len(text) / 1e6:.1f} MB at {digits} decimals, reach >= {prune_at:g}; shrinking")
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w") as f:
        f.write(text)
    print(f"export: wrote {args.out}: {len(nodes)} nodes, {len(flops)} flops, {len(text) / 1e6:.2f} MB "
          f"(strategy decimals {digits}, reach >= {prune_at:g}, {info['dropped_nodes']} dumped nodes dropped)")


def make_doc(cfg, raw, solve, game, st, nodes, flops, info, digits, prune_at, shrunk):
    rake = {"pct": num(game.get("rake_pct", 0)), "capBb": num(game.get("rake_cap", 0)),
            "noFlopNoDrop": bool(game.get("no_flop_no_drop", True))}
    gap = st.get("gap_total")
    settings = {
        "game": game,
        "multiwayEquityModel": raw.get("multiway_equity_model"),
        "solve": solve.get("solve_request"),
        "iterations": raw.get("iteration"),
        "stopReason": st.get("stop_reason"),
        "treeNodes": raw.get("tree_nodes"),
        "treeActionNodes": raw.get("tree_action_nodes"),
        "perSeatGapBb": dict(zip(game["positions"], st.get("gaps") or [])),
        "perSeatEvBb": dict(zip(game["positions"], st.get("evs") or [])),
        "solveSeconds": solve.get("solve_seconds"),
        "serverPeakRssMb": solve.get("server_rss_peak_mb"),
        "machine": solve.get("machine"),
        "gtopenVersion": (solve.get("gtopen_version") or {}).get("version"),
        "export": {"nodesMinReach": prune_at, "strategyDecimals": digits, "evDecimals": 3,
                   "shrunkForSize": shrunk, "unreachedRowsReplaced": info["unreached_rows"]},
    }
    notes = [
        "Preflop is a model, not a solve through the river: GTOpen works on the 169 hand classes "
        "(with a card-removal correction for blockers) and does not play out the flop. Heads-up flops "
        "are valued by a neural net (leaf net v4) trained on exact flop solves; pots with three or "
        "more players and all-in pots are valued by showdown equity with no postflop play, so "
        "multiway calling ranges are the least reliable part.",
        "GTOpen's own documentation: flatting ranges against an open come out tighter than full-tree "
        "solutions, and close decisions should be treated as close (mixes are approximate).",
        "Limping is off: GTOpen's limp option is table-wide, so the small blind plays raise-or-fold "
        "rather than the limp-heavy strategy some solvers give it.",
        "With six players there is no guarantee of a Nash equilibrium and it need not be unique; the "
        "accuracy figure measures how much any one seat could still gain by deviating.",
        f"Only decision nodes reached at least {prune_at:g} of the time are included (product of every "
        "player's action frequencies, averaged over hands, ignoring card removal). GTOpen itself warns "
        "that lines taken less than 0.1% of the time are not converged.",
        "Strategy rows for hands that never reach a node under the solved strategy (the actor folded "
        "them earlier) are not defined by the solver; they show the action with the highest EV.",
        "EVs are in bb relative to folding at that node (folding = 0), conditional on holding the hand, "
        "with every later decision made by the solved strategies.",
        f"Multiway flops (three or more players) are not listed: {info['multiway']['lines']} such lines, "
        f"total reach {info['multiway']['reach']:.4f}.",
    ]
    if rake["pct"]:
        notes.append(
            f"Rake {rake['pct']}% capped at {rake['capBb']}bb, no flop no drop: pots that end preflop are "
            "not raked; heads-up flops price rake on the final pot through the leaf net, which was trained "
            "on raked flop solves; multiway and all-in pots take the rake once on the pot.")
    notes += cfg.get("notes", [])
    return {
        "version": 1,
        "id": cfg["id"],
        "title": cfg["title"],
        "players": game["positions"],
        "stackBb": num(game["stack"]),
        "blindsBb": [num(x) for x in game["posts"][-2:]],
        "anteBb": num(game.get("ante", 0)),
        "rake": rake,
        "solver": {
            "name": "GTOpen",
            "repo": "https://github.com/MatthewPDingle/GTOpen",
            "commit": solve.get("gtopen_commit"),
            "settings": settings,
            "accuracy": {
                "value": round(gap, 6) if gap is not None else None,
                "unit": "bb per hand (sum over the six seats of each seat's best-response gain)",
                "note": "GTOpen's preflop convergence measure: for each seat, how many bb per hand it could "
                        "gain by switching to a best response while the other five keep the solved "
                        "strategies, measured inside GTOpen's preflop model, then summed over seats. "
                        "GTOpen's Preflop Lab solves to 0.005 bb.",
            },
            "generatedAt": dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat(),
        },
        "notes": notes,
        "hands": HANDS,
        "nodes": nodes,
        "flops": flops,
    }


if __name__ == "__main__":
    main()
