//! Production export for the postflop library: flop and turn strategies of a solved flop game,
//! one byte per (action, combo), in the binary layout described in engine/postflop/FORMAT.md,
//! plus the EV sidecar (per-action EVs of every hand at every flop and turn decision).

use postflop_solver::*;
use std::io::Write;

pub const MAGIC: &[u8; 4] = b"GTOF";
pub const VERSION: u8 = 1;

pub const TAG_DECISION: u8 = 0;
pub const TAG_TURN: u8 = 1;
pub const TAG_RIVER: u8 = 2;
pub const TAG_TERMINAL: u8 = 3;

pub const EV_MAGIC: &[u8; 4] = b"GTOE";
pub const EV_VERSION: u8 = 1;
/// Stored for hands that collide with the board, or whose EV is undefined because the opponent's
/// range cannot be at the node.
pub const EV_MISSING: i16 = i16::MIN;

#[derive(Default)]
pub struct Stats {
    pub flop_nodes: u64,
    pub turn_nodes: u64,
    pub turn_chance_nodes: u64,
    pub river_cuts: u64,
    pub terminals: u64,
    pub cells: u64,
    pub raw_bytes: u64,
    pub zstd_bytes: u64,
    pub ev: Option<EvStats>,
}

#[derive(Default, Clone)]
pub struct EvStats {
    /// Chips per integer step.
    pub unit: f32,
    /// Compressed and decompressed bytes of all chunks of the flop.
    pub bytes: u64,
    pub raw_bytes: u64,
    pub chunks: u32,
    /// Hand-action cells whose EV is defined (not the missing marker).
    pub defined: u64,
    /// Cross-check against postflop-solver's own `expected_values_detail` on every hand that can
    /// reach its node: the number of cells compared and the largest difference, in chips.
    pub checked: u64,
    pub max_diff: f32,
}

fn action_code(a: &Action) -> (u8, u32) {
    match *a {
        Action::Fold => (0, 0),
        Action::Check => (1, 0),
        Action::Call => (2, 0),
        Action::Bet(x) => (3, x as u32),
        Action::Raise(x) => (4, x as u32),
        Action::AllIn(x) => (5, x as u32),
        Action::None | Action::Chance(_) => unreachable!("not a player action"),
    }
}

pub fn card_name(c: u8) -> String {
    let r = b"23456789TJQKA"[(c >> 2) as usize] as char;
    let s = b"cdhs"[(c & 3) as usize] as char;
    format!("{r}{s}")
}

/// Collects the EV tables while the strategy file is written. EVs are read from the solver's
/// stored counterfactual values directly (not through `expected_values_detail`, which returns 0
/// for every hand the acting player never brings to the node), and converted exactly like
/// `expected_values_detail` does:
///
///   EV = cfv * normalizer / (opponent reach weight compatible with the hand) + pot/2 + own bets so far
///
/// which is the chips the player wins from the node on minus the chips they put in from the node on.
struct EvCollector {
    unit: f32,
    pot: i32,
    num_combinations: f64,
    compressed: bool,
    /// Per player: card pair (c1 * 52 + c2, c1 < c2) to hand index, or u16::MAX.
    index_of: [Vec<u16>; 2],
    /// Bit r of entry s: the flop has a card of rank r and suit s (postflop-solver's isomorphism key).
    flop_rankset: [u16; 4],
    /// Chunk 0 is the flop; chunk 1 + c holds the nodes under turn card c.
    chunks: Vec<Vec<i16>>,
    counts: Vec<u32>,
    turn_mask: u64,
    /// Child indices into postflop-solver's own tree (turn deals use the representative card).
    raw_path: Vec<usize>,
    /// Suits exchanged between the dealt turn card and its representative, if they differ.
    swap: Option<(u8, u8)>,
    stats: EvStats,
}

impl EvCollector {
    fn new(game: &PostFlopGame, pot: i32, unit: f32) -> Self {
        let mut index_of = [vec![u16::MAX; 52 * 52], vec![u16::MAX; 52 * 52]];
        for (p, table) in index_of.iter_mut().enumerate() {
            for (i, &(c1, c2)) in game.private_cards(p).iter().enumerate() {
                table[c1 as usize * 52 + c2 as usize] = i as u16;
            }
        }
        // The same sum postflop-solver uses to normalize its counterfactual values.
        let mut num_combinations = 0.0f64;
        let (h0, h1) = (game.private_cards(0), game.private_cards(1));
        let (w0, w1) = (game.initial_weights(0), game.initial_weights(1));
        for (&(a, b), &x) in h0.iter().zip(w0) {
            let m0 = (1u64 << a) | (1u64 << b);
            for (&(c, d), &y) in h1.iter().zip(w1) {
                if m0 & ((1u64 << c) | (1u64 << d)) == 0 {
                    num_combinations += x as f64 * y as f64;
                }
            }
        }
        let mut flop_rankset = [0u16; 4];
        for &c in &game.card_config().flop {
            flop_rankset[(c & 3) as usize] |= 1 << (c >> 2);
        }
        Self {
            unit,
            pot,
            num_combinations,
            compressed: game.is_compression_enabled(),
            index_of,
            flop_rankset,
            chunks: vec![Vec::new(); 53],
            counts: vec![0; 53],
            turn_mask: 0,
            raw_path: Vec::new(),
            swap: None,
            stats: EvStats { unit, ..Default::default() },
        }
    }

    /// The child of postflop-solver's turn chance node that holds `card`, and the suit swap that
    /// maps the representative's hands onto the dealt card's (postflop-solver stores one subtree
    /// per class of suit-isomorphic turn cards, represented by the card with the lowest suit).
    fn turn_child(&self, reps: &[u8], card: u8) -> (usize, Option<(u8, u8)>) {
        if let Some(i) = reps.iter().position(|&c| c == card) {
            return (i, None);
        }
        let (rank, s1) = (card >> 2, card & 3);
        for s2 in 0..s1 {
            if self.flop_rankset[s2 as usize] != self.flop_rankset[s1 as usize] {
                continue;
            }
            if let Some(i) = reps.iter().position(|&c| c == rank * 4 + s2) {
                return (i, Some((s1, s2)));
            }
        }
        panic!("no representative for turn card {}", card_name(card));
    }

    fn hand_index(&self, player: usize, a: u8, b: u8) -> Option<usize> {
        let (lo, hi) = if a < b { (a, b) } else { (b, a) };
        match self.index_of[player][lo as usize * 52 + hi as usize] {
            u16::MAX => None,
            i => Some(i as usize),
        }
    }

    fn raw_cfvalues(&self, game: &PostFlopGame) -> Vec<f32> {
        fn go(node: &PostFlopNode, steps: &[usize], compressed: bool) -> Vec<f32> {
            match steps.split_first() {
                Some((&i, rest)) => go(&node.play(i), rest, compressed),
                None if compressed => {
                    let s = node.cfvalue_scale() / i16::MAX as f32;
                    node.cfvalues_compressed().iter().map(|&x| x as f32 * s).collect()
                }
                None => node.cfvalues().to_vec(),
            }
        }
        go(&game.root(), &self.raw_path, self.compressed)
    }

    /// Appends the current decision node's EV table to `chunk`.
    fn record(&mut self, game: &mut PostFlopGame, chunk: usize, actions: &[Action], board_mask: u64) {
        let player = game.current_player();
        let opp = player ^ 1;
        let hands = game.private_cards(player).to_vec();
        let n = hands.len();
        let k = actions.len();
        let raw = self.raw_cfvalues(game);
        assert_eq!(raw.len(), k * n, "stored counterfactual values have an unexpected length");

        // Hand h of the dealt board is hand perm[h] of the representative subtree.
        let perm: Vec<usize> = match self.swap {
            None => (0..n).collect(),
            Some((s1, s2)) => {
                let sw = |c: u8| match c & 3 {
                    s if s == s1 => c - s1 + s2,
                    s if s == s2 => c - s2 + s1,
                    _ => c,
                };
                hands
                    .iter()
                    .map(|&(a, b)| self.hand_index(player, sw(a), sw(b)).expect("suit-swapped hand is in the range"))
                    .collect()
            }
        };

        // The opponent's reach weight compatible with each of our hands (postflop-solver's
        // normalized weight without our own weight factored in).
        let ow = game.weights(opp);
        let oh = game.private_cards(opp);
        let mut total = 0.0f64;
        let mut minus = [0.0f64; 52];
        for (&(a, b), &w) in oh.iter().zip(ow) {
            if board_mask & ((1u64 << a) | (1u64 << b)) != 0 {
                continue;
            }
            total += w as f64;
            minus[a as usize] += w as f64;
            minus[b as usize] += w as f64;
        }
        let under_turn = game.current_board().len() == 4;
        let normalizer = self.num_combinations * if under_turn { 45.0 } else { 1.0 };
        let offset = self.pot as f64 * 0.5 + game.total_bet_amount()[player] as f64;
        let mut ev = vec![f32::NAN; k * n];
        let mut opp_ws = vec![0.0f64; n];
        for (h, &(a, b)) in hands.iter().enumerate() {
            if board_mask & ((1u64 << a) | (1u64 << b)) != 0 {
                continue;
            }
            let same = self.hand_index(opp, a, b).map_or(0.0, |j| ow[j] as f64);
            let opp_w = total - minus[a as usize] - minus[b as usize] + same;
            opp_ws[h] = opp_w;
            // A range the opponent cannot hold here (beyond float noise): the EV is undefined.
            if opp_w <= 1e-9 {
                continue;
            }
            for (ai, act) in actions.iter().enumerate() {
                ev[ai * n + h] = if *act == Action::Fold {
                    0.0
                } else {
                    (raw[ai * n + perm[h]] as f64 * normalizer / opp_w + offset) as f32
                };
            }
        }

        // Cross-check against the solver's own conversion where it is defined (our hands that reach
        // the node), skipping weights so small that its f32 arithmetic loses precision.
        game.cache_normalized_weights();
        let detail = game.expected_values_detail(player);
        let own = game.weights(player);
        for h in 0..n {
            if own[h] < 1e-6 || opp_ws[h] < 1e-6 {
                continue;
            }
            for ai in 0..k {
                let x = ev[ai * n + h];
                if x.is_nan() {
                    continue;
                }
                let d = (x - detail[ai * n + h]).abs();
                self.stats.checked += 1;
                if d > self.stats.max_diff {
                    self.stats.max_diff = d;
                }
            }
        }

        let out = &mut self.chunks[chunk];
        out.reserve(k * n);
        for &x in &ev {
            out.push(if x.is_nan() {
                EV_MISSING
            } else {
                self.stats.defined += 1;
                (x / self.unit).round().clamp(-32767.0, 32767.0) as i16
            });
        }
        self.counts[chunk] += 1;
    }

    /// Writes `<dir>/flop.zst` and `<dir>/<card>.zst` (FORMAT.md, "EV sidecar").
    fn write(mut self, dir: &str, level: i32) -> EvStats {
        std::fs::create_dir_all(dir).expect("create EV dir");
        for chunk in 0..53 {
            if chunk > 0 && self.turn_mask & (1u64 << (chunk - 1)) == 0 {
                continue;
            }
            let card = if chunk == 0 { 255u8 } else { (chunk - 1) as u8 };
            let values = std::mem::take(&mut self.chunks[chunk]);
            let mut out = Vec::with_capacity(16 + 2 * values.len());
            out.extend_from_slice(EV_MAGIC);
            out.push(EV_VERSION);
            out.push(if chunk == 0 { 0 } else { 1 });
            out.push(card);
            out.push(0); // reserved: keeps unit, count and the i16 values aligned
            out.extend_from_slice(&self.unit.to_le_bytes());
            out.extend_from_slice(&self.counts[chunk].to_le_bytes());
            // Byte planes: every value's low byte, then every value's high byte (compresses ~15%
            // better than interleaved i16).
            out.extend(values.iter().map(|v| v.to_le_bytes()[0]));
            out.extend(values.iter().map(|v| v.to_le_bytes()[1]));
            let packed = zstd::bulk::compress(&out, level).expect("zstd");
            let name = if chunk == 0 { "flop".to_string() } else { card_name(card) };
            std::fs::write(format!("{dir}/{name}.zst"), &packed).expect("write EV chunk");
            self.stats.bytes += packed.len() as u64;
            self.stats.raw_bytes += out.len() as u64;
            self.stats.chunks += 1;
        }
        self.stats
    }
}

fn walk(
    game: &mut PostFlopGame,
    path: &mut Vec<usize>,
    out: &mut Vec<u8>,
    s: &mut Stats,
    mut ev: Option<&mut EvCollector>,
    chunk: usize,
) {
    if game.is_terminal_node() {
        out.push(TAG_TERMINAL);
        s.terminals += 1;
        return;
    }
    if game.is_chance_node() {
        if game.current_board().len() >= 4 {
            // The river is not stored: the site re-solves it in the browser.
            out.push(TAG_RIVER);
            s.river_cuts += 1;
            return;
        }
        // Every dealable turn card, not only the suit-isomorphism representatives, so a reader
        // never has to map suits. `play` handles the isomorphic cards itself.
        let mask = game.possible_cards();
        let cards: Vec<usize> = (0..52).filter(|i| mask & (1u64 << i) != 0).collect();
        let reps: Vec<u8> = game
            .available_actions()
            .iter()
            .map(|a| match a {
                Action::Chance(c) => *c,
                _ => unreachable!("turn deal with a player action"),
            })
            .collect();
        out.push(TAG_TURN);
        out.push(cards.len() as u8);
        out.extend(cards.iter().map(|&c| c as u8));
        s.turn_chance_nodes += 1;
        for card in cards {
            if let Some(e) = ev.as_deref_mut() {
                let (child, swap) = e.turn_child(&reps, card as u8);
                e.raw_path.push(child);
                e.swap = swap;
                e.turn_mask |= 1u64 << card;
            }
            path.push(card);
            game.play(card);
            walk(game, path, out, s, ev.as_deref_mut(), 1 + card);
            path.pop();
            game.apply_history(path);
            if let Some(e) = ev.as_deref_mut() {
                e.raw_path.pop();
                e.swap = None;
            }
        }
        return;
    }

    let player = game.current_player();
    let hands = game.private_cards(player).to_vec();
    let actions = game.available_actions();
    let strategy = game.strategy();
    let n = hands.len();
    let board_mask = game.current_board().iter().fold(0u64, |m, &c| m | (1u64 << c));
    if game.current_board().len() == 3 {
        s.flop_nodes += 1;
    } else {
        s.turn_nodes += 1;
    }

    out.push(TAG_DECISION);
    out.push(player as u8);
    out.push(actions.len() as u8);
    for a in &actions {
        let (kind, amount) = action_code(a);
        out.push(kind);
        out.extend_from_slice(&amount.to_le_bytes());
    }
    for a in 0..actions.len() {
        for (h, &(c1, c2)) in hands.iter().enumerate() {
            let blocked = board_mask & ((1u64 << c1) | (1u64 << c2)) != 0;
            let p = if blocked { 0.0 } else { strategy[a * n + h] };
            out.push((p.clamp(0.0, 1.0) * 255.0).round() as u8);
        }
    }
    s.cells += (actions.len() * n) as u64;
    if let Some(e) = ev.as_deref_mut() {
        e.record(game, chunk, &actions, board_mask);
    }

    for a in 0..actions.len() {
        if let Some(e) = ev.as_deref_mut() {
            e.raw_path.push(a);
        }
        path.push(a);
        game.play(a);
        walk(game, path, out, s, ev.as_deref_mut(), chunk);
        path.pop();
        game.apply_history(path);
        if let Some(e) = ev.as_deref_mut() {
            e.raw_path.pop();
        }
    }
}

/// Writes `path` (zstd-compressed) and returns the counts and sizes. With `ev = Some((unit, dir))`
/// it also writes the EV sidecar chunks into `dir`.
pub fn write(game: &mut PostFlopGame, pot: i32, stack: i32, path: &str, level: i32, ev: Option<(f32, &str)>) -> Stats {
    let mut out = Vec::new();
    out.extend_from_slice(MAGIC);
    out.push(VERSION);
    let flop = game.card_config().flop;
    out.extend(flop.iter().copied());
    out.extend_from_slice(&(pot as u32).to_le_bytes());
    out.extend_from_slice(&(stack as u32).to_le_bytes());
    for p in 0..2 {
        let hands = game.private_cards(p);
        out.extend_from_slice(&(hands.len() as u16).to_le_bytes());
        for &(c1, c2) in hands {
            out.push(c1);
            out.push(c2);
        }
    }

    let mut s = Stats::default();
    let mut collector = ev.map(|(unit, _)| EvCollector::new(game, pot, unit));
    game.back_to_root();
    walk(game, &mut Vec::new(), &mut out, &mut s, collector.as_mut(), 0);
    game.back_to_root();

    let packed = zstd::bulk::compress(&out, level).expect("zstd");
    if let Some(dir) = std::path::Path::new(path).parent() {
        std::fs::create_dir_all(dir).expect("create output dir");
    }
    std::fs::File::create(path).and_then(|mut f| f.write_all(&packed)).expect("write library file");
    s.raw_bytes = out.len() as u64;
    s.zstd_bytes = packed.len() as u64;
    drop(out);
    if let (Some(c), Some((_, dir))) = (collector, ev) {
        s.ev = Some(c.write(dir, level));
    }
    s
}
