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
