//! Shared spot description + solve loop used by both `solver-cli` (native,
//! rayon) and `river-wasm` (single-threaded WebAssembly).

pub use postflop_solver;
use postflop_solver::*;

/// Bet/raise size strings in postflop-solver syntax ("33%, 75%", "3x", "a", "e", ...).
/// The same sizes are used for both players.
#[derive(Clone, Debug)]
pub struct BetSizes {
    pub flop_bet: String,
    pub flop_raise: String,
    pub turn_bet: String,
    pub turn_raise: String,
    pub river_bet: String,
    pub river_raise: String,
}

impl BetSizes {
    pub fn new(fb: &str, fr: &str, tb: &str, tr: &str, rb: &str, rr: &str) -> Self {
        Self {
            flop_bet: fb.into(),
            flop_raise: fr.into(),
            turn_bet: tb.into(),
            turn_raise: tr.into(),
            river_bet: rb.into(),
            river_raise: rr.into(),
        }
    }
}

#[derive(Clone, Debug)]
pub struct Spot {
    /// OOP / IP ranges.
    pub ranges: [Range; 2],
    /// 3, 4 or 5 card IDs (rank * 4 + suit, suit: c=0 d=1 h=2 s=3).
    pub board: Vec<Card>,
    pub pot: i32,
    pub stack: i32,
    pub sizes: BetSizes,
    pub add_allin_threshold: f64,
    pub force_allin_threshold: f64,
    pub merging_threshold: f64,
}

/// Standard thresholds (same values as the upstream example / wasm-postflop defaults).
pub const ADD_ALLIN_THRESHOLD: f64 = 1.5;
pub const FORCE_ALLIN_THRESHOLD: f64 = 0.15;
pub const MERGING_THRESHOLD: f64 = 0.1;

/// Parses "Qs8h3d", "Qs8h3d5c" or "Qs 8h 3d 5c 2s" into card IDs.
pub fn parse_board(s: &str) -> Result<Vec<Card>, String> {
    let compact: String = s.chars().filter(|c| !c.is_whitespace() && *c != ',').collect();
    if compact.len() % 2 != 0 || !(6..=10).contains(&compact.len()) {
        return Err(format!("board must have 3-5 cards: {s:?}"));
    }
    let mut cards = Vec::new();
    for i in (0..compact.len()).step_by(2) {
        let c = card_from_str(&compact[i..i + 2])?;
        if cards.contains(&c) {
            return Err(format!("duplicate board card in {s:?}"));
        }
        cards.push(c);
    }
    Ok(cards)
}

pub fn board_to_string(board: &[Card]) -> String {
    board.iter().map(|&c| card_to_string(c).unwrap()).collect()
}

/// Number of (weighted) combos of `range` that do not collide with `board`.
pub fn combos_on_board(range: &Range, board: &[Card]) -> (usize, f32) {
    let mask = board.iter().fold(0u64, |m, &c| m | (1 << c));
    let (_, weights) = range.get_hands_weights(mask);
    (weights.len(), weights.iter().sum())
}

impl Spot {
    pub fn tree_config(&self) -> Result<TreeConfig, String> {
        let s = &self.sizes;
        let pair = |bet: &str, raise: &str| -> Result<[BetSizeOptions; 2], String> {
            let b = BetSizeOptions::try_from((bet, raise))?;
            Ok([b.clone(), b])
        };
        Ok(TreeConfig {
            initial_state: match self.board.len() {
                3 => BoardState::Flop,
                4 => BoardState::Turn,
                5 => BoardState::River,
                n => return Err(format!("invalid board length {n}")),
            },
            starting_pot: self.pot,
            effective_stack: self.stack,
            rake_rate: 0.0,
            rake_cap: 0.0,
            flop_bet_sizes: pair(&s.flop_bet, &s.flop_raise)?,
            turn_bet_sizes: pair(&s.turn_bet, &s.turn_raise)?,
            river_bet_sizes: pair(&s.river_bet, &s.river_raise)?,
            turn_donk_sizes: None,
            river_donk_sizes: None,
            add_allin_threshold: self.add_allin_threshold,
            force_allin_threshold: self.force_allin_threshold,
            merging_threshold: self.merging_threshold,
        })
    }

    pub fn card_config(&self) -> CardConfig {
        CardConfig {
            range: self.ranges,
            flop: [self.board[0], self.board[1], self.board[2]],
            turn: self.board.get(3).copied().unwrap_or(NOT_DEALT),
            river: self.board.get(4).copied().unwrap_or(NOT_DEALT),
        }
    }

    pub fn action_tree(&self) -> Result<ActionTree, String> {
        ActionTree::new(self.tree_config()?)
    }

    /// Builds the game (tree only; no solver memory allocated yet).
    pub fn build(&self) -> Result<PostFlopGame, String> {
        PostFlopGame::with_config(self.card_config(), self.action_tree()?)
    }
}

/// Betting-tree size (abstract action tree, i.e. *before* multiplying by the
/// turn/river cards). Index 0/1/2 = flop/turn/river.
#[derive(Clone, Copy, Debug, Default)]
pub struct TreeStats {
    pub decision_nodes: [u64; 3],
    pub terminal_nodes: [u64; 3],
    /// number of distinct betting lines that reach the next street
    pub chance_nodes: [u64; 3],
}

pub fn tree_stats(tree: &mut ActionTree, initial: BoardState) -> TreeStats {
    fn rec(tree: &mut ActionTree, street: usize, st: &mut TreeStats) {
        if tree.is_terminal_node() {
            st.terminal_nodes[street] += 1;
            return;
        }
        let mut street = street;
        if tree.is_chance_node() {
            st.chance_nodes[street] += 1;
            street += 1;
        }
        st.decision_nodes[street] += 1;
        let actions = tree.available_actions().to_vec();
        for a in actions {
            tree.play(a).unwrap();
            rec(tree, street, st);
            tree.undo().unwrap();
        }
    }
    let mut st = TreeStats::default();
    tree.back_to_root();
    rec(tree, initial as usize, &mut st);
    tree.back_to_root();
    st
}

/// One (iteration, exploitability) sample taken during solving.
#[derive(Clone, Copy, Debug)]
pub struct Checkpoint {
    pub iteration: u32,
    pub exploitability: f32,
}

/// Runs DCFR until `target` (absolute chips) or `max_iterations`.
/// Exploitability is evaluated every `check_every` iterations (the upstream
/// `solve()` uses 10) and `on_check` is called with each sample; returning
/// `false` from it stops early. The game is finalized before returning.
pub fn solve_with_progress(
    game: &mut PostFlopGame,
    max_iterations: u32,
    target: f32,
    check_every: u32,
    mut on_check: impl FnMut(Checkpoint) -> bool,
) -> Checkpoint {
    let mut last = Checkpoint { iteration: 0, exploitability: compute_exploitability(game) };
    let mut go = on_check(last);
    let mut t = 0;
    while go && t < max_iterations && last.exploitability > target {
        solve_step(game, t);
        t += 1;
        if t % check_every == 0 || t == max_iterations {
            last = Checkpoint { iteration: t, exploitability: compute_exploitability(game) };
            go = on_check(last);
        }
    }
    finalize(game);
    last
}

pub fn action_label(a: Action) -> String {
    match a {
        Action::Fold => "Fold".into(),
        Action::Check => "Check".into(),
        Action::Call => "Call".into(),
        Action::Bet(x) => format!("Bet {x}"),
        Action::Raise(x) => format!("Raise {x}"),
        Action::AllIn(x) => format!("AllIn {x}"),
        Action::Chance(c) => format!("Deal {}", card_to_string(c).unwrap_or_default()),
        Action::None => "None".into(),
    }
}

/// Strategy at the node the game currently points to.
#[derive(Clone, Debug)]
pub struct NodeStrategy {
    pub player: usize,
    pub actions: Vec<String>,
    /// private hands of the acting player, (low card, high card)
    pub hands: Vec<(Card, Card)>,
    /// reach weights of the acting player's hands at this node
    pub weights: Vec<f32>,
    /// `strategy[a * hands.len() + h]`
    pub strategy: Vec<f32>,
    /// range-wide frequency of each action (weighted by normalized reach)
    pub frequencies: Vec<f32>,
}

pub fn node_strategy(game: &mut PostFlopGame) -> NodeStrategy {
    game.cache_normalized_weights();
    let player = game.current_player();
    let actions: Vec<String> = game.available_actions().into_iter().map(action_label).collect();
    let hands = game.private_cards(player).to_vec();
    let weights = game.weights(player).to_vec();
    let strategy = game.strategy();
    let norm = game.normalized_weights(player);
    let n = hands.len();
    let frequencies = (0..actions.len())
        .map(|a| compute_average(&strategy[a * n..(a + 1) * n], norm))
        .collect();
    NodeStrategy { player, actions, hands, weights, strategy, frequencies }
}

/// Full result of a one-shot spot solve (what the WASM module returns).
#[derive(Clone, Debug)]
pub struct SpotSolution {
    pub iterations: u32,
    /// absolute, in chips
    pub exploitability: f32,
    pub exploitability_pct_pot: f32,
    pub mem_uncompressed: u64,
    pub mem_compressed: u64,
    pub used_compression: bool,
    pub num_hands: [usize; 2],
    pub root: NodeStrategy,
    /// range-average EV in chips, [OOP, IP]
    pub ev: [f32; 2],
    /// range-average equity, [OOP, IP]
    pub equity: [f32; 2],
}

/// Builds, allocates, solves to `target_pct_pot` (% of the starting pot) and
/// extracts the root strategy.
pub fn solve_spot(
    spot: &Spot,
    target_pct_pot: f32,
    max_iterations: u32,
    compress: bool,
) -> Result<SpotSolution, String> {
    let mut game = spot.build()?;
    let (mem_uncompressed, mem_compressed) = game.memory_usage();
    game.allocate_memory(compress);
    let target = spot.pot as f32 * target_pct_pot / 100.0;
    let last = solve_with_progress(&mut game, max_iterations, target, 10, |_| true);

    let root = node_strategy(&mut game);
    let mut ev = [0.0; 2];
    let mut equity = [0.0; 2];
    for p in 0..2 {
        ev[p] = compute_average(&game.expected_values(p), game.normalized_weights(p));
        equity[p] = compute_average(&game.equity(p), game.normalized_weights(p));
    }
    Ok(SpotSolution {
        iterations: last.iteration,
        exploitability: last.exploitability,
        exploitability_pct_pot: 100.0 * last.exploitability / spot.pot as f32,
        mem_uncompressed,
        mem_compressed,
        used_compression: compress,
        num_hands: [game.private_cards(0).len(), game.private_cards(1).len()],
        root,
        ev,
        equity,
    })
}
