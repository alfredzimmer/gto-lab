//! Spec-in / JSON-out solving, shared by the CLI (main.rs) and the
//! browser build (wasm.rs). `Session` runs iterations in steps so a caller
//! can report progress or stop early.

use serde::{Deserialize, Serialize};

use crate::cards::parse_board;
use crate::solver::Solver;
use crate::tree::{BetTree, Builder, Node};

#[derive(Deserialize)]
pub struct Spec {
    pub board: String,
    pub pot: f64,
    pub stack: f64,
    pub oop: Vec<f64>,
    pub ip: Vec<f64>,
    pub bet_tree: BetTree,
    pub iterations: u32,
    #[serde(default = "default_every")]
    pub report_every: u32,
    pub target_pct_pot: Option<f64>,
    /// Store regrets and strategy sums as 16-bit integers (half the memory).
    #[serde(default)]
    pub compress: bool,
    /// Solve each class of suit-isomorphic dealt cards once (default on).
    #[serde(default = "default_true")]
    pub isomorphism: bool,
    /// Node locks on starting-street decision nodes.
    #[serde(default)]
    pub locks: Vec<LockSpec>,
}

/// Fix one player's strategy at one node. `strategy[action][combo]` over
/// the 1326 combos (index order of `cards::combos`), actions in the node's
/// order. A combo whose weights are all zero is not locked (solved as
/// usual); others are normalized. Only starting-street nodes can be locked
/// (they are the ones with paths).
#[derive(Deserialize, Clone)]
pub struct LockSpec {
    pub path: String,
    pub strategy: Vec<Vec<f64>>,
}

/// Attach each lock to its node. Errors on an unknown path or a strategy
/// whose shape doesn't match the node.
fn apply_locks(node: &mut Node, locks: &[LockSpec], combos: [&[u16]; 2], found: &mut Vec<bool>) -> Result<(), String> {
    if let Node::Decision { player, actions, children, path, lock, .. } = node {
        if let Some(k) = locks.iter().position(|l| &l.path == path) {
            let spec = &locks[k];
            if spec.strategy.len() != actions.len() || spec.strategy.iter().any(|r| r.len() != 1326) {
                return Err(format!(
                    "lock at {:?}: need {} rows ({}) of 1326 weights",
                    path,
                    actions.len(),
                    actions.join(", ")
                ));
            }
            if spec.strategy.iter().flatten().any(|&x| !(x >= 0.0) || !x.is_finite()) {
                return Err(format!("lock at {path:?}: weights must be finite and >= 0"));
            }
            let hs = combos[*player];
            let h = hs.len();
            let mut l = crate::tree::Lock { sigma: vec![0.0; actions.len() * h], locked: vec![false; h] };
            for (i, &c) in hs.iter().enumerate() {
                let total: f64 = spec.strategy.iter().map(|r| r[c as usize]).sum();
                if total > 0.0 {
                    l.locked[i] = true;
                    for (a, row) in spec.strategy.iter().enumerate() {
                        l.sigma[a * h + i] = (row[c as usize] / total) as f32;
                    }
                }
            }
            *lock = Some(l);
            found[k] = true;
        }
        for c in children {
            apply_locks(c, locks, combos, found)?; // stops at chance nodes
        }
    }
    Ok(())
}

fn default_true() -> bool {
    true
}

fn default_every() -> u32 {
    25
}

#[derive(Serialize, Clone)]
pub struct Report {
    pub iteration: u32,
    /// Filled in by callers that can measure time (not available in WASM).
    pub seconds: f64,
    pub bb: f64,
    pub pct_pot: f64,
}

#[derive(Serialize)]
struct NodeOut {
    path: String,
    player: usize,
    actions: Vec<String>,
    /// strategy[action][hand], hands as listed in `hands[player]`
    strategy: Vec<Vec<f32>>,
}

#[derive(Serialize, Default, Clone, Copy)]
pub struct TreeStats {
    pub decision: usize,
    pub chance: usize,
    pub terminal: usize,
    /// Bytes of regret + strategy-sum storage (the bulk of solver memory).
    pub storage_bytes: usize,
}

#[derive(Serialize)]
struct Output<'a> {
    iterations: u32,
    seconds: f64,
    exploitability: &'a [Report],
    br: [f64; 2],
    ev: [f64; 2],
    hands: [Vec<u16>; 2],
    nodes: Vec<NodeOut>,
    tree: TreeStats,
}

fn count(node: &Node, s: &mut TreeStats, hands: [usize; 2], bytes_per_cell: usize) {
    match node {
        Node::Terminal { .. } => s.terminal += 1,
        Node::Chance { children, .. } => {
            s.chance += 1;
            for (_, c) in children {
                count(c, s, hands, bytes_per_cell);
            }
        }
        Node::Decision { children, player, actions, .. } => {
            s.decision += 1;
            s.storage_bytes += 2 * bytes_per_cell * actions.len() * hands[*player];
            for c in children {
                count(c, s, hands, bytes_per_cell);
            }
        }
    }
}

fn collect(node: &Node, out: &mut Vec<NodeOut>, hands: [usize; 2]) {
    if let Node::Decision { player, actions, children, strat, path, lock, .. } = node {
        let h = hands[*player];
        let mut sigma = Solver::average_strategy(&strat.read(), actions.len(), h);
        if let Some(l) = lock {
            l.apply(&mut sigma, h);
        }
        out.push(NodeOut {
            path: path.clone(),
            player: *player,
            actions: actions.clone(),
            strategy: (0..actions.len()).map(|k| sigma[k * h..(k + 1) * h].to_vec()).collect(),
        });
        for c in children {
            collect(c, out, hands); // stops at chance nodes: starting street only
        }
    }
}

pub struct Session {
    pub spec: Spec,
    pub solver: Solver,
    pub stats: TreeStats,
    pub trace: Vec<Report>,
    br: [f64; 2],
    done: bool,
}

impl Session {
    pub fn new(spec_json: &str) -> Result<Session, String> {
        let spec: Spec = serde_json::from_str(spec_json).map_err(|e| format!("bad spec: {e}"))?;
        let board = parse_board(&spec.board)?;
        if spec.oop.len() != 1326 || spec.ip.len() != 1326 {
            return Err("oop and ip must each have 1326 weights".into());
        }
        if spec.iterations == 0 || spec.report_every == 0 {
            return Err("iterations and report_every must be at least 1".into());
        }
        for (len, street) in [(3, "flop"), (4, "turn"), (5, "river")] {
            if board.len() <= len && !spec.bet_tree.streets.contains_key(street) {
                return Err(format!("bet_tree has no \"{street}\" entry, which this board reaches"));
            }
        }
        // Only swaps that also fix the starting board: the history before a
        // chance node is symmetric only under those.
        let mut swaps = if spec.isomorphism { crate::iso::range_swaps([&spec.oop, &spec.ip], &board) } else { vec![] };
        // A lock that isn't symmetric under a swap breaks that symmetry.
        swaps.retain(|(_, perm)| {
            spec.locks.iter().all(|l| l.strategy.iter().all(|row| row.len() == 1326 && (0..1326).all(|c| row[c] == row[perm[c] as usize])))
        });
        let swap_pairs: Vec<[u8; 2]> = swaps.iter().map(|(sw, _)| *sw).collect();
        let root = Builder { pot: spec.pot, stack: spec.stack, bt: &spec.bet_tree, start_len: board.len(), swaps: &swap_pairs }
            .build(&board);
        let mut solver = Solver::new(&board, [&spec.oop, &spec.ip], spec.pot, root, &swaps, spec.compress)?;
        if !spec.locks.is_empty() {
            let mut found = vec![false; spec.locks.len()];
            let combos = [&solver.hands[0].combo[..], &solver.hands[1].combo[..]];
            apply_locks(&mut solver.root, &spec.locks, combos, &mut found)?;
            if let Some(k) = found.iter().position(|f| !f) {
                return Err(format!("lock path {:?} is not a decision node on the starting street", spec.locks[k].path));
            }
        }
        let mut stats = TreeStats::default();
        let hands = [solver.hands[0].len(), solver.hands[1].len()];
        count(&solver.root, &mut stats, hands, if spec.compress { 2 } else { 4 });
        Ok(Session { spec, solver, stats, trace: Vec::new(), br: [0.0; 2], done: false })
    }

    pub fn done(&self) -> bool {
        self.done
    }

    /// Run up to `n` iterations. Measures exploitability every
    /// `report_every` iterations and at the end; returns the new reports.
    /// Sets `done` when the iteration budget or the target is reached.
    pub fn step(&mut self, n: u32) -> Vec<Report> {
        let mut out = Vec::new();
        for _ in 0..n {
            if self.done {
                break;
            }
            self.solver.iterate();
            let t = self.solver.iterations;
            if t % self.spec.report_every == 0 || t >= self.spec.iterations {
                let (b, bb, pct) = self.solver.exploitability();
                self.br = b;
                let r = Report { iteration: t, seconds: 0.0, bb, pct_pot: pct };
                self.trace.push(r.clone());
                out.push(r);
                if t >= self.spec.iterations || self.spec.target_pct_pot.is_some_and(|x| pct <= x) {
                    self.done = true;
                }
            }
        }
        out
    }

    /// The solution as JSON (same schema the CLI writes).
    pub fn output_json(&self, seconds: f64) -> String {
        let mut nodes = Vec::new();
        collect(&self.solver.root, &mut nodes, [self.solver.hands[0].len(), self.solver.hands[1].len()]);
        let out = Output {
            iterations: self.solver.iterations,
            seconds,
            exploitability: &self.trace,
            br: self.br,
            ev: self.solver.ev(),
            hands: [self.solver.hands[0].combo.clone(), self.solver.hands[1].combo.clone()],
            nodes,
            tree: self.stats,
        };
        serde_json::to_string(&out).expect("serialize output")
    }
}
