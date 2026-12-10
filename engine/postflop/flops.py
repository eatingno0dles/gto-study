#!/usr/bin/env python3
"""Chooses the representative flop subset for the postflop library.

Writes engine/postflop/flops.json: the selected flops (with the share of all flops each one
stands for) and, for every one of the 1,755 strategically distinct flops, the selected flop
that represents it. The method is described in README.md ("Which flops").

Usage: python3 engine/postflop/flops.py [--count 80] [--out engine/postflop/flops.json]
Standard library only; deterministic.
"""

import argparse
import itertools
import json
from collections import defaultdict
from pathlib import Path

RANKS = "23456789TJQKA"
SUITS = "cdhs"  # card id = rank * 4 + suit, as in postflop-solver
DISPLAY_SUITS = "shd"  # suits relabelled in order of first appearance

STRATA = [
    ("rainbow", "Rainbow, unpaired"),
    ("twotone", "Two-tone, unpaired"),
    ("monotone", "Monotone"),
    ("paired-twotone", "Paired, two-tone"),
    ("paired-rainbow", "Paired, rainbow"),
    ("trips", "Trips"),
]


def canonical(cards):
    """The lexicographically smallest relabelling over all 24 suit permutations.

    Cards are (rank, suit). Sorted by rank descending, then suit, so the result is unique per
    isomorphism class.
    """
    best = None
    for perm in itertools.permutations(range(4)):
        relabelled = sorted(((r, perm[s]) for r, s in cards), key=lambda c: (-c[0], c[1]))
        key = tuple(relabelled)
        if best is None or key < best:
            best = key
    return best


def display(cards):
    """'Ks9s4s', 'Td9d6h' style: ranks high to low, suits renamed s, h, d by first appearance."""
    names = {}
    out = []
    for r, s in cards:
        if s not in names:
            names[s] = DISPLAY_SUITS[len(names)]
        out.append(RANKS[r] + names[s])
    return "".join(out)


def stratum(cards):
    ranks = [r for r, _ in cards]
    suits = {s for _, s in cards}
    distinct = len(set(ranks))
    if distinct == 1:
        return "trips"
    if distinct == 2:
        return "paired-twotone" if len(suits) == 2 else "paired-rainbow"
    return {1: "monotone", 2: "twotone", 3: "rainbow"}[len(suits)]


def suit_pattern(cards):
    """For two-tone unpaired boards: which two cards share a suit (0 = top two, 1 = top and bottom, 2 = bottom two)."""
    (_, a), (_, b), (_, c) = cards
    if a == b:
        return 0
    if a == c:
        return 1
    return 2


def sort_key(cards):
    ranks = tuple(-r for r, _ in cards)
    pattern = suit_pattern(cards) if stratum(cards) == "twotone" else 0
    return ranks + (pattern,)


def allocate(weights, total):
    """Largest-remainder allocation of `total` slots, at least one per stratum."""
    grand = sum(weights.values())
    quota = {k: total * w / grand for k, w in weights.items()}
    alloc = {k: max(1, int(q)) for k, q in quota.items()}
    while sum(alloc.values()) < total:
        k = max(quota, key=lambda k: quota[k] - alloc[k])
        alloc[k] += 1
    while sum(alloc.values()) > total:
        k = max((k for k in alloc if alloc[k] > 1), key=lambda k: alloc[k] - quota[k])
        alloc[k] -= 1
    return alloc


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--count", type=int, default=80)
    ap.add_argument("--out", default=str(Path(__file__).with_name("flops.json")))
    args = ap.parse_args()

    deck = [(r, s) for r in range(13) for s in range(4)]
    classes = defaultdict(int)
    for combo in itertools.combinations(deck, 3):
        classes[canonical(combo)] += 1
    total_flops = sum(classes.values())
    assert total_flops == 22100 and len(classes) == 1755, (total_flops, len(classes))

    by_stratum = defaultdict(list)
    for cards, w in classes.items():
        by_stratum[stratum(cards)].append((cards, w))
    alloc = allocate({k: sum(w for _, w in v) for k, v in by_stratum.items()}, args.count)

    selected = []
    represents = {}
    for key, _label in STRATA:
        members = sorted(by_stratum[key], key=lambda m: sort_key(m[0]))
        k = alloc[key]
        weight = sum(w for _, w in members)
        # Split the stratum, in sort order, into k segments of equal weight. Each segment is
        # represented by its weighted median flop and stands for all the flops in the segment.
        segments = [[] for _ in range(k)]
        cum = 0
        for cards, w in members:
            mid = cum + w / 2
            segments[min(k - 1, int(mid * k / weight))].append((cards, w))
            cum += w
        for seg in segments:
            if not seg:
                continue
            seg_weight = sum(w for _, w in seg)
            acc = 0
            rep = seg[-1][0]
            for cards, w in seg:
                acc += w
                if acc >= seg_weight / 2:
                    rep = cards
                    break
            name = display(rep)
            selected.append(
                {
                    "flop": name,
                    "stratum": key,
                    "flops": seg_weight,
                    "share": round(seg_weight / total_flops, 6),
                    "classes": len(seg),
                }
            )
            for cards, _ in seg:
                represents[display(cards)] = name

    for i, f in enumerate(selected):
        f["index"] = i
    proof = [f["flop"] for f in selected[::10]]
    out = {
        "version": 1,
        "method": "Stratified, weighted-quantile selection; see engine/postflop/README.md (Which flops).",
        "totalFlops": total_flops,
        "classes": len(classes),
        "count": len(selected),
        "strata": [
            {
                "id": key,
                "label": label,
                "flops": sum(w for _, w in by_stratum[key]),
                "classes": len(by_stratum[key]),
                "selected": alloc[key],
            }
            for key, label in STRATA
        ],
        "proof": proof,
        "selected": selected,
        "represents": dict(sorted(represents.items())),
    }
    Path(args.out).write_text(json.dumps(out, indent=1) + "\n")
    print(f"{len(selected)} flops selected from {len(classes)} classes; proof batch: {', '.join(proof)}")
    for s in out["strata"]:
        print(f"  {s['label']:20s} {s['flops']:6d} flops ({100 * s['flops'] / total_flops:5.2f}%) -> {s['selected']}")


if __name__ == "__main__":
    main()
