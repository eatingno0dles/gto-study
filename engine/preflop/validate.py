#!/usr/bin/env python3
"""Validate a gto-study preflop JSON file (version 1, FORMAT.md). Python 3 standard library only.

  python3 engine/preflop/validate.py public/data/preflop/6max-100bb-nl.json [more.json ...]

Exit status 0 when every file passes. Checks:
  * header fields, the 169 hands in the exact grid order
  * every node: actions well formed, 169 strategy rows of the right length summing to 1 (+-1e-3),
    optional ev (169 numbers) and actionEv (169 rows of the right length)
  * node keys: each non-root key's parent exists and its last action id is one of the parent's actions
  * replaying each key with no-limit betting rules from the blinds: the actor is the next player to act,
    potBb and toCallBb match, raise amounts are legal; flops replay to a closed round with exactly the
    two listed players, in postflop order, with matching pot and effective stack
"""
import json
import os
import sys

RANKS = "AKQJT98765432"
TOL = 1e-3


def hand_order():
    out = []
    for i, r in enumerate(RANKS):
        for j, c in enumerate(RANKS):
            out.append(r + c if i == j else (r + c + "s" if j > i else c + r + "o"))
    return out


HANDS = hand_order()


class Table:
    """No-limit preflop betting state for an equal-or-unequal-stack table, replayed from action ids."""

    def __init__(self, doc):
        self.players = doc["players"]
        n = len(self.players)
        self.n = n
        self.stack = [float(doc["stackBb"])] * n
        sb, bb = doc["blindsBb"]
        ante = float(doc.get("anteBb", 0) or 0)
        self.inv = [0.0] * n
        self.inv[n - 2], self.inv[n - 1] = float(sb), float(bb)
        self.dead = ante * n
        self.folded, self.allin = set(), set()
        self.acted = [False] * n
        self.last_raise = float(bb)  # size of the last full raise (min-raise increment)
        self.turn = 0 if n > 2 else 0
        self.done = False

    def pot(self):
        return sum(self.inv) + self.dead

    def to_call(self, p):
        return max(self.inv) - self.inv[p]

    def next_actor(self, start):
        for k in range(self.n):
            p = (start + k) % self.n
            if p in self.folded or p in self.allin:
                continue
            if not self.acted[p] or self.inv[p] < max(self.inv) - 1e-9:
                return p
        return None

    def live(self):
        return [p for p in range(self.n) if p not in self.folded]

    def apply(self, p, aid):
        """Apply action id `aid` by seat p. Returns an error string or None."""
        top = max(self.inv)
        if aid == "F":
            if self.to_call(p) <= 1e-9:
                return "fold with nothing to call"
            self.folded.add(p)
        elif aid == "C":
            self.inv[p] = min(top, self.stack[p])
            if self.inv[p] >= self.stack[p] - 1e-9:
                self.allin.add(p)
        elif aid == "A" or aid.startswith("R"):
            to = self.stack[p] if aid == "A" else float(aid[1:])
            if to > self.stack[p] + 1e-6:
                return f"raise to {to} exceeds the stack"
            if to <= top + 1e-9:
                return f"raise to {to} does not exceed the current bet {top}"
            if aid != "A" and to - top < self.last_raise - 1e-6:
                return f"raise to {to} is below a min-raise (last raise {self.last_raise})"
            if to - top >= self.last_raise - 1e-9:
                self.last_raise = to - top
                for q in range(self.n):
                    self.acted[q] = False
            self.inv[p] = to
            if to >= self.stack[p] - 1e-9:
                self.allin.add(p)
        else:
            return f"unknown action id {aid}"
        self.acted[p] = True
        if len(self.live()) == 1:
            self.done = True
        return None


def replay(doc, key):
    """Replay a node key. Returns (table, next actor or None, error)."""
    t = Table(doc)
    actor = t.next_actor(0)
    if key == "":
        return t, actor, None
    for aid in key.split("/"):
        if actor is None or t.done:
            return t, None, f"action {aid} after the betting closed"
        err = t.apply(actor, aid)
        if err:
            return t, None, f"{t.players[actor]}: {err}"
        actor = None if t.done else t.next_actor((actor + 1) % t.n)
    return t, actor, None


def postflop_order(players):
    n = len(players)
    if n == 2:
        return [1, 0]
    return [n - 2, n - 1] + list(range(n - 2))


def is_num(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool)


def validate(doc):
    errs = []

    def err(msg):
        errs.append(msg)

    for k in ("version", "id", "title", "players", "stackBb", "blindsBb", "anteBb", "rake", "solver",
              "notes", "hands", "nodes", "flops"):
        if k not in doc:
            err(f"missing top-level field {k}")
    if errs:
        return errs
    if doc["version"] != 1:
        err(f"version {doc['version']} != 1")
    if doc["hands"] != HANDS:
        err("hands are not the 169 classes in the required order")
    for k in ("pct", "capBb", "noFlopNoDrop"):
        if k not in doc["rake"]:
            err(f"rake.{k} missing")
    s = doc["solver"]
    for k in ("name", "repo", "commit", "settings", "accuracy", "generatedAt"):
        if k not in s:
            err(f"solver.{k} missing")
    acc = s.get("accuracy", {})
    if not is_num(acc.get("value")) or not acc.get("unit"):
        err("solver.accuracy needs a numeric value and a unit")
    players = doc["players"]
    nodes = doc["nodes"]
    if "" not in nodes:
        err("root node '' missing")

    for key, nd in nodes.items():
        where = f"node '{key}'"
        acts = nd.get("actions") or []
        ids = [a.get("id") for a in acts]
        if len(set(ids)) != len(ids):
            err(f"{where}: duplicate action ids {ids}")
        for a in acts:
            kind = a.get("kind")
            if kind not in ("fold", "call", "raise", "allin"):
                err(f"{where}: bad action kind {kind}")
            elif kind == "fold" and a["id"] != "F" or kind == "call" and a["id"] != "C":
                err(f"{where}: id {a['id']} does not match kind {kind}")
            elif kind == "raise" and (not is_num(a.get("toBb")) or a["id"] != "R" + f"{round(a['toBb'], 2):g}"):
                err(f"{where}: raise id {a['id']} does not match toBb {a.get('toBb')}")
            elif kind == "allin" and (a["id"] != "A" or not is_num(a.get("toBb"))):
                err(f"{where}: all-in action must be id A with toBb")
        strat = nd.get("strategy")
        if not isinstance(strat, list) or len(strat) != 169:
            err(f"{where}: strategy must have 169 rows")
        else:
            for i, row in enumerate(strat):
                if len(row) != len(acts):
                    err(f"{where}: {HANDS[i]} row has {len(row)} entries for {len(acts)} actions")
                    break
                if any(not is_num(v) or v < -1e-9 or v > 1 + 1e-9 for v in row):
                    err(f"{where}: {HANDS[i]} has a frequency outside 0..1")
                    break
                if abs(sum(row) - 1) > TOL:
                    err(f"{where}: {HANDS[i]} sums to {sum(row)}")
                    break
        if "ev" in nd and (len(nd["ev"]) != 169 or not all(is_num(v) for v in nd["ev"])):
            err(f"{where}: ev must be 169 numbers")
        if "actionEv" in nd:
            aev = nd["actionEv"]
            if len(aev) != 169 or any(len(r) != len(acts) or not all(is_num(v) for v in r) for r in aev):
                err(f"{where}: actionEv must be 169 rows of {len(acts)} numbers")
        # key consistency
        if key != "":
            parent, _, last = key.rpartition("/")
            if parent not in nodes:
                err(f"{where}: parent '{parent}' missing")
            elif last not in [a["id"] for a in nodes[parent]["actions"]]:
                err(f"{where}: '{last}' is not an action of '{parent}'")
        # replay
        t, actor, rerr = replay(doc, key)
        if rerr:
            err(f"{where}: replay failed: {rerr}")
            continue
        if actor is None:
            err(f"{where}: betting is closed here, there is no actor")
            continue
        if nd.get("actor") != players[actor]:
            err(f"{where}: actor {nd.get('actor')} but {players[actor]} is next to act")
        if not is_num(nd.get("potBb")) or abs(nd["potBb"] - t.pot()) > TOL:
            err(f"{where}: potBb {nd.get('potBb')} but the line puts {t.pot():g} in the pot")
        if not is_num(nd.get("toCallBb")) or abs(nd["toCallBb"] - t.to_call(actor)) > TOL:
            err(f"{where}: toCallBb {nd.get('toCallBb')} but the line gives {t.to_call(actor):g}")
        has_fold = "F" in [a["id"] for a in acts]
        if has_fold != (t.to_call(actor) > 1e-9):
            err(f"{where}: fold offered={has_fold} but toCall={t.to_call(actor):g}")
        for a in acts:
            if a["kind"] in ("raise", "allin") and a.get("toBb", 0) <= max(t.inv) + 1e-9:
                err(f"{where}: {a['id']} does not raise the current bet")

    order = postflop_order(players)
    for i, f in enumerate(doc["flops"]):
        where = f"flop '{f.get('line')}'"
        t, actor, rerr = replay(doc, f.get("line", ""))
        if rerr:
            err(f"{where}: replay failed: {rerr}")
            continue
        if actor is not None or t.done:
            err(f"{where}: the line does not end with a flop")
            continue
        live = t.live()
        if len(live) != 2:
            err(f"{where}: {len(live)} players see this flop")
            continue
        oop, ip = sorted(live, key=order.index)
        if f.get("oop") != players[oop] or f.get("ip") != players[ip]:
            err(f"{where}: oop/ip should be {players[oop]}/{players[ip]}")
        if abs(f.get("potBb", -1) - t.pot()) > TOL:
            err(f"{where}: potBb {f.get('potBb')} != {t.pot():g}")
        eff = min(t.stack[oop] - t.inv[oop], t.stack[ip] - t.inv[ip])
        if abs(f.get("stackBb", -1) - eff) > TOL:
            err(f"{where}: stackBb {f.get('stackBb')} != {eff:g}")
        if not is_num(f.get("reach")) or not 0 <= f["reach"] <= 1:
            err(f"{where}: reach must be within 0..1")
        rng = f.get("ranges", {})
        for p in (players[oop], players[ip]):
            r = rng.get(p)
            if not isinstance(r, list) or len(r) != 169 or any(not is_num(v) or v < 0 or v > 1 for v in r):
                err(f"{where}: ranges.{p} must be 169 weights in 0..1")
        parent, _, last = f["line"].rpartition("/")
        if parent not in nodes or last not in [a["id"] for a in nodes[parent]["actions"]]:
            err(f"{where}: the last action is not in the parent node")
    return errs


def main():
    paths = sys.argv[1:]
    if not paths:
        print(__doc__)
        return 2
    bad = 0
    for path in paths:
        doc = json.load(open(path))
        errs = validate(doc)
        size = os.path.getsize(path)
        rows = sum(len(n["strategy"]) for n in doc.get("nodes", {}).values())
        if errs:
            bad += 1
            print(f"FAIL {path}: {len(errs)} problems")
            for e in errs[:40]:
                print("  -", e)
        else:
            print(f"OK   {path}: {len(doc['nodes'])} nodes, {rows} strategy rows, {len(doc['flops'])} flops, "
                  f"{size / 1e6:.2f} MB")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
