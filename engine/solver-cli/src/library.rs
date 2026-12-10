//! Production export for the postflop library: flop and turn strategies of a solved flop game,
//! one byte per (action, combo), in the binary layout described in engine/postflop/FORMAT.md.

use postflop_solver::*;
use std::io::Write;

pub const MAGIC: &[u8; 4] = b"GTOF";
pub const VERSION: u8 = 1;

pub const TAG_DECISION: u8 = 0;
pub const TAG_TURN: u8 = 1;
pub const TAG_RIVER: u8 = 2;
pub const TAG_TERMINAL: u8 = 3;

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

fn walk(game: &mut PostFlopGame, path: &mut Vec<usize>, out: &mut Vec<u8>, s: &mut Stats) {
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
        out.push(TAG_TURN);
        out.push(cards.len() as u8);
        out.extend(cards.iter().map(|&c| c as u8));
        s.turn_chance_nodes += 1;
        for card in cards {
            path.push(card);
            game.play(card);
            walk(game, path, out, s);
            path.pop();
            game.apply_history(path);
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

    for a in 0..actions.len() {
        path.push(a);
        game.play(a);
        walk(game, path, out, s);
        path.pop();
        game.apply_history(path);
    }
}

/// Writes `path` (zstd-compressed) and returns the counts and sizes.
pub fn write(game: &mut PostFlopGame, pot: i32, stack: i32, path: &str, level: i32) -> Stats {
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
    game.back_to_root();
    walk(game, &mut Vec::new(), &mut out, &mut s);
    game.back_to_root();

    let packed = zstd::bulk::compress(&out, level).expect("zstd");
    if let Some(dir) = std::path::Path::new(path).parent() {
        std::fs::create_dir_all(dir).expect("create output dir");
    }
    std::fs::File::create(path).and_then(|mut f| f.write_all(&packed)).expect("write library file");
    s.raw_bytes = out.len() as u64;
    s.zstd_bytes = packed.len() as u64;
    s
}
