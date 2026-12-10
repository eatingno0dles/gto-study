# Postflop library format, version 1

One solved flop is one file, `<flop>.bin.zst`. Each spot also has a manifest, `index.json`. Both are
published under `postflop/v1/<spot-id>/` (in R2, and in the workflow artifact).

`validate.mjs` is the reference decoder; `solver-cli/src/library.rs` is the writer.

## Conventions

- **Cards** are integers 0–51: `card = rank * 4 + suit`, rank 0 = deuce … 12 = ace, suit
  0 = clubs, 1 = diamonds, 2 = hearts, 3 = spades (postflop-solver's encoding).
- **Chips:** 1bb = 10 chips. All amounts in the file are chips.
- **Players:** 0 = out of position (OOP, acts first after the flop), 1 = in position (IP).
- **Flop names** such as `Ks9s4s` list the ranks high to low; the file holds the exact cards.
- Integers are little-endian.

## `<flop>.bin.zst`

The file is zstd-compressed (level 19). Decompressed, it is:

| Field | Type | Meaning |
| --- | --- | --- |
| magic | 4 bytes | `GTOF` |
| version | u8 | `1` |
| flop | 3 × u8 | the three board cards |
| pot | u32 | pot at the start of the flop, chips |
| stack | u32 | effective stack at the start of the flop, chips |
| hands OOP | u16 `n0`, then `n0` × (u8, u8) | every private hand OOP can hold (lower card first) |
| hands IP | u16 `n1`, then `n1` × (u8, u8) | the same for IP |
| tree | node | the root node, followed by all nodes in depth-first order |

The hand lists cover every combo in the player's range that does not collide with the flop. A hand's
position in its list is its index in every strategy table for that player. The lists do not carry
range weights; the weights come from the preflop solution named in `index.json`
(`spot.preflop`, `spot.line`), and each hand's weight is its class weight.

### Nodes

Every node starts with a one-byte tag:

| Tag | Node | Payload | Followed by |
| --- | --- | --- | --- |
| 0 | decision | player u8, action count `k` u8, `k` × (kind u8, amount u32), strategy `k × n` u8 | `k` child nodes, in action order |
| 1 | turn deal | card count `m` u8, `m` × card u8 | `m` child nodes, one per card, in the listed order |
| 2 | river deal | none | nothing: the river is not stored |
| 3 | terminal | none | nothing (a fold) |

**Action kinds:** 0 fold, 1 check, 2 call, 3 bet, 4 raise, 5 all-in. For bet, raise and all-in the
amount is the total the acting player has put in **on this street** after the action (a "raise to"
amount); it is 0 for fold, check and call. The pot at the start of a street is
`pot + 2 × (chips each player put in on earlier streets)`.

**Strategy:** `n` is the length of the acting player's hand list. The table is action-major: the
probability of action `a` with hand `h` is `strategy[a * n + h] / 255`. Values are rounded to the
nearest 1/255, so a hand's values sum to 255 within ±⌈k/2⌉; renormalize if exact sums matter. Hands
that collide with the current board (the flop, plus the turn card under a turn deal) are all zeros.
Hands that are in the list but can no longer reach the node still have a strategy; use the reach
probabilities (the product of each player's own action probabilities along the path) to weight them.

**Turn deals** list every card that can come (49 of them), not just suit-isomorphic representatives,
so a reader never needs to map suits. Under a turn card, the decision nodes are turn decisions and the
next deal is a river deal (tag 2), which marks where the site re-solves the river in the browser.
After an all-in and call on the flop, the turn deal is followed directly by river deals.

## `index.json`

```jsonc
{
  "version": 1,
  "format": 1,                       // the .bin.zst version
  "spot": {                          // which preflop line the ranges come from
    "id": "srp-btn-bb", "label": "BTN opens 2.5bb, BB calls",
    "preflop": "6max-100bb-nl", "line": "F/F/F/R2.5/F/C",
    "oop": "BB", "ip": "BTN", "potBb": 5.5, "stackBb": 97.5, "reach": 0.055
  },
  "settings": {                      // the betting tree and solve target, shared by all flops
    "tree": "lean",
    "sizes": { "flop": ["33%, 75%", "3x"], "turn": ["66%", "3x"], "river": ["75%", "3x"] },
    "addAllinThreshold": 1.5, "forceAllinThreshold": 0.15, "mergingThreshold": 0.1,
    "targetPctPot": 0.3, "pot": 55, "stack": 975, "chipsPerBb": 10
  },
  "solver": { "name": "postflop-solver", "repo": "…", "commit": "…" },
  "flopSet": { "count": 80, "classes": 1755, "file": "engine/postflop/flops.json" },
  "generatedAt": "…", "runUrl": "…",
  "flops": [
    {
      "flop": "AsKh7d", "file": "AsKh7d.bin.zst", "bytes": 0, "rawBytes": 0,
      "stratum": "rainbow",          // from flops.json
      "share": 0.0119,               // share of all 22,100 flops this flop stands for
      "hands": [0, 0],               // hand-list lengths, OOP and IP
      "iterations": 0,
      "exploitabilityPctPot": 0.0,   // measured at the end of the solve
      "reachedTarget": true,
      "compressed": false,           // true if the solve used 16-bit storage
      "solveS": 0, "wallS": 0, "peakRssBytes": 0,
      "ev": [0, 0], "equity": [0, 0],   // range averages, chips and fraction; OOP, IP
      "root": { "player": 0, "actions": ["Check", "Bet 18", "Bet 41"], "frequencies": [0, 0, 0] }
    }
  ],
  "failed": [ { "flop": "…", "exitCode": 1 } ]   // flops that failed in the run that wrote this index
}
```

`flops.json` (committed next to this file) also maps each of the 1,755 strategically distinct flops
to the selected flop that represents it (`represents`), so the site can pick the closest solved flop
for any board.

## Versioning

A change to the binary layout bumps the magic-adjacent `version` byte and the `postflop/v<N>/`
prefix, so old and new files can live side by side.
