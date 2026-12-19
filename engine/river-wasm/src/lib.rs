//! Single-threaded WASM entry points for live re-solves.
//!
//! Two flavours of the same one-shot function:
//! - [`solve_spot`]: ranges as postflop-solver range strings, board as "Qs8h3d5c2s".
//! - [`solve_spot_weights`]: ranges as 1326-element weight arrays (the
//!   `Range::from_raw_data` layout), board as card IDs (rank * 4 + suit, c/d/h/s = 0..3).
//!
//! The board may have 5 cards (river solve), 4 (turn, two streets) or 3 (flop).

use spot_core::postflop_solver::{holes_to_strings, Range};
use spot_core::*;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct SolveResult {
    inner: SpotSolution,
}

#[wasm_bindgen]
impl SolveResult {
    /// DCFR iterations run.
    #[wasm_bindgen(getter)]
    pub fn iterations(&self) -> u32 {
        self.inner.iterations
    }
    /// Exploitability in chips.
    #[wasm_bindgen(getter)]
    pub fn exploitability(&self) -> f32 {
        self.inner.exploitability
    }
    /// Exploitability as % of the starting pot.
    #[wasm_bindgen(getter, js_name = exploitabilityPctPot)]
    pub fn exploitability_pct_pot(&self) -> f32 {
        self.inner.exploitability_pct_pot
    }
    /// Player to act at the root: 0 = OOP, 1 = IP.
    #[wasm_bindgen(getter)]
    pub fn player(&self) -> u32 {
        self.inner.root.player as u32
    }
    /// Root actions, e.g. ["Check", "Bet 68", "AllIn 957"].
    #[wasm_bindgen(getter)]
    pub fn actions(&self) -> Vec<String> {
        self.inner.root.actions.clone()
    }
    /// Root player's hands as `card1 | card2 << 8`.
    #[wasm_bindgen(getter)]
    pub fn hands(&self) -> Vec<u16> {
        self.inner.root.hands.iter().map(|&(a, b)| a as u16 | (b as u16) << 8).collect()
    }
    /// Root player's hands as strings ("AsKs").
    #[wasm_bindgen(getter, js_name = handNames)]
    pub fn hand_names(&self) -> Vec<String> {
        holes_to_strings(&self.inner.root.hands).unwrap_or_default()
    }
    /// Root player's reach weights, one per hand.
    #[wasm_bindgen(getter)]
    pub fn weights(&self) -> Vec<f32> {
        self.inner.root.weights.clone()
    }
    /// `strategy[action * hands.length + hand]`.
    #[wasm_bindgen(getter)]
    pub fn strategy(&self) -> Vec<f32> {
        self.inner.root.strategy.clone()
    }
    /// Range-wide frequency of each root action.
    #[wasm_bindgen(getter)]
    pub fn frequencies(&self) -> Vec<f32> {
        self.inner.root.frequencies.clone()
    }
    /// Range-average EV in chips, [OOP, IP].
    #[wasm_bindgen(getter)]
    pub fn ev(&self) -> Vec<f32> {
        self.inner.ev.to_vec()
    }
    /// Range-average equity, [OOP, IP].
    #[wasm_bindgen(getter)]
    pub fn equity(&self) -> Vec<f32> {
        self.inner.equity.to_vec()
    }
    /// Number of private hands, [OOP, IP].
    #[wasm_bindgen(getter, js_name = numHands)]
    pub fn num_hands(&self) -> Vec<u32> {
        self.inner.num_hands.iter().map(|&n| n as u32).collect()
    }
    /// Library memory estimate in bytes for the mode that was used.
    #[wasm_bindgen(getter, js_name = memoryEstimate)]
    pub fn memory_estimate(&self) -> f64 {
        if self.inner.used_compression {
            self.inner.mem_compressed as f64
        } else {
            self.inner.mem_uncompressed as f64
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn run(
    ranges: [Range; 2],
    board: Vec<u8>,
    pot: i32,
    stack: i32,
    sizes: BetSizes,
    target_pct_pot: f32,
    max_iterations: u32,
    compress: bool,
) -> Result<SolveResult, JsError> {
    let spot = Spot {
        ranges,
        board,
        pot,
        stack,
        sizes,
        add_allin_threshold: ADD_ALLIN_THRESHOLD,
        force_allin_threshold: FORCE_ALLIN_THRESHOLD,
        merging_threshold: MERGING_THRESHOLD,
    };
    let inner = spot_core::solve_spot(&spot, target_pct_pot, max_iterations, compress)
        .map_err(|e| JsError::new(&e))?;
    Ok(SolveResult { inner })
}

/// Solves a spot given as strings. Bet sizes use postflop-solver syntax
/// ("33%, 75%", "3x", "a", "e"); streets before the board's street are ignored
/// and may be "". `target_pct_pot` is the exploitability target in % of the pot.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn solve_spot(
    oop_range: &str,
    ip_range: &str,
    board: &str,
    pot: i32,
    stack: i32,
    flop_bet: &str,
    flop_raise: &str,
    turn_bet: &str,
    turn_raise: &str,
    river_bet: &str,
    river_raise: &str,
    target_pct_pot: f32,
    max_iterations: u32,
    compress: bool,
) -> Result<SolveResult, JsError> {
    let oop: Range = oop_range.parse().map_err(|e: String| JsError::new(&e))?;
    let ip: Range = ip_range.parse().map_err(|e: String| JsError::new(&e))?;
    let board = parse_board(board).map_err(|e| JsError::new(&e))?;
    let sizes = BetSizes::new(flop_bet, flop_raise, turn_bet, turn_raise, river_bet, river_raise);
    run([oop, ip], board, pot, stack, sizes, target_pct_pot, max_iterations, compress)
}

/// Same as [`solve_spot`], but ranges are 1326-element weight arrays and the
/// board is an array of 3-5 card IDs.
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn solve_spot_weights(
    oop_weights: &[f32],
    ip_weights: &[f32],
    board: &[u8],
    pot: i32,
    stack: i32,
    flop_bet: &str,
    flop_raise: &str,
    turn_bet: &str,
    turn_raise: &str,
    river_bet: &str,
    river_raise: &str,
    target_pct_pot: f32,
    max_iterations: u32,
    compress: bool,
) -> Result<SolveResult, JsError> {
    let oop = Range::from_raw_data(oop_weights).map_err(|e| JsError::new(&e))?;
    let ip = Range::from_raw_data(ip_weights).map_err(|e| JsError::new(&e))?;
    if !(3..=5).contains(&board.len()) || board.iter().any(|&c| c >= 52) {
        return Err(JsError::new("board must be 3-5 card IDs in 0..52"));
    }
    let sizes = BetSizes::new(flop_bet, flop_raise, turn_bet, turn_raise, river_bet, river_raise);
    run([oop, ip], board.to_vec(), pot, stack, sizes, target_pct_pot, max_iterations, compress)
}

/// Converts a range string into the 1326-element weight array accepted by
/// [`solve_spot_weights`] (handy for tests and for building ranges in JS).
#[wasm_bindgen]
pub fn range_to_weights(range: &str) -> Result<Vec<f32>, JsError> {
    let r: Range = range.parse().map_err(|e: String| JsError::new(&e))?;
    Ok(r.raw_data().to_vec())
}

// ---------- Live river re-solves for the site ----------

use spot_core::postflop_solver::{
    compute_exploitability, finalize, solve_step, Action, PostFlopGame,
};

/// A river or turn subgame solved a few iterations at a time, so a Web Worker can report progress
/// between calls. After solving, [`RiverSolver::tree`] holds every decision. A turn subgame's tree
/// stops at each river deal (tag 2), like the library format: rivers are re-solved one at a time.
#[wasm_bindgen]
pub struct RiverSolver {
    game: PostFlopGame,
    pot: i32,
    iterations: u32,
    exploitability: f32,
    target: f32,
    finished: bool,
}

/// Tree layout written by [`RiverSolver::tree`] (little-endian), depth-first:
/// - decision: `0`, player u8, k u8, k × (kind u8, amount u32), then for the acting player's
///   `n` hands: strategy `k × n` f32 (action-major), action EVs `k × n` f32 (chips; folding is 0),
///   equity `n` f32; followed by the `k` children in action order.
/// - river deal: `2` (turn subgames only; nothing follows, the river is solved separately).
/// - terminal: `3` (a fold or a showdown; the reader knows which from the last action).
/// Action kinds are those of the library format: 0 fold, 1 check, 2 call, 3 bet, 4 raise, 5 all-in;
/// amounts are the acting player's total on the river after the action.
const TAG_DECISION: u8 = 0;
const TAG_RIVER_DEAL: u8 = 2;
const TAG_TERMINAL: u8 = 3;
/// Largest tree the browser solver will allocate (1.5 GB).
const MAX_TREE_BYTES: u64 = 1_500_000_000;
/// Larger turn trees are stored in 16 bits.
const MAX_32BIT_TREE_BYTES: u64 = 500_000_000;

fn action_code(a: &Action) -> (u8, u32) {
    match *a {
        Action::Fold => (0, 0),
        Action::Check => (1, 0),
        Action::Call => (2, 0),
        Action::Bet(x) => (3, x as u32),
        Action::Raise(x) => (4, x as u32),
        Action::AllIn(x) => (5, x as u32),
        Action::None | Action::Chance(_) => (255, 0),
    }
}

fn push_f32s(out: &mut Vec<u8>, xs: &[f32]) {
    for x in xs {
        out.extend_from_slice(&x.to_le_bytes());
    }
}

fn walk_river(game: &mut PostFlopGame, path: &mut Vec<usize>, out: &mut Vec<u8>) {
    if game.is_chance_node() {
        out.push(TAG_RIVER_DEAL);
        return;
    }
    if game.is_terminal_node() {
        out.push(TAG_TERMINAL);
        return;
    }
    game.cache_normalized_weights();
    let player = game.current_player();
    let actions = game.available_actions();
    let n = game.private_cards(player).len();
    out.push(TAG_DECISION);
    out.push(player as u8);
    out.push(actions.len() as u8);
    for a in &actions {
        let (kind, amount) = action_code(a);
        out.push(kind);
        out.extend_from_slice(&amount.to_le_bytes());
    }
    push_f32s(out, &game.strategy());
    let detail = game.expected_values_detail(player);
    debug_assert_eq!(detail.len(), actions.len() * n);
    push_f32s(out, &detail);
    push_f32s(out, &game.equity(player));
    for a in 0..actions.len() {
        path.push(a);
        game.play(a);
        walk_river(game, path, out);
        path.pop();
        game.apply_history(path);
    }
}

#[wasm_bindgen]
impl RiverSolver {
    /// Builds the subgame. Weights are 1326-element arrays (`Range::from_raw_data` layout), the
    /// board is 5 card IDs (river) or 4 (turn, then the river), pot and stack are chips at the
    /// start of that street. Turn sizes are ignored for a river board.
    #[wasm_bindgen(constructor)]
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        oop_weights: &[f32],
        ip_weights: &[f32],
        board: &[u8],
        pot: i32,
        stack: i32,
        turn_bet: &str,
        turn_raise: &str,
        river_bet: &str,
        river_raise: &str,
        add_allin_threshold: f64,
        force_allin_threshold: f64,
        merging_threshold: f64,
        target_pct_pot: f32,
    ) -> Result<RiverSolver, JsError> {
        if !(4..=5).contains(&board.len()) || board.iter().any(|&c| c >= 52) {
            return Err(JsError::new("the board must be 4 or 5 card IDs in 0..52"));
        }
        let oop = Range::from_raw_data(oop_weights).map_err(|e| JsError::new(&e))?;
        let ip = Range::from_raw_data(ip_weights).map_err(|e| JsError::new(&e))?;
        let spot = Spot {
            ranges: [oop, ip],
            board: board.to_vec(),
            pot,
            stack,
            sizes: BetSizes::new("", "", turn_bet, turn_raise, river_bet, river_raise),
            add_allin_threshold,
            force_allin_threshold,
            merging_threshold,
        };
        let mut game = spot.build().map_err(|e| JsError::new(&e))?;
        if game.private_cards(0).is_empty() || game.private_cards(1).is_empty() {
            return Err(JsError::new("a player has no hands left on this board"));
        }
        // Turn subgames are ~50x larger than a river. Most still fit in 32-bit storage (about
        // 40 MB with one or two turn sizes), which solves about a third faster than 16-bit; larger
        // ones use 16-bit storage, which halves their memory. WebAssembly has at most 4 GB and
        // browsers often give less, so refuse very large trees with a message the site can show,
        // rather than crashing the worker.
        let (mem32, mem16) = game.memory_usage();
        let compress = board.len() == 4 && mem32 > MAX_32BIT_TREE_BYTES;
        let need = if compress { mem16 } else { mem32 };
        if need > MAX_TREE_BYTES {
            return Err(JsError::new(&format!("too-big:{need}")));
        }
        game.allocate_memory(compress);
        let exploitability = compute_exploitability(&game);
        Ok(RiverSolver {
            game,
            pot,
            iterations: 0,
            exploitability,
            target: pot as f32 * target_pct_pot / 100.0,
            finished: false,
        })
    }

    /// Runs up to `count` more iterations (stopping early at the target) and returns the
    /// exploitability as % of the pot.
    pub fn step(&mut self, count: u32) -> f32 {
        if !self.finished {
            let mut done = 0;
            while done < count && self.exploitability > self.target {
                solve_step(&self.game, self.iterations);
                self.iterations += 1;
                done += 1;
            }
            self.exploitability = compute_exploitability(&self.game);
        }
        self.exploitability_pct_pot()
    }

    /// True once the exploitability is at or below the target.
    #[wasm_bindgen(getter)]
    pub fn converged(&self) -> bool {
        self.exploitability <= self.target
    }

    #[wasm_bindgen(getter)]
    pub fn iterations(&self) -> u32 {
        self.iterations
    }

    #[wasm_bindgen(getter, js_name = exploitabilityPctPot)]
    pub fn exploitability_pct_pot(&self) -> f32 {
        100.0 * self.exploitability / self.pot as f32
    }

    /// Solver memory in bytes.
    #[wasm_bindgen(getter, js_name = memoryBytes)]
    pub fn memory_bytes(&self) -> f64 {
        self.game.memory_usage().0 as f64
    }

    /// A player's private hands as `card1 | card2 << 8` (lower card first).
    pub fn hands(&self, player: usize) -> Vec<u16> {
        self.game.private_cards(player).iter().map(|&(a, b)| a as u16 | (b as u16) << 8).collect()
    }

    /// Finalizes the strategy and returns the whole river tree (layout above).
    pub fn tree(&mut self) -> Vec<u8> {
        if !self.finished {
            finalize(&mut self.game);
            self.finished = true;
        }
        let mut out = Vec::new();
        self.game.back_to_root();
        walk_river(&mut self.game, &mut Vec::new(), &mut out);
        self.game.back_to_root();
        out
    }
}
