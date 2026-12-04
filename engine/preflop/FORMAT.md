# Preflop range JSON, version 1

The source of truth for `public/data/preflop/<id>.json`, written by `engine/preflop/export.py`
and checked by `engine/preflop/validate.py`. One file per solved configuration.

```jsonc
{
  "version": 1,
  "id": "6max-100bb-nl",
  "title": "6-max cash, 100bb, no rake",
  "players": ["UTG", "HJ", "CO", "BTN", "SB", "BB"],     // preflop action order
  "stackBb": 100, "blindsBb": [0.5, 1], "anteBb": 0,
  "rake": { "pct": 0, "capBb": 0, "noFlopNoDrop": true },
  "solver": {
    "name": "GTOpen", "repo": "https://github.com/MatthewPDingle/GTOpen", "commit": "<sha>",
    "settings": { /* anything that defines the solve: iterations, tree sizes, model options */ },
    "accuracy": { "value": 0.0, "unit": "<e.g. bb/hand best-response gap>", "note": "<what it means>" },
    "generatedAt": "<ISO timestamp>"
  },
  "notes": ["<plain-English caveats, e.g. preflop model approximations>"],
  // The 169 hand classes, in this exact order: the 13x13 grid read row by row, rows and columns running
  // A,K,Q,J,T,9,8,7,6,5,4,3,2; above the diagonal suited, below offsuit, diagonal pairs.
  // i.e. ["AA","AKs","AQs",...,"A2s","AKo","KK","KQs",...,"K2s","AQo","KQo","QQ",...,"32o","22"]
  "hands": ["AA", "AKs", "..."],
  // One entry per decision node reached with positive probability. Key = the actions taken so far,
  // joined by "/" using the action ids below; the root (UTG to act) is "".
  // Example: "F/F/F/R2.5/F" = UTG, HJ, CO fold, BTN raises to 2.5bb, SB folds; BB to act.
  "nodes": {
    "": {
      "actor": "UTG",
      "potBb": 1.5,            // chips in the middle before this decision
      "toCallBb": 1,           // amount the actor must add to call
      "actions": [
        { "id": "F", "kind": "fold" },
        { "id": "C", "kind": "call" },                       // call or check; omit if not allowed
        { "id": "R2.5", "kind": "raise", "toBb": 2.5 },      // id = "R" + total amount raised to, in bb
        { "id": "A", "kind": "allin", "toBb": 100 }
      ],
      // 169 rows in "hands" order; each row = frequency of each action, same order as "actions", sums to 1.
      "strategy": [[1, 0, 0, 0], "..."],
      "ev": [/* optional: 169 numbers, the actor's EV in bb per hand class at this node, if GTOpen provides it */],
      "actionEv": [/* optional: 169 rows in "hands" order; each row = the actor's EV in bb for taking each
                      action (same order as "actions") with that hand class at this node */]
    }
  },
  // Every line that ends with exactly two players seeing a flop (multiway flops: list them separately below or omit).
  "flops": [
    {
      "line": "F/F/F/R2.5/F/C",
      "oop": "BB", "ip": "BTN",
      "potBb": 5.5, "stackBb": 97.5,       // effective stack behind
      "reach": 0.0,                        // probability this line occurs (product over all players' frequencies, averaged over hands)
      "ranges": { "BB": [/* 169 weights 0..1 */], "BTN": [/* 169 weights */] }   // each player's range entering the flop
    }
  ]
}
```

## Details the exporter fixes

These follow from the spec above; they are what `export.py` writes and `validate.py` checks.

- **Action ids.** `F` fold, `C` call or check (kind `"call"` for both), `R<x>` raise to a total of
  `x` bb (`x` printed with at most two decimals and no trailing zeros, e.g. `R2.5`, `R10`, `R17.25`;
  `toBb` holds the same amount), `A` all-in (`toBb` = the stack it puts in). Ids are unique within a node.
- **Numbers** are plain JSON numbers; whole numbers are written without a decimal point.
  Strategy frequencies have 4 decimals (3 when the file had to be shrunk, see below), and each row is
  adjusted so it sums to exactly 1 in decimal (the largest entry absorbs the rounding).
- **potBb** includes the blinds and antes; **toCallBb** = the largest amount anyone has put in minus what
  the actor has put in. Both follow from replaying the key with standard no-limit rules from the blinds.
- **EV convention (`ev`, `actionEv`).** bb, relative to folding at this node: folding is 0, and any other
  action's EV is the actor's expected final result for the hand plus what it has already put in. This is
  the usual solver display convention (money already in the pot is sunk), so EV lost by a choice is
  `max(actionEv[h]) - actionEv[h][chosen]`. Values are conditional on holding the hand class (blockers
  included) and assume every later decision, the actor's own included, follows the solved strategy.
  `ev[h] = sum over actions of strategy[h][a] * actionEv[h][a]`. Values are rounded to 0.001 bb.
- **Hands not in the actor's range.** A row is still given for every class. Where the actor never holds a
  class at that node (it folded or took another action with it earlier), the solver's strategy is undefined;
  the row then shows the action with the highest `actionEv` (a pure best response) and its EVs are still the
  counterfactual values of holding that hand there. The actor's range at a node is the product of its own
  earlier rows along the key: `range[h] = prod over earlier nodes k with the same actor of strategy_k[h][action taken]`.
- **Which nodes are included.** A node's reach is the product of every player's action frequencies along
  the key, averaged over that player's hands (combo-weighted, ignoring card removal); the root has reach 1.
  The file includes the nodes whose reach is at least `solver.settings.export.nodesMinReach` (normally
  1e-6, and 1e-5 or more only when the file would exceed ~8 MB; then strategies use 3 decimals and
  `solver.settings.export.shrunkForSize` is true). Every included node's parent is included, so keys
  stay consistent. An action whose child node is missing either ends the betting (a fold-out or a flop)
  or leads to a line below that reach.
- **Flops.** Two-player flops only, sorted by reach (largest first), with the same reach threshold.
  Lines where both players are all-in preflop are listed too (`stackBb` 0). `oop`/`ip` follow
  postflop order (SB, BB, then UTG..BTN). `ranges` are the fraction of each hand class's combos each
  player still holds (0..1). `stackBb` is the smaller of the two stacks behind.
- **Multiway flops** (three or more players) are not listed; `notes` says how many such lines exist and
  their total reach.
