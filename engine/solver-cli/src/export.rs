//! Export-size measurements for a solved flop game.

use postflop_solver::*;
use std::io::Write;

#[derive(Default)]
struct Counters {
    flop_nodes: u64,
    turn_nodes: u64,
    turn_cards: u64,
    cells: u64,
}

fn board_mask(game: &PostFlopGame) -> u64 {
    game.current_board().iter().fold(0u64, |m, &c| m | (1 << c))
}

/// Depth-first walk over all flop + turn decision nodes. `all_cards = false`
/// visits only the isomorphism-representative turn cards (what the solver
/// itself stores); `true` visits every dealable turn card.
fn walk(game: &mut PostFlopGame, path: &mut Vec<usize>, out: &mut Vec<u8>, c: &mut Counters, all_cards: bool) {
    if game.is_terminal_node() {
        return;
    }
    if game.is_chance_node() {
        if game.current_board().len() >= 4 {
            return; // river deal: not exported
        }
        let cards: Vec<usize> = if all_cards {
            let mask = game.possible_cards();
            (0..52).filter(|i| mask & (1u64 << i) != 0).collect()
        } else {
            game.available_actions()
                .iter()
                .map(|a| match a {
                    Action::Chance(card) => *card as usize,
                    _ => unreachable!(),
                })
                .collect()
        };
        c.turn_cards = c.turn_cards.max(cards.len() as u64);
        for card in cards {
            path.push(card);
            game.play(card);
            walk(game, path, out, c, all_cards);
            path.pop();
            game.apply_history(path);
        }
        return;
    }

    let player = game.current_player();
    let hands = game.private_cards(player).to_vec();
    let strategy = game.strategy();
    let n_actions = strategy.len() / hands.len();
    let mask = board_mask(game);
    if game.current_board().len() == 3 {
        c.flop_nodes += 1;
    } else {
        c.turn_nodes += 1;
    }

    // node record: path, player, #actions, #hands, then u8 per (action, combo)
    out.extend_from_slice(&(path.len() as u16).to_le_bytes());
    out.extend(path.iter().map(|&p| p as u8));
    out.push(player as u8);
    out.push(n_actions as u8);
    out.extend_from_slice(&(hands.len() as u16).to_le_bytes());
    for a in 0..n_actions {
        for (h, &(c1, c2)) in hands.iter().enumerate() {
            let blocked = mask & ((1u64 << c1) | (1u64 << c2)) != 0;
            let p = if blocked { 0.0 } else { strategy[a * hands.len() + h] };
            out.push((p.clamp(0.0, 1.0) * 255.0).round() as u8);
        }
    }
    c.cells += (n_actions * hands.len()) as u64;

    for a in 0..n_actions {
        path.push(a);
        game.play(a);
        walk(game, path, out, c, all_cards);
        path.pop();
        game.apply_history(path);
    }
}

fn zstd_size(data: &[u8], level: i32) -> usize {
    zstd::bulk::compress(data, level).expect("zstd").len()
}

/// Walks flop+turn nodes, quantizes strategies to u8 per (combo, action),
/// writes the raw blob to `dir` and reports raw / zstd sizes. Returns JSON.
pub fn export_flop_turn(game: &mut PostFlopGame, dir: &str, name: &str) -> String {
    std::fs::create_dir_all(dir).expect("create export dir");
    let mut json = Vec::new();
    for (label, all_cards) in [("canonical_turn_cards", false), ("all_turn_cards", true)] {
        let mut out = Vec::new();
        let mut c = Counters::default();
        game.back_to_root();
        walk(game, &mut Vec::new(), &mut out, &mut c, all_cards);
        game.back_to_root();
        let z3 = zstd_size(&out, 3);
        let z19 = zstd_size(&out, 19);
        let path = format!("{dir}/{name}.{label}.u8.bin");
        std::fs::File::create(&path).and_then(|mut f| f.write_all(&out)).expect("write export");
        println!(
            "export [{label}]: flop nodes {}, turn nodes {}, turn cards {}, (combo,action) cells {}, raw {} B, zstd-3 {} B, zstd-19 {} B -> {path}",
            c.flop_nodes, c.turn_nodes, c.turn_cards, c.cells, out.len(), z3, z19
        );
        json.push(format!(
            "\"{label}\":{{\"flop_nodes\":{},\"turn_nodes\":{},\"turn_cards\":{},\"cells\":{},\"raw\":{},\"zstd3\":{z3},\"zstd19\":{z19},\"path\":{path:?}}}",
            c.flop_nodes, c.turn_nodes, c.turn_cards, c.cells, out.len()
        ));
    }
    format!("{{{}}}", json.join(","))
}

/// Sizes of the library's own bincode save format, truncated to the turn
/// (river data dropped), with and without the built-in zstd compression.
pub fn library_save(game: &mut PostFlopGame, dir: &str, name: &str, save_full: bool) -> String {
    std::fs::create_dir_all(dir).expect("create save dir");
    let size = |p: &str| std::fs::metadata(p).map(|m| m.len()).unwrap_or(0);
    let full_target = game.target_memory_usage();
    let mut json = vec![format!("\"full_target_memory\":{full_target}")];
    if save_full {
        let p = format!("{dir}/{name}.full.zst19.bin");
        save_data_to_file(game, "full", &p, Some(19)).expect("save full");
        println!("library save [full tree, zstd-19]: {} B -> {p}", size(&p));
        json.push(format!("\"full_zstd19\":{}", size(&p)));
    }
    game.set_target_storage_mode(BoardState::Turn).expect("truncate to turn");
    let turn_target = game.target_memory_usage();
    let p_raw = format!("{dir}/{name}.turn.bin");
    let p_z3 = format!("{dir}/{name}.turn.zst3.bin");
    let p_z19 = format!("{dir}/{name}.turn.zst19.bin");
    save_data_to_file(game, "turn", &p_raw, None).expect("save");
    save_data_to_file(game, "turn", &p_z3, Some(3)).expect("save");
    save_data_to_file(game, "turn", &p_z19, Some(19)).expect("save");
    println!(
        "library save: full-tree target {} B; truncated to turn: target {} B, file {} B, zstd-3 {} B, zstd-19 {} B",
        full_target, turn_target, size(&p_raw), size(&p_z3), size(&p_z19)
    );
    json.push(format!(
        "\"turn_target_memory\":{turn_target},\"turn_file\":{},\"turn_zstd3\":{},\"turn_zstd19\":{}",
        size(&p_raw), size(&p_z3), size(&p_z19)
    ));
    game.set_target_storage_mode(BoardState::River).expect("restore");
    format!("{{{}}}", json.join(","))
}

/// Exact *shape* of the flop+turn export without solving: node counts, number
/// of (combo, action) cells and raw byte size, plus the size of the library's
/// turn-truncated storage. The strategy values are irrelevant here, so the
/// storage is allocated (zero pages, never touched for river nodes) but no
/// iteration is run; resident memory stays near the tree-build footprint.
pub fn shape(game: &mut PostFlopGame) -> String {
    let (mem_u, mem_c) = game.memory_usage();
    let misc = mem_c - (mem_u - mem_c);
    game.allocate_memory(true);
    let mut json = Vec::new();
    for (label, all_cards) in [("canonical_turn_cards", false), ("all_turn_cards", true)] {
        let mut out = Vec::new();
        let mut c = Counters::default();
        game.back_to_root();
        walk(game, &mut Vec::new(), &mut out, &mut c, all_cards);
        game.back_to_root();
        println!(
            "shape [{label}]: flop nodes {}, turn nodes {}, turn cards {}, (combo,action) cells {}, raw u8 export {} B",
            c.flop_nodes, c.turn_nodes, c.turn_cards, c.cells, out.len()
        );
        json.push(format!(
            "\"{label}\":{{\"flop_nodes\":{},\"turn_nodes\":{},\"turn_cards\":{},\"cells\":{},\"raw\":{}}}",
            c.flop_nodes, c.turn_nodes, c.turn_cards, c.cells, out.len()
        ));
    }
    game.set_target_storage_mode(BoardState::Turn).expect("truncate to turn");
    let turn_storage_16 = game.target_memory_usage() - misc;
    println!(
        "library turn-truncated storage (strategy + EV/regret + cfvalues): {} B at 16-bit, {} B at 32-bit (file size ~ this + <1% node overhead)",
        turn_storage_16, 2 * turn_storage_16
    );
    json.push(format!("\"turn_storage_16bit\":{turn_storage_16},\"turn_storage_32bit\":{}", 2 * turn_storage_16));
    format!("{{{}}}", json.join(","))
}
