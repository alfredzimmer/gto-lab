//! Spec-in / JSON-out solving, shared by the CLI (main.rs) and the
//! browser build (wasm.rs). `Session` runs iterations in steps so a caller
//! can report progress or stop early.

use serde::{Deserialize, Serialize};
use std::io::{Read, Write};

use crate::cards::parse_board;
use crate::solver::{Hands, Solver};
use crate::tree::{BetTree, Builder, Node};

#[derive(Deserialize)]
pub struct Spec {
    pub board: String,
    pub pot: f64,
    pub stack: f64,
    /// 1326 weights, or a range string like "22+, ATs+, KQo:0.5" (range.rs)
    #[serde(deserialize_with = "range_input")]
    pub oop: Vec<f64>,
    #[serde(deserialize_with = "range_input")]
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
    /// Also output each player's per-hand EV and equity at every
    /// starting-street node. Costs two value passes over each such node's
    /// subtree plus one runout enumeration per node: seconds on a flop.
    #[serde(default)]
    pub node_details: bool,
    /// Rake as a fraction of the pot (e.g. 0.05) and its cap in bb.
    #[serde(default)]
    pub rake_rate: f64,
    /// None = uncapped.
    #[serde(default)]
    pub rake_cap: Option<f64>,
    /// Also output, at the root, each hand of `probe.range` for
    /// `probe.player` best-responding to the opponent's solved strategy.
    /// Doesn't change the solve; costs one best-response pass at the end.
    #[serde(default)]
    pub probe: Option<ProbeSpec>,
    /// More probes, at most one per player (e.g. both players' folded
    /// hands); output as `probes`, after `probe` if both are given.
    #[serde(default)]
    pub probes: Vec<ProbeSpec>,
}

/// Hands to score without solving them in: e.g. hands a player folds
/// preflop, to see what they'd win if added to the range at a tiny weight
/// (the opponent never adapts to them). `range` must be symmetric under the
/// same suit swaps as the solved ranges (any range built from hand classes).
#[derive(Deserialize)]
pub struct ProbeSpec {
    pub player: usize,
    #[serde(deserialize_with = "range_input")]
    pub range: Vec<f64>,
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
            if found[k] {
                return Err(format!("lock path {path:?} reached twice"));
            }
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

/// A range as 1326 weights or as a range string.
fn range_input<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<f64>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum R {
        Weights(Vec<f64>),
        Text(String),
    }
    match R::deserialize(d)? {
        R::Weights(w) => Ok(w),
        R::Text(t) => crate::range::parse_range(&t).map_err(serde::de::Error::custom),
    }
}

const CHECKPOINT_MAGIC: &[u8] = b"PFRS-CK1";

/// FNV-1a over the parsed game: board, pot, stack, ranges, bet tree,
/// locks, rake, storage and isomorphism settings (not the run settings).
/// Hashing parsed values means "10" and "10.0", or a default spelled out
/// vs omitted, give the same fingerprint.
fn fingerprint(spec: &Spec, board: &[u8]) -> u64 {
    struct Fnv(u64);
    impl Fnv {
        fn bytes(&mut self, b: &[u8]) {
            for &x in b {
                self.0 ^= x as u64;
                self.0 = self.0.wrapping_mul(0x0100_0000_01b3);
            }
        }
        fn f(&mut self, x: f64) {
            self.bytes(&x.to_le_bytes());
        }
        fn fs(&mut self, xs: &[f64]) {
            self.bytes(&(xs.len() as u64).to_le_bytes());
            xs.iter().for_each(|&x| self.f(x));
        }
        fn opt(&mut self, x: Option<f64>) {
            self.f(x.unwrap_or(f64::NAN));
        }
        fn s(&mut self, t: &str) {
            self.bytes(&(t.len() as u64).to_le_bytes());
            self.bytes(t.as_bytes());
        }
    }
    let mut h = Fnv(0xcbf2_9ce4_8422_2325);
    h.bytes(board);
    h.f(spec.pot);
    h.f(spec.stack);
    h.fs(&spec.oop);
    h.fs(&spec.ip);
    let mut streets: Vec<_> = spec.bet_tree.streets.iter().collect();
    streets.sort_by(|a, b| a.0.cmp(b.0));
    for (name, st) in streets {
        h.s(name);
        h.fs(&st.bets);
        h.fs(&st.raises);
        h.bytes(&[st.bet_all_in as u8, st.geometric as u8, st.donk.is_some() as u8]);
        h.fs(st.donk.as_deref().unwrap_or(&[]));
    }
    h.bytes(&spec.bet_tree.max_raises.to_le_bytes());
    h.opt(spec.bet_tree.all_in_spr);
    h.opt(spec.bet_tree.force_all_in_spr);
    h.bytes(&[spec.compress as u8, spec.isomorphism as u8]);
    for l in &spec.locks {
        h.s(&l.path);
        l.strategy.iter().for_each(|r| h.fs(r));
    }
    h.f(spec.rake_rate);
    h.opt(spec.rake_cap);
    h.0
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
    /// With `node_details`: ev[player][hand] (bb, zero-sum convention as
    /// `ev`) and equity[player][hand] (0..1) vs the opponent's range at
    /// this node. null where a hand can't be there.
    #[serde(skip_serializing_if = "Option::is_none")]
    ev: Option<[Vec<f32>; 2]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    equity: Option<[Vec<f32>; 2]>,
}

#[derive(Serialize, Default, Clone, Copy)]
pub struct TreeStats {
    pub decision: usize,
    pub chance: usize,
    pub terminal: usize,
    /// Bytes of regret + strategy-sum storage (the bulk of solver memory).
    /// u64: a flop tree can need over 4 GB, which overflows usize in WASM.
    pub storage_bytes: u64,
}

/// Root-node probe results: `ev` (bb, same convention as node EVs) and
/// `equity` vs the opponent's root range, per hand in `hands` (combo
/// indices). null where a hand can't be there.
#[derive(Serialize)]
struct ProbeOut {
    player: usize,
    hands: Vec<u16>,
    ev: Vec<f32>,
    equity: Vec<f32>,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    probe: Option<ProbeOut>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    probes: Vec<ProbeOut>,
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
            s.storage_bytes += (2 * bytes_per_cell * actions.len() * hands[*player]) as u64;
            for c in children {
                count(c, s, hands, bytes_per_cell);
            }
        }
    }
}

/// Starting-street nodes in preorder. `details` = Some((board, reach)):
/// also per-hand EV and equity, carrying each player's reach down the line.
fn collect(solver: &Solver, node: &Node, out: &mut Vec<NodeOut>, details: Option<(&[u8], [Vec<f32>; 2])>) {
    if let Node::Decision { player, actions, children, strat, path, lock, .. } = node {
        let a = *player;
        let h = solver.hands[a].len();
        let sigma = shown_strategy(&strat.read(), lock.as_ref(), actions.len(), h);
        let (ev, equity) = match &details {
            Some((board, reach)) => {
                (Some(solver.hand_evs(node, [&reach[0], &reach[1]])), Some(hand_equity(solver, board, reach)))
            }
            None => (None, None),
        };
        out.push(NodeOut {
            path: path.clone(),
            player: a,
            actions: actions.clone(),
            strategy: (0..actions.len()).map(|k| sigma[k * h..(k + 1) * h].to_vec()).collect(),
            ev,
            equity,
        });
        for (k, c) in children.iter().enumerate() {
            let next = details.as_ref().map(|(board, reach)| {
                let mut r = reach.clone();
                for (x, s) in r[a].iter_mut().zip(&sigma[k * h..(k + 1) * h]) {
                    *x *= s;
                }
                (*board, r)
            });
            collect(solver, c, out, next); // stops at chance nodes: starting street only
        }
    }
}

/// The strategy a node reports: the average strategy, with any lock applied.
fn shown_strategy(strat: &[f32], lock: Option<&crate::tree::Lock>, na: usize, h: usize) -> Vec<f32> {
    let mut sigma = Solver::average_strategy(strat, na, h);
    if let Some(l) = lock {
        l.apply(&mut sigma, h);
    }
    sigma
}

/// Equity per hand (solver hand order) vs the opponent's reach-weighted
/// range, over all runouts. NaN for hands with zero reach or no live opponent.
fn hand_equity(solver: &Solver, board: &[u8], reach: &[Vec<f32>; 2]) -> [Vec<f32>; 2] {
    let w: [Vec<f64>; 2] = [0, 1].map(|p| {
        let mut v = vec![0.0; 1326];
        for (&c, &r) in solver.hands[p].combo.iter().zip(&reach[p]) {
            v[c as usize] = r as f64;
        }
        v
    });
    let nan = |p: usize| vec![f32::NAN; solver.hands[p].len()];
    let Ok(eq) = crate::equity::range_equity(board, [&w[0], &w[1]]) else {
        return [nan(0), nan(1)]; // a range is empty at this node
    };
    [0, 1].map(|p| {
        let mut by_combo = vec![f32::NAN; 1326];
        for (&c, &e) in eq.hands[p].iter().zip(&eq.equity[p]) {
            by_combo[c as usize] = e as f32;
        }
        solver.hands[p].combo.iter().map(|&c| by_combo[c as usize]).collect()
    })
}

/// Parse and validate a spec (shared by `Session::new` and `estimate_bytes`,
/// so a bad spec is an `Err`, never a panic that would poison a WASM module).
fn parse_spec(spec_json: &str) -> Result<(Spec, Vec<u8>), String> {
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
    Ok((spec, board))
}

type Swaps = Vec<([u8; 2], Vec<u16>)>;

/// The public tree for a validated spec, with the suit swaps it was built under.
fn build_root(spec: &Spec, board: &[u8]) -> (Node, Swaps) {
    // Only swaps that also fix the starting board: the history before a
    // chance node is symmetric only under those.
    let mut swaps = if spec.isomorphism { crate::iso::range_swaps([&spec.oop, &spec.ip], board) } else { vec![] };
    // A lock that isn't symmetric under a swap breaks that symmetry.
    swaps.retain(|(_, perm)| {
        spec.locks.iter().all(|l| {
            l.strategy.iter().all(|row| row.len() == 1326 && (0..1326).all(|c| row[c] == row[perm[c] as usize]))
        })
    });
    let swap_pairs: Vec<[u8; 2]> = swaps.iter().map(|(sw, _)| *sw).collect();
    let root =
        Builder { pot: spec.pot, stack: spec.stack, bt: &spec.bet_tree, start_len: board.len(), swaps: &swap_pairs }
            .build(board);
    (root, swaps)
}

/// Bytes the solver would allocate for regrets and strategy sums (the bulk
/// of its memory) on `spec`, without allocating them. Lets the browser pick
/// the richest bet tree that fits.
pub fn estimate_bytes(spec_json: &str) -> Result<f64, String> {
    let (spec, board) = parse_spec(spec_json)?;
    let (root, _) = build_root(&spec, &board);
    let hands = [Hands::new(&spec.oop, &board).len(), Hands::new(&spec.ip, &board).len()];
    let mut stats = TreeStats::default();
    count(&root, &mut stats, hands, if spec.compress { 2 } else { 4 });
    Ok(stats.storage_bytes as f64)
}

pub struct Session {
    pub spec: Spec,
    /// Identifies the game (everything in the spec but the run settings);
    /// a checkpoint only loads into a session with the same fingerprint.
    fingerprint: u64,
    pub solver: Solver,
    pub stats: TreeStats,
    pub trace: Vec<Report>,
    br: [f64; 2],
    done: bool,
    /// Each probe's player and its evaluator (hands and showdowns only):
    /// `spec.probe` first, then `spec.probes`.
    pub probe: Vec<(usize, Solver)>,
}

impl Session {
    pub fn new(spec_json: &str) -> Result<Session, String> {
        let (spec, board) = parse_spec(spec_json)?;
        let (root, swaps) = build_root(&spec, &board);
        let mut solver = Solver::new(&board, [&spec.oop, &spec.ip], spec.pot, root, &swaps, spec.compress)?;
        let cap = spec.rake_cap.unwrap_or(f64::INFINITY);
        if !(0.0..1.0).contains(&spec.rake_rate) || !(cap >= 0.0) {
            return Err("rake_rate must be in [0, 1) and rake_cap >= 0".into());
        }
        solver.set_rake(spec.rake_rate, cap);
        for (i, l) in spec.locks.iter().enumerate() {
            if spec.locks[..i].iter().any(|m| m.path == l.path) {
                return Err(format!("two locks for path {:?}", l.path));
            }
        }
        if !spec.locks.is_empty() {
            let mut found = vec![false; spec.locks.len()];
            let combos = [&solver.hands[0].combo[..], &solver.hands[1].combo[..]];
            apply_locks(&mut solver.root, &spec.locks, combos, &mut found)?;
            if let Some(k) = found.iter().position(|f| !f) {
                return Err(format!(
                    "lock path {:?} is not a decision node on the starting street",
                    spec.locks[k].path
                ));
            }
        }
        let mut stats = TreeStats::default();
        let hands = [solver.hands[0].len(), solver.hands[1].len()];
        count(&solver.root, &mut stats, hands, if spec.compress { 2 } else { 4 });
        let mut probe = Vec::new();
        for pr in spec.probe.iter().chain(&spec.probes) {
            if pr.player > 1 || pr.range.len() != 1326 {
                return Err("probe needs a player (0 or 1) and 1326 weights".into());
            }
            if !spec.locks.is_empty() {
                return Err("probe can't be combined with locks".into());
            }
            if probe.iter().any(|(q, _)| *q == pr.player) {
                return Err(format!("two probes for player {}", pr.player));
            }
            let mut ranges = [&spec.oop[..], &spec.ip[..]];
            ranges[pr.player] = &pr.range;
            // Same spec, same tree and swaps: the showdown indices match.
            let (root, swaps) = build_root(&spec, &board);
            let mut ev = Solver::evaluator(&board, ranges, spec.pot, root, &swaps)
                .map_err(|e| format!("probe: {e}"))?;
            ev.set_rake(spec.rake_rate, cap);
            probe.push((pr.player, ev));
        }
        let fingerprint = fingerprint(&spec, &board);
        Ok(Session { spec, fingerprint, solver, stats, trace: Vec::new(), br: [0.0; 2], done: false, probe })
    }

    /// Write the solver state (iteration count, regrets, strategy sums)
    /// to `w`, streaming node by node (no second copy in memory). Resume
    /// with `read_checkpoint` on a session built from the same game.
    pub fn write_checkpoint(&self, w: &mut impl Write) -> std::io::Result<()> {
        w.write_all(CHECKPOINT_MAGIC)?;
        w.write_all(&self.fingerprint.to_le_bytes())?;
        w.write_all(&self.solver.iterations.to_le_bytes())?;
        fn walk(n: &Node, w: &mut impl Write) -> std::io::Result<()> {
            match n {
                Node::Terminal { .. } => Ok(()),
                Node::Chance { children, .. } => children.iter().try_for_each(|(_, c)| walk(c, w)),
                Node::Decision { children, regret, strat, .. } => {
                    regret.write_to(w)?;
                    strat.write_to(w)?;
                    children.iter().try_for_each(|c| walk(c, w))
                }
            }
        }
        walk(&self.solver.root, w)
    }

    /// Continue from a checkpoint: same game (spec minus run settings),
    /// same `compress` setting. Iterations continue from the saved count;
    /// if that already meets the budget, exploitability is measured now so
    /// the output still has a trace.
    pub fn read_checkpoint(&mut self, r: &mut impl Read) -> Result<(), String> {
        let short = |e: std::io::Error| format!("checkpoint is truncated or unreadable: {e}");
        let mut magic = [0u8; 8];
        r.read_exact(&mut magic).map_err(short)?;
        if magic != CHECKPOINT_MAGIC[..] {
            return Err("not a postflop-rs checkpoint".into());
        }
        let mut b8 = [0u8; 8];
        r.read_exact(&mut b8).map_err(short)?;
        if u64::from_le_bytes(b8) != self.fingerprint {
            return Err("checkpoint is from a different game (board, ranges, tree, locks, rake or storage)".into());
        }
        let mut b4 = [0u8; 4];
        r.read_exact(&mut b4).map_err(short)?;
        let iters = u32::from_le_bytes(b4);
        fn walk(n: &mut Node, r: &mut impl Read) -> std::io::Result<()> {
            match n {
                Node::Terminal { .. } => Ok(()),
                Node::Chance { children, .. } => children.iter_mut().try_for_each(|(_, c)| walk(c, r)),
                Node::Decision { children, regret, strat, .. } => {
                    regret.read_from(r)?;
                    strat.read_from(r)?;
                    children.iter_mut().try_for_each(|c| walk(c, r))
                }
            }
        }
        walk(&mut self.solver.root, r).map_err(short)?;
        if r.read(&mut [0u8; 1]).map_err(short)? != 0 {
            return Err("checkpoint has trailing data (different tree?)".into());
        }
        self.solver.iterations = iters;
        if iters >= self.spec.iterations {
            let (b, bb, pct) = self.solver.exploitability();
            self.br = b;
            self.trace.push(Report { iteration: iters, seconds: 0.0, bb, pct_pot: pct });
            self.done = true;
        }
        Ok(())
    }

    /// `write_checkpoint` into memory.
    pub fn checkpoint(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.stats.storage_bytes as usize + 64);
        self.write_checkpoint(&mut out).expect("writing to memory");
        out
    }

    /// `read_checkpoint` from memory.
    pub fn load_checkpoint(&mut self, b: &[u8]) -> Result<(), String> {
        self.read_checkpoint(&mut &b[..])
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

    /// Measure exploitability now (unless the last report is already for the
    /// current iteration) and stop: for a caller that ends a solve early.
    pub fn finish(&mut self) {
        let t = self.solver.iterations;
        if t > 0 && self.trace.last().is_none_or(|r| r.iteration != t) {
            let (b, bb, pct) = self.solver.exploitability();
            self.br = b;
            self.trace.push(Report { iteration: t, seconds: 0.0, bb, pct_pot: pct });
        }
        self.done = true;
    }

    /// A cheap look at the solve so far: the root decision's average
    /// strategy only, with no EV or equity passes, in the output schema
    /// (`nodes` holds just the root; `ev` and `br` are zeros). For showing
    /// the strategy while the solve runs. `nodes` is empty if the root
    /// isn't a decision.
    pub fn preview_json(&self) -> String {
        let mut nodes = Vec::new();
        if let Node::Decision { player, actions, strat, path, lock, .. } = &self.solver.root {
            let h = self.solver.hands[*player].len();
            let sigma = shown_strategy(&strat.read(), lock.as_ref(), actions.len(), h);
            nodes.push(NodeOut {
                path: path.clone(),
                player: *player,
                actions: actions.clone(),
                strategy: (0..actions.len()).map(|k| sigma[k * h..(k + 1) * h].to_vec()).collect(),
                ev: None,
                equity: None,
            });
        }
        let out = Output {
            iterations: self.solver.iterations,
            seconds: 0.0,
            exploitability: &self.trace,
            br: [0.0; 2],
            ev: [0.0; 2],
            hands: [self.solver.hands[0].combo.clone(), self.solver.hands[1].combo.clone()],
            nodes,
            tree: self.stats,
            probe: None,
            probes: Vec::new(),
        };
        serde_json::to_string(&out).expect("serialize output")
    }

    /// Every probe's results at the root, in spec order.
    fn probe_out(&self, board: &[u8]) -> Vec<ProbeOut> {
        self.probe
            .iter()
            .map(|(p, ev_solver)| {
                let ev = ev_solver.probe_evs(&self.solver, *p).expect("checked against this spec in new");
                let reach = [0, 1].map(|q| if q == *p { ev_solver.hands[q].w.clone() } else { self.solver.hands[q].w.clone() });
                let equity = hand_equity(ev_solver, board, &reach)[*p].clone();
                ProbeOut { player: *p, hands: ev_solver.hands[*p].combo.clone(), ev, equity }
            })
            .collect()
    }

    /// The solution as JSON (same schema the CLI writes).
    pub fn output_json(&self, seconds: f64) -> String {
        let mut nodes = Vec::new();
        let board = parse_board(&self.spec.board).expect("validated in new");
        let details = self.spec.node_details.then(|| (&board[..], [0, 1].map(|p| self.solver.hands[p].w.clone())));
        collect(&self.solver, &self.solver.root, &mut nodes, details);
        let mut out = Output {
            iterations: self.solver.iterations,
            seconds,
            exploitability: &self.trace,
            br: self.br,
            ev: self.solver.ev(),
            hands: [self.solver.hands[0].combo.clone(), self.solver.hands[1].combo.clone()],
            nodes,
            tree: self.stats,
            probe: None,
            probes: Vec::new(),
        };
        let mut probes = self.probe_out(&board);
        // `probe` alone keeps its own field; `probes` lists the rest.
        if self.spec.probe.is_some() {
            out.probe = Some(probes.remove(0));
        }
        out.probes = probes;
        serde_json::to_string(&out).expect("serialize output")
    }
}
