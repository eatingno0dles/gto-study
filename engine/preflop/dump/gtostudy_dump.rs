//! gto-study preflop dumper (AGPL-3.0-or-later, part of gto-study).
//!
//! Loads a solved GTOpen Preflop Lab game (`saves/preflop/<name>.gtop`) and
//! writes every decision node and every two-player flop that the solved
//! strategies reach with probability >= MIN_PROB, as raw JSON for
//! `engine/preflop/export.py`.
//!
//! This file is NOT part of GTOpen. The workflow copies it into a pinned
//! GTOpen checkout as `crates/solver/examples/gtostudy_dump.rs` and runs it
//! with `cargo run --release -p solver --example gtostudy_dump`, so it only
//! uses GTOpen's public library API (Apache-2.0) and changes nothing there.
//!
//! Usage (from the GTOpen repository root, so `cache/` resolves):
//!   gtostudy_dump <save.gtop> <out.json> [min_prob=1e-6] [ev=1]
//!
//! Per-action EVs come from `PreflopSolver::diagnostic_action_evs(path,
//! false)`: one action, then every seat (the actor included) follows its
//! solved average strategy. GTOpen normalises those values by the opponents'
//! plain reach mass; with blockers on (`card_removal`) the solver's
//! counterfactual values are weighted by the opponents' mass *conditioned on
//! the actor's own two cards*, so we divide by that conditioned mass (the
//! public `removal::conditioned_mass`) to get the EV conditional on holding
//! the class. Without blockers the two are identical.
use std::sync::Arc;
use std::time::Instant;

use serde_json::{json, Value};
use solver::preflop::{
    equity::{class_label, class_prob, EquityTable, NUM_CLASSES},
    removal, PreflopSolver,
};

const KIND_ACTION: u8 = 0;
const KIND_FOLD_WIN: u8 = 1;
const KIND_POT_SHARE: u8 = 2;

fn r5(x: f64) -> f64 {
    (x * 1e5).round() / 1e5
}
fn r6(x: f64) -> f64 {
    (x * 1e6).round() / 1e6
}

struct Dumper<'a> {
    s: &'a PreflopSolver,
    min_prob: f64,
    with_ev: bool,
    nodes: Vec<Value>,
    terminals: Vec<Value>,
    skipped_low: usize,
    ev_failures: usize,
    max_fold_ev: f64,
}

impl<'a> Dumper<'a> {
    fn prob(reaches: &[Vec<f32>]) -> f64 {
        reaches
            .iter()
            .map(|r| r.iter().map(|&w| w as f64).sum::<f64>())
            .product()
    }

    /// Fraction of each class's combos still held (0..1), like GTOpen's node view.
    fn weights(r: &[f32]) -> Vec<f64> {
        (0..NUM_CLASSES)
            .map(|h| r6(((r[h] / class_prob(h)) as f64).min(1.0)))
            .collect()
    }

    fn action_evs(&mut self, path: &[usize], node: usize, reaches: &[Vec<f32>]) -> Option<Vec<Vec<f64>>> {
        let s = self.s;
        let nd = &s.nodes[node];
        let p = nd.actor as usize;
        let raw = match s.diagnostic_action_evs(path, false) {
            Ok(v) => v,
            Err(_) => {
                self.ev_failures += 1;
                return None;
            }
        };
        let inv = nd.invested[p];
        // Conditioned opponent mass per hero class (1.0 without blockers).
        let mut cond = [1f64; NUM_CLASSES];
        if s.cfg.card_removal {
            let mut m = [0f64; NUM_CLASSES];
            for (q, r) in reaches.iter().enumerate() {
                if q == p {
                    continue;
                }
                let mass: f32 = r.iter().sum();
                let norm: Vec<f32> = r.iter().map(|v| v / mass).collect();
                removal::conditioned_mass(&norm, &mut m);
                for h in 0..NUM_CLASSES {
                    cond[h] *= m[h];
                }
            }
        }
        let mut out = Vec::with_capacity(raw.len());
        for (a, vals) in raw.iter().enumerate() {
            let row: Vec<f64> = (0..NUM_CLASSES)
                .map(|h| {
                    let v = if cond[h] > 1e-12 {
                        (vals[h] - inv) / cond[h] + inv
                    } else {
                        vals[h]
                    };
                    if nd.actions[a].kind == "fold" {
                        self.max_fold_ev = self.max_fold_ev.max(v.abs());
                    }
                    r5(v)
                })
                .collect();
            out.push(row);
        }
        Some(out)
    }

    fn walk(&mut self, node: usize, path: &mut Vec<usize>, reaches: &mut Vec<Vec<f32>>) {
        let s = self.s;
        let prob = Self::prob(reaches);
        if prob < self.min_prob || !(prob > 0.0) {
            self.skipped_low += 1;
            return;
        }
        let nd = &s.nodes[node];
        let live: Vec<usize> = (0..s.n).filter(|&i| nd.live & (1 << i) != 0).collect();
        match nd.kind {
            KIND_ACTION => {
                let p = nd.actor as usize;
                let na = nd.actions.len();
                let sigma = s.average_strategy(node);
                let strategy: Vec<Vec<f64>> = (0..na)
                    .map(|a| (0..NUM_CLASSES).map(|h| r6(sigma[a * NUM_CLASSES + h] as f64)).collect())
                    .collect();
                let ev = if self.with_ev { self.action_evs(path, node, reaches) } else { None };
                self.nodes.push(json!({
                    "path": path.clone(),
                    "actor": p,
                    "pot": nd.pot,
                    "invested": nd.invested,
                    "live": live,
                    "prob": prob,
                    "actions": nd.actions.iter().map(|a| json!({"kind": a.kind, "to": a.to, "label": a.label})).collect::<Vec<_>>(),
                    "strategy": strategy,
                    "range": Self::weights(&reaches[p]),
                    "action_ev": ev,
                }));
                for a in 0..na {
                    let saved = reaches[p].clone();
                    for h in 0..NUM_CLASSES {
                        reaches[p][h] *= sigma[a * NUM_CLASSES + h];
                    }
                    path.push(a);
                    self.walk(s.child(node, a), path, reaches);
                    path.pop();
                    reaches[p] = saved;
                }
            }
            KIND_POT_SHARE | KIND_FOLD_WIN => {
                let left: Vec<f64> = (0..s.n).map(|i| s.cfg.left(i, nd.invested[i])).collect();
                let ranges: Vec<Value> = (0..s.n)
                    .map(|i| {
                        if nd.live & (1 << i) != 0 && nd.kind == KIND_POT_SHARE {
                            json!(Self::weights(&reaches[i]))
                        } else {
                            Value::Null
                        }
                    })
                    .collect();
                self.terminals.push(json!({
                    "path": path.clone(),
                    "kind": if nd.kind == KIND_POT_SHARE { "pot_share" } else { "fold_win" },
                    "pot": nd.pot,
                    "invested": nd.invested,
                    "left": left,
                    "live": live,
                    "side_pots": nd.side_pots.len(),
                    "prob": prob,
                    "ranges": ranges,
                }));
            }
            _ => {}
        }
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let save = args.get(1).expect("usage: gtostudy_dump <save.gtop> <out.json> [min_prob] [ev]");
    let out = args.get(2).expect("output path");
    let min_prob: f64 = args.get(3).map_or(1e-6, |v| v.parse().expect("min_prob"));
    let with_ev = args.get(4).map_or(true, |v| v != "0");
    let t0 = Instant::now();
    let samples = std::env::var("PREFLOP_EQ_SAMPLES").ok().and_then(|v| v.parse().ok()).unwrap_or(20_000);
    let eq = Arc::new(EquityTable::load_or_build("cache/preflop_eq169.bin", samples));
    let s = PreflopSolver::load_game(save, eq).expect("load the saved game");
    eprintln!(
        "loaded {} nodes, iteration {}, model {} ({:.1}s)",
        s.nodes.len(),
        s.iteration,
        s.multiway_equity_model(),
        t0.elapsed().as_secs_f64()
    );

    // Re-measure on the loaded game: the same numbers the server reports.
    let t1 = Instant::now();
    let (gaps, evs) = s.gaps_and_evs();
    let measure_s = t1.elapsed().as_secs_f64();
    eprintln!("gaps {:?} evs {:?} ({:.1}s)", gaps, evs, measure_s);

    let mut d = Dumper {
        s: &s,
        min_prob,
        with_ev,
        nodes: Vec::new(),
        terminals: Vec::new(),
        skipped_low: 0,
        ev_failures: 0,
        max_fold_ev: 0.0,
    };
    let t2 = Instant::now();
    let mut reaches: Vec<Vec<f32>> = (0..s.n).map(|_| (0..NUM_CLASSES).map(class_prob).collect()).collect();
    d.walk(0, &mut Vec::new(), &mut reaches);
    let walk_s = t2.elapsed().as_secs_f64();
    eprintln!(
        "dumped {} decision nodes, {} terminals ({} subtrees under min_prob), {} EV failures, max |fold EV| {:.2e} ({:.1}s)",
        d.nodes.len(),
        d.terminals.len(),
        d.skipped_low,
        d.ev_failures,
        d.max_fold_ev,
        walk_s
    );

    // Root check: the first actor's class-weighted EV must equal GTOpen's seat EV.
    let root_ev_check = d.nodes.first().and_then(|root| {
        let strat = root["strategy"].as_array()?;
        let ev = root["action_ev"].as_array()?;
        let mut total = 0f64;
        for h in 0..NUM_CLASSES {
            let mut v = 0f64;
            for a in 0..strat.len() {
                v += strat[a][h].as_f64()? * ev[a][h].as_f64()?;
            }
            total += class_prob(h) as f64 * v;
        }
        Some(total)
    });
    eprintln!("root actor EV from dump {:?} vs GTOpen {:?}", root_ev_check, evs.first());

    let doc = json!({
        "format": "gtostudy-raw-1",
        "save": save,
        "iteration": s.iteration,
        "config": s.cfg,
        "multiway_equity_model": s.multiway_equity_model(),
        "realization_note": s.realization_note,
        "postflop_order": s.cfg.postflop_order(),
        "classes": (0..NUM_CLASSES).map(class_label).collect::<Vec<_>>(),
        "tree_nodes": s.nodes.len(),
        "tree_action_nodes": s.nodes.iter().filter(|n| n.kind == KIND_ACTION).count(),
        "min_prob": min_prob,
        "recheck": {"gaps": gaps, "evs": evs, "gap_total": gaps.iter().sum::<f64>(), "seconds": measure_s},
        "root_ev_check": root_ev_check,
        "max_abs_fold_ev": d.max_fold_ev,
        "ev_failures": d.ev_failures,
        "ev_method": "diagnostic_action_evs(path, false): one action, then everyone's solved average strategy; bb relative to folding at this node; divided by the opponents' card-removal-conditioned reach mass when card_removal is on",
        "dump_seconds": walk_s,
        "nodes": d.nodes,
        "terminals": d.terminals,
    });
    std::fs::write(out, serde_json::to_vec(&doc).unwrap()).expect("write output");
    eprintln!("wrote {} in {:.1}s total", out, t0.elapsed().as_secs_f64());
}
