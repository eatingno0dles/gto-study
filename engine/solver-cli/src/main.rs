//! Native benchmark / export / cross-check driver around postflop-solver.
//!
//!   solver-cli ranges
//!   solver-cli bench --flop Qs8h3d --tree lean [--compress auto|on|off] [--max-iter 1000]
//!                    [--limit-gb 4.5] [--estimate-only] [--shape-only] [--export DIR] [--save DIR]
//!   solver-cli spot  --oop R --ip R --board B --pot N --stack N [--turn-bet ..] ...
//!   solver-cli combos --range R --board B
//!   solver-cli solve --spot FILE --flop Qs8h3d [--tree lean] [--target-pct 0.3] [--max-iter 1000]
//!                    [--limit-gb 13] [--ev-unit 0.2] --out DIR   (postflop library: engine/postflop/FORMAT.md)

mod export;
mod library;

use postflop_solver::*;
use spot_core::*;
use std::collections::HashMap;
use std::time::Instant;

const RANGES_FILE: &str = include_str!("../../spots/srp_btn_vs_bb.ranges");

/// 1bb = 10 chips. BTN 2.5x open, BB call, SB folds: pot 5.5bb, 97.5bb behind.
const SRP_POT: i32 = 55;
const SRP_STACK: i32 = 975;

fn tree_sizes(name: &str) -> BetSizes {
    match name {
        // flop 33%/75%, turn 66%, river 75%, raise 3x; all-in comes from the
        // add-allin / force-allin thresholds.
        "lean" => BetSizes::new("33%, 75%", "3x", "66%", "3x", "75%", "3x"),
        // two bet sizes on every street, one raise size.
        "medium" => BetSizes::new("33%, 75%", "3x", "50%, 100%", "3x", "50%, 100%", "3x"),
        // Requested solves: "custom:FLOP BET/FLOP RAISE/TURN BET/TURN RAISE/RIVER BET/RIVER RAISE",
        // each in postflop-solver syntax, e.g. "custom:33%, 75%/3x/66%/3x/75%/3x".
        other if other.starts_with("custom:") => {
            let p: Vec<&str> = other["custom:".len()..].split('/').collect();
            if p.len() != 6 {
                die(&format!("custom tree needs six '/'-separated size lists, got {other:?}"));
            }
            BetSizes::new(p[0], p[1], p[2], p[3], p[4], p[5])
        }
        other => die(&format!("unknown tree {other:?} (lean|medium|custom:...)")),
    }
}

fn die(msg: &str) -> ! {
    eprintln!("error: {msg}");
    std::process::exit(2)
}

fn parse_kv(text: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let (k, v) = line.split_once('=').unwrap_or_else(|| die("bad line in spot file"));
        map.insert(k.trim().to_string(), v.trim().to_string());
    }
    map
}

fn parse_ranges_file(text: &str) -> [Range; 2] {
    let mut map = HashMap::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let (k, v) = line.split_once('=').unwrap_or_else(|| die("bad line in ranges file"));
        map.insert(k.trim().to_string(), v.trim().to_string());
    }
    let get = |k: &str| -> Range {
        map.get(k)
            .unwrap_or_else(|| die(&format!("ranges file has no `{k}`")))
            .parse()
            .unwrap_or_else(|e: String| die(&e))
    };
    [get("oop"), get("ip")]
}

struct Args(HashMap<String, String>);

impl Args {
    fn parse(args: &[String]) -> Self {
        let mut map = HashMap::new();
        let mut i = 0;
        while i < args.len() {
            let key = args[i].strip_prefix("--").unwrap_or_else(|| die(&format!("unexpected argument {:?}", args[i])));
            if i + 1 < args.len() && !args[i + 1].starts_with("--") {
                map.insert(key.to_string(), args[i + 1].clone());
                i += 2;
            } else {
                map.insert(key.to_string(), "true".to_string());
                i += 1;
            }
        }
        Self(map)
    }
    fn get(&self, k: &str) -> Option<&str> {
        self.0.get(k).map(|s| s.as_str())
    }
    fn req(&self, k: &str) -> &str {
        self.get(k).unwrap_or_else(|| die(&format!("missing --{k}")))
    }
    fn num<T: std::str::FromStr>(&self, k: &str, default: T) -> T {
        match self.get(k) {
            Some(v) => v.parse().unwrap_or_else(|_| die(&format!("bad value for --{k}"))),
            None => default,
        }
    }
    fn flag(&self, k: &str) -> bool {
        self.get(k).is_some()
    }
}

const GB: f64 = 1024.0 * 1024.0 * 1024.0;

fn json_f32s(v: &[f32]) -> String {
    let items: Vec<String> = v.iter().map(|x| format!("{x:.6}")).collect();
    format!("[{}]", items.join(","))
}

fn json_strs(v: &[String]) -> String {
    let items: Vec<String> = v.iter().map(|x| format!("{x:?}")).collect();
    format!("[{}]", items.join(","))
}

fn print_freqs(label: &str, s: &NodeStrategy) {
    let parts: Vec<String> = s
        .actions
        .iter()
        .zip(&s.frequencies)
        .map(|(a, f)| format!("{a} {:.1}%", 100.0 * f))
        .collect();
    println!("{label}: {}", parts.join(" | "));
}

fn cmd_ranges() {
    let ranges = parse_ranges_file(RANGES_FILE);
    for (name, r) in ["oop (BB defend)", "ip (BTN open)"].iter().zip(&ranges) {
        let combos: f32 = r.raw_data().iter().sum();
        println!("{name}: {combos:.0} combos = {:.1}% of 1326", 100.0 * combos / 1326.0);
        println!("  {}", r.to_string());
    }
}

fn cmd_combos(a: &Args) {
    let range: Range = a.req("range").parse().unwrap_or_else(|e: String| die(&e));
    let board = parse_board(a.req("board")).unwrap_or_else(|e| die(&e));
    let (n, w) = combos_on_board(&range, &board);
    println!("{n} hands, {w:.1} weighted combos on {}", board_to_string(&board));
}

fn cmd_bench(a: &Args) {
    // 3 cards = full flop solve; 4 cards = turn-start solve with the same ranges/tree
    let flop = a.req("flop");
    let tree_name = a.get("tree").unwrap_or("lean");
    let compress_arg = a.get("compress").unwrap_or("auto");
    let max_iter: u32 = a.num("max-iter", 1000);
    let limit_gb: f64 = a.num("limit-gb", 4.5);
    let pot: i32 = a.num("pot", SRP_POT);
    let stack: i32 = a.num("stack", SRP_STACK);

    let spot = Spot {
        ranges: parse_ranges_file(RANGES_FILE),
        board: parse_board(flop).unwrap_or_else(|e| die(&e)),
        pot,
        stack,
        sizes: tree_sizes(tree_name),
        add_allin_threshold: ADD_ALLIN_THRESHOLD,
        force_allin_threshold: FORCE_ALLIN_THRESHOLD,
        merging_threshold: MERGING_THRESHOLD,
    };

    println!("== bench flop={flop} tree={tree_name} pot={pot} stack={stack} threads={}", rayon::current_num_threads());
    let t0 = Instant::now();
    let mut tree = spot.action_tree().unwrap_or_else(|e| die(&e));
    let initial_state = if spot.board.len() == 4 { BoardState::Turn } else { BoardState::Flop };
    let stats = tree_stats(&mut tree, initial_state);
    let mut game = spot.build().unwrap_or_else(|e| die(&e));
    let build_s = t0.elapsed().as_secs_f64();
    let hands = [game.private_cards(0).len(), game.private_cards(1).len()];
    let (mem_u, mem_c) = game.memory_usage();
    // every storage element costs 4 bytes uncompressed and 2 bytes compressed
    let elements = (mem_u - mem_c) / 2;

    println!(
        "action tree: decision nodes flop/turn/river = {}/{}/{}, terminals = {}/{}/{}, lines to turn = {}, lines to river = {}",
        stats.decision_nodes[0], stats.decision_nodes[1], stats.decision_nodes[2],
        stats.terminal_nodes[0], stats.terminal_nodes[1], stats.terminal_nodes[2],
        stats.chance_nodes[0], stats.chance_nodes[1],
    );
    println!("private hands: oop={} ip={}", hands[0], hands[1]);
    println!("tree build time: {build_s:.2}s");
    println!("memory estimate (library): uncompressed 32-bit = {:.3} GB, compressed 16-bit = {:.3} GB, storage elements = {}", mem_u as f64 / GB, mem_c as f64 / GB, elements);

    let limit = (limit_gb * GB) as u64;
    let mode: Option<bool> = match compress_arg {
        "off" => (mem_u <= limit).then_some(false),
        "on" => (mem_c <= limit).then_some(true),
        "auto" => {
            if mem_u <= limit {
                Some(false)
            } else if mem_c <= limit {
                Some(true)
            } else {
                None
            }
        }
        _ => die("--compress must be auto|on|off"),
    };

    let head = format!(
        "\"flop\":{flop:?},\"tree\":{tree_name:?},\"pot\":{pot},\"stack\":{stack},\"threads\":{},\"hands\":[{},{}],\"decision_nodes\":[{},{},{}],\"mem_uncompressed\":{mem_u},\"mem_compressed\":{mem_c},\"storage_elements\":{elements},\"build_s\":{build_s:.3}",
        rayon::current_num_threads(), hands[0], hands[1],
        stats.decision_nodes[0], stats.decision_nodes[1], stats.decision_nodes[2],
    );

    let mode = if a.flag("shape-only") { Some(true) } else { mode };
    let Some(compress) = mode else {
        println!("SKIPPED: estimate for requested mode ({compress_arg}) exceeds the {limit_gb} GB limit");
        println!("RESULT {{{head},\"skipped\":true}}");
        return;
    };
    if a.flag("estimate-only") {
        println!("RESULT {{{head},\"estimate_only\":true}}");
        return;
    }
    if a.flag("shape-only") {
        let r = export::shape(&mut game);
        println!("RESULT {{{head},\"shape\":{r}}}");
        return;
    }

    println!("mode: {}", if compress { "compressed (16-bit)" } else { "uncompressed (32-bit)" });
    let t_alloc = Instant::now();
    game.allocate_memory(compress);
    let alloc_s = t_alloc.elapsed().as_secs_f64();

    let targets = [0.5f32, 0.3f32]; // % of pot
    let mut hit: [Option<(u32, f64, f32)>; 2] = [None, None];
    let t_solve = Instant::now();
    let final_cp = solve_with_progress(
        &mut game,
        max_iter,
        pot as f32 * targets[1] / 100.0,
        10,
        |cp| {
            let el = t_solve.elapsed().as_secs_f64();
            let pct = 100.0 * cp.exploitability / pot as f32;
            println!("  iter {:4}  exploitability {:.4} chips = {:.3}% pot  t={:.1}s", cp.iteration, cp.exploitability, pct, el);
            for (i, &tg) in targets.iter().enumerate() {
                if hit[i].is_none() && pct <= tg {
                    hit[i] = Some((cp.iteration, el, pct));
                }
            }
            true
        },
    );
    let solve_s = t_solve.elapsed().as_secs_f64(); // includes finalize()
    let final_pct = 100.0 * final_cp.exploitability / pot as f32;

    for (i, &tg) in targets.iter().enumerate() {
        match hit[i] {
            Some((it, s, pct)) => println!("reached <= {tg}% pot: {it} iterations, {s:.1}s wall (exploitability {pct:.3}%)"),
            None => println!("did NOT reach {tg}% pot within {max_iter} iterations"),
        }
    }
    println!("alloc {alloc_s:.2}s, solve+finalize {solve_s:.1}s, final exploitability {final_pct:.3}% pot after {} iterations", final_cp.iteration);

    // sanity check: root strategies
    game.back_to_root();
    let oop_root = node_strategy(&mut game);
    print_freqs("root OOP (BB) strategy", &oop_root);
    let mut ev = [0.0f32; 2];
    let mut eq = [0.0f32; 2];
    for p in 0..2 {
        ev[p] = compute_average(&game.expected_values(p), game.normalized_weights(p));
        eq[p] = compute_average(&game.equity(p), game.normalized_weights(p));
    }
    println!("EV oop/ip = {:.2}/{:.2} chips (sum {:.2}, pot {pot}); equity oop/ip = {:.1}%/{:.1}%", ev[0], ev[1], ev[0] + ev[1], 100.0 * eq[0], 100.0 * eq[1]);
    game.play(0); // OOP checks
    let ip_vs_check = node_strategy(&mut game);
    print_freqs("IP (BTN) strategy after OOP check", &ip_vs_check);
    game.back_to_root();

    let fmt_hit = |h: Option<(u32, f64, f32)>| match h {
        Some((it, s, pct)) => format!("{{\"iterations\":{it},\"wall_s\":{s:.2},\"pct\":{pct:.4}}}"),
        None => "null".to_string(),
    };
    let mut extra = String::new();

    if let Some(dir) = a.get("export") {
        let r = export::export_flop_turn(&mut game, dir, &format!("{flop}_{tree_name}"));
        extra.push_str(&format!(",\"export\":{r}"));
    }
    if let Some(dir) = a.get("save") {
        let r = export::library_save(&mut game, dir, &format!("{flop}_{tree_name}"), a.flag("save-full"));
        extra.push_str(&format!(",\"library_save\":{r}"));
    }

    println!(
        "RESULT {{{head},\"compressed\":{compress},\"alloc_s\":{alloc_s:.3},\"solve_s\":{solve_s:.2},\"final_iterations\":{},\"final_pct\":{final_pct:.4},\"hit_0_5\":{},\"hit_0_3\":{},\"oop_root\":{{\"actions\":{},\"freq\":{}}},\"ip_vs_check\":{{\"actions\":{},\"freq\":{}}},\"ev\":{},\"equity\":{}{extra}}}",
        final_cp.iteration, fmt_hit(hit[0]), fmt_hit(hit[1]),
        json_strs(&oop_root.actions), json_f32s(&oop_root.frequencies),
        json_strs(&ip_vs_check.actions), json_f32s(&ip_vs_check.frequencies),
        json_f32s(&ev), json_f32s(&eq),
    );
}

/// One-shot solve of an arbitrary spot; prints the same JSON shape as the
/// Node runner for the WASM module (used for the native-vs-WASM cross-check).
fn cmd_spot(a: &Args) {
    let parse_range = |k: &str| -> Range { a.req(k).parse().unwrap_or_else(|e: String| die(&e)) };
    let spot = Spot {
        ranges: [parse_range("oop"), parse_range("ip")],
        board: parse_board(a.req("board")).unwrap_or_else(|e| die(&e)),
        pot: a.num("pot", 0),
        stack: a.num("stack", 0),
        sizes: BetSizes::new(
            a.get("flop-bet").unwrap_or(""),
            a.get("flop-raise").unwrap_or(""),
            a.get("turn-bet").unwrap_or(""),
            a.get("turn-raise").unwrap_or(""),
            a.get("river-bet").unwrap_or(""),
            a.get("river-raise").unwrap_or(""),
        ),
        add_allin_threshold: a.num("add-allin", ADD_ALLIN_THRESHOLD),
        force_allin_threshold: a.num("force-allin", FORCE_ALLIN_THRESHOLD),
        merging_threshold: a.num("merging", MERGING_THRESHOLD),
    };
    let target_pct: f32 = a.num("target-pct", 0.3);
    let max_iter: u32 = a.num("max-iter", 1000);
    let t = Instant::now();
    let sol = solve_spot(&spot, target_pct, max_iter, a.flag("compress")).unwrap_or_else(|e| die(&e));
    let ms = t.elapsed().as_secs_f64() * 1000.0;
    let hands: Vec<String> = holes_to_strings(&sol.root.hands).unwrap();
    println!(
        "{{\"engine\":\"native\",\"threads\":{},\"ms\":{ms:.2},\"iterations\":{},\"exploitability\":{:.6},\"exploitability_pct_pot\":{:.5},\"mem_uncompressed\":{},\"mem_compressed\":{},\"num_hands\":[{},{}],\"player\":{},\"actions\":{},\"frequencies\":{},\"ev\":{},\"equity\":{},\"hands\":{},\"strategy\":{}}}",
        rayon::current_num_threads(), sol.iterations, sol.exploitability, sol.exploitability_pct_pot,
        sol.mem_uncompressed, sol.mem_compressed, sol.num_hands[0], sol.num_hands[1], sol.root.player,
        json_strs(&sol.root.actions), json_f32s(&sol.root.frequencies), json_f32s(&sol.ev), json_f32s(&sol.equity),
        json_strs(&hands), json_f32s(&sol.root.strategy),
    );
}

/// Solves one flop of a library spot and writes `<out>/<flop>.bin.zst` (engine/postflop/FORMAT.md),
/// the EV sidecar `<out>/ev/<flop>/*.zst` (unless `--ev-unit 0`) and `<out>/<flop>.json` (the solve
/// record). The spot file holds `oop`, `ip`, `pot`, `stack` (chips, 1bb = 10) as `key = value` lines.
fn cmd_solve(a: &Args) {
    let spot_text = std::fs::read_to_string(a.req("spot")).unwrap_or_else(|e| die(&format!("spot file: {e}")));
    let kv = parse_kv(&spot_text);
    let get = |k: &str| kv.get(k).unwrap_or_else(|| die(&format!("spot file has no `{k}`"))).clone();
    let range = |k: &str| -> Range { get(k).parse().unwrap_or_else(|e: String| die(&format!("{k} range: {e}"))) };
    let pot: i32 = get("pot").parse().unwrap_or_else(|_| die("bad pot"));
    let stack: i32 = get("stack").parse().unwrap_or_else(|_| die("bad stack"));
    let flop = a.req("flop");
    let tree_name = a.get("tree").unwrap_or("lean");
    let target_pct: f32 = a.num("target-pct", 0.3);
    let max_iter: u32 = a.num("max-iter", 1000);
    let limit_gb: f64 = a.num("limit-gb", 13.0);
    let ev_unit: f32 = a.num("ev-unit", 0.2);
    if !(ev_unit == 0.0 || (0.01..=1.0).contains(&ev_unit)) {
        die("--ev-unit must be 0 (no EV sidecar) or between 0.01 and 1 chip");
    }
    let out_dir = a.req("out");
    let sizes = tree_sizes(tree_name);
    let spot = Spot {
        ranges: [range("oop"), range("ip")],
        board: parse_board(flop).unwrap_or_else(|e| die(&e)),
        pot,
        stack,
        sizes: sizes.clone(),
        add_allin_threshold: ADD_ALLIN_THRESHOLD,
        force_allin_threshold: FORCE_ALLIN_THRESHOLD,
        merging_threshold: MERGING_THRESHOLD,
    };
    if spot.board.len() != 3 {
        die("--flop must be three cards");
    }

    let t0 = Instant::now();
    let mut game = spot.build().unwrap_or_else(|e| die(&e));
    let build_s = t0.elapsed().as_secs_f64();
    let (mem_u, mem_c) = game.memory_usage();
    let limit = (limit_gb * GB) as u64;
    let compress = if mem_u <= limit {
        false
    } else if mem_c <= limit {
        true
    } else {
        die(&format!("memory estimate {:.2} GB (16-bit) exceeds the {limit_gb} GB limit", mem_c as f64 / GB))
    };
    let hands = [game.private_cards(0).len(), game.private_cards(1).len()];
    println!(
        "== solve flop={flop} tree={tree_name} pot={pot} stack={stack} hands={}/{} threads={} estimate {:.2} GB ({})",
        hands[0], hands[1], rayon::current_num_threads(),
        (if compress { mem_c } else { mem_u }) as f64 / GB,
        if compress { "16-bit" } else { "32-bit" },
    );
    game.allocate_memory(compress);

    let t_solve = Instant::now();
    let last = solve_with_progress(&mut game, max_iter, pot as f32 * target_pct / 100.0, 10, |cp| {
        println!(
            "  iter {:4}  exploitability {:.3}% pot  t={:.0}s",
            cp.iteration, 100.0 * cp.exploitability / pot as f32, t_solve.elapsed().as_secs_f64()
        );
        true
    });
    let solve_s = t_solve.elapsed().as_secs_f64();
    let pct = 100.0 * last.exploitability / pot as f32;

    game.back_to_root();
    game.cache_normalized_weights();
    let mut ev = [0.0f32; 2];
    let mut eq = [0.0f32; 2];
    for p in 0..2 {
        ev[p] = compute_average(&game.expected_values(p), game.normalized_weights(p));
        eq[p] = compute_average(&game.equity(p), game.normalized_weights(p));
    }
    let root = node_strategy(&mut game);

    let t_export = Instant::now();
    let file = format!("{flop}.bin.zst");
    let ev_dir = format!("{out_dir}/ev/{flop}");
    let ev_out = (ev_unit > 0.0).then_some((ev_unit, ev_dir.as_str()));
    let st = library::write(&mut game, pot, stack, &format!("{out_dir}/{file}"), 19, ev_out);
    let export_s = t_export.elapsed().as_secs_f64();
    let ev_json = match &st.ev {
        Some(e) => {
            // A wrong suit mapping or EV offset shows up as a gross difference; f32 rounding does not.
            if e.max_diff > 0.05 {
                die(&format!("EV sidecar disagrees with the solver by {:.4} chips", e.max_diff));
            }
            format!(
                ",\"evBytes\":{},\"evUnit\":{},\"evRawBytes\":{},\"evChunks\":{},\"evDefinedCells\":{},\"evCheckedCells\":{},\"evCheckMaxDiff\":{:.5}",
                e.bytes, e.unit, e.raw_bytes, e.chunks, e.defined, e.checked, e.max_diff
            )
        }
        None => String::new(),
    };

    let record = format!(
        "{{\"flop\":{flop:?},\"file\":{file:?},\"format\":{},\"tree\":{tree_name:?},\"sizes\":{{\"flop\":[{:?},{:?}],\"turn\":[{:?},{:?}],\"river\":[{:?},{:?}]}},\"addAllinThreshold\":{ADD_ALLIN_THRESHOLD},\"forceAllinThreshold\":{FORCE_ALLIN_THRESHOLD},\"mergingThreshold\":{MERGING_THRESHOLD},\"pot\":{pot},\"stack\":{stack},\"hands\":[{},{}],\"threads\":{},\"compressed\":{compress},\"memEstimateBytes\":{},\"buildS\":{build_s:.2},\"solveS\":{solve_s:.1},\"exportS\":{export_s:.1},\"iterations\":{},\"targetPctPot\":{target_pct},\"exploitabilityPctPot\":{pct:.4},\"reachedTarget\":{},\"ev\":[{:.4},{:.4}],\"equity\":[{:.5},{:.5}],\"root\":{{\"player\":{},\"actions\":{},\"frequencies\":{}}},\"export\":{{\"flopNodes\":{},\"turnNodes\":{},\"turnChanceNodes\":{},\"riverCuts\":{},\"terminals\":{},\"cells\":{},\"rawBytes\":{},\"bytes\":{}}}{ev_json}}}",
        library::VERSION,
        sizes.flop_bet, sizes.flop_raise, sizes.turn_bet, sizes.turn_raise, sizes.river_bet, sizes.river_raise,
        hands[0], hands[1], rayon::current_num_threads(),
        if compress { mem_c } else { mem_u },
        last.iteration, pct <= target_pct,
        ev[0], ev[1], eq[0], eq[1],
        root.player, json_strs(&root.actions), json_f32s(&root.frequencies),
        st.flop_nodes, st.turn_nodes, st.turn_chance_nodes, st.river_cuts, st.terminals, st.cells, st.raw_bytes, st.zstd_bytes,
    );
    std::fs::write(format!("{out_dir}/{flop}.json"), format!("{record}\n")).expect("write record");
    println!(
        "done: {} iterations, exploitability {pct:.3}% pot, solve {solve_s:.0}s, export {export_s:.0}s, {:.2} MB ({} flop + {} turn nodes){}",
        last.iteration, st.zstd_bytes as f64 / 1e6, st.flop_nodes, st.turn_nodes,
        st.ev.as_ref().map_or(String::new(), |e| format!(", EV sidecar {:.2} MB in {} chunks (max diff vs solver {:.4} chips)", e.bytes as f64 / 1e6, e.chunks, e.max_diff)),
    );
    println!("RESULT {record}");
}

fn main() {
    let argv: Vec<String> = std::env::args().collect();
    if argv.len() < 2 {
        die("usage: solver-cli <ranges|bench|spot|combos|solve> [--options]");
    }
    let args = Args::parse(&argv[2..]);
    if let Some(n) = args.get("threads") {
        rayon::ThreadPoolBuilder::new()
            .num_threads(n.parse().unwrap_or_else(|_| die("bad --threads")))
            .build_global()
            .unwrap();
    }
    match argv[1].as_str() {
        "ranges" => cmd_ranges(),
        "combos" => cmd_combos(&args),
        "bench" => cmd_bench(&args),
        "spot" => cmd_spot(&args),
        "solve" => cmd_solve(&args),
        other => die(&format!("unknown command {other:?}")),
    }
}
