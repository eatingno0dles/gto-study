# Postflop library format, version 1

One solved flop is one file, `<flop>.bin.zst`, plus an optional EV sidecar, the directory
`ev/<flop>/`. Each spot also has a manifest, `index.json`. All are published under
`postflop/v1/<spot-id>/` (in R2, and in the workflow artifact).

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
      "root": { "player": 0, "actions": ["Check", "Bet 18", "Bet 41"], "frequencies": [0, 0, 0] },
      "evBytes": 0, "evUnit": 0.1    // EV sidecar: total compressed bytes of ev/<flop>/, chips per
                                     // step; both absent when the flop has no sidecar
    }
  ],
  "failed": [ { "flop": "…", "exitCode": 1 } ]   // flops that failed in the run that wrote this index
}
```

`ev` is postflop-solver's range average at the flop root: the average over the player's hands,
weighted by each hand's preflop weight times the opponent's preflop weight on hands that do not
share a card with it, of the hand's EV as defined in "EV sidecar" below. The two players' `ev` add
up to the starting pot (the game is zero-sum from there).

`flops.json` (committed next to this file) also maps each of the 1,755 strategically distinct flops
to the selected flop that represents it (`represents`), so the site can pick the closest solved flop
for any board.

## EV sidecar

For every flop and turn decision node, the EV of each action for each hand of the acting player.
It is split so that a reader only downloads what one line needs:

```
ev/<flop>/flop.zst     every flop decision (those under no turn deal)
ev/<flop>/<card>.zst   for each of the 49 turn cards (named like `Ah`, `Tc`): every decision under
                       that card's child of every turn deal
```

Within a chunk, the nodes are in the main file's depth-first order (the order their tag bytes
appear in `<flop>.bin.zst`). No node ids are stored: a reader walks the decoded tree in that order,
counts decision nodes, and takes each node's table in turn.

Each chunk is zstd-compressed (level 19). Decompressed:

| Offset | Field | Type | Meaning |
| --- | --- | --- | --- |
| 0 | magic | 4 bytes | `GTOE` |
| 4 | version | u8 | `1` |
| 5 | kind | u8 | 0 = flop chunk, 1 = turn chunk |
| 6 | card | u8 | the turn card; 255 for the flop chunk |
| 7 | reserved | u8 | 0 (keeps the fields below aligned) |
| 8 | unit | f32 | chips per integer step (0.2 in the library) |
| 12 | count | u32 | number of decision nodes in the chunk |
| 16 | low bytes | `N` × u8 | the low byte of every value |
| 16 + N | high bytes | `N` × u8 | the high byte of every value |

The values are signed 16-bit integers stored as two byte planes (all low bytes, then all high
bytes; value `i` is `int16(low[i] | high[i] << 8)`), which compresses about 15% better than
interleaved pairs. `N` is the sum over the chunk's nodes of `k × n` (actions × the acting player's
hand-list length); each node's table is action-major like its strategy table, so the EV of action
`a` with hand `h` is `value[offset + a * n + h] × unit` chips. `-32768` means no EV: the hand
collides with the board (the flop, plus the turn card in a turn chunk), or the opponent's range
cannot be at the node (it reaches the node with zero weight against this hand), so the EV is
undefined. A hand either has an EV for every action or for none. Hands the acting player
itself never brings to the node still have EVs (the trainer lets a user deviate).

**What the EV is.** The chips the acting player wins from this decision on (their share of the
final pot) minus the chips they put in from this decision on, assuming both players follow the
solved strategies afterwards. Chips put in before the decision, including the preflop pot, are
sunk and do not count. So:

- folding is exactly 0 at every node;
- the EV of a hand at a node is the strategy-weighted sum of its action EVs;
- at the flop root nothing is sunk on the flop yet, so the range average of that hand EV (weighted
  as for `ev` above) is the index's `ev` for OOP; for IP, the same holds for its EVs one node down,
  weighted by how often OOP takes each root action against each IP hand.

This is the convention of postflop-solver's `expected_values_detail` (and of the browser's river
re-solves, `engine/river-wasm`): its EV is the player's payoff relative to the start of the game
(where each player is counted as having put in half the starting pot) plus half the starting pot
plus the player's bets on the flop and turn so far. The writer reads the solver's stored
counterfactual values and applies that conversion itself, so hands with zero reach of their own
get EVs too (`expected_values_detail` returns 0 for them); for every hand that does reach, it
checks its numbers against `expected_values_detail` and stops the export if they differ by more
than 0.05 chips. With `unit` 0.2, values are rounded to the nearest 0.2 chip (0.02bb), which is finer than the solve itself (0.3% of the pot).

Sizes: on a three-bet pot flop (`3bp-sb-btn`, AsKh7d) the 50 chunks are 2.37 MB against a 0.95 MB
strategy file (2.5×): the flop chunk is 16 KB and each turn chunk 41–52 KB, so a hand played to
the river downloads about 70 KB of EVs.

## Versioning

A change to the binary layout bumps the magic-adjacent `version` byte and the `postflop/v<N>/`
prefix, so old and new files can live side by side.
