//! Range-vs-range Discounted CFR with exact best response. A port of
//! `poker_solver/postflop/solver.py` with the same update order, so a run of
//! N iterations matches the Python reference up to f32 rounding.
//!
//! Differences from the reference are performance only:
//! - showdowns use an O(H) two-pointer sweep over hands sorted by strength
//!   with a 52-entry per-card blocker sum, instead of (52, H) prefix sums;
//! - chance-node children are traversed in parallel (rayon); values are
//!   combined in a fixed order, so runs are deterministic;
//! - a dealt card that is a suit-swapped copy of another is not solved;
//!   its values are read from the other child with hands relabelled
//!   (see iso.rs);
//! - regrets and strategy sums are f32, or 16-bit when `compress` is set
//!   (store.rs).

#[cfg(feature = "parallel")]
use rayon::prelude::*;
use std::collections::HashMap;

use crate::cards::{combos, strength};
use crate::store::Store;
use crate::tree::Node;

// Same schedule as poker_solver/postflop/solver.py::dcfr_discount.
const ALPHA: f64 = 1.5;
const BETA: f64 = 0.5;
const GAMMA: f64 = 3.0;

pub struct Hands {
    pub combo: Vec<u16>,
    pub c1: Vec<u8>,
    pub c2: Vec<u8>,
    pub w: Vec<f32>,
    pub mask: Vec<u64>,
}

impl Hands {
    pub fn new(weights: &[f64], board: &[u8]) -> Hands {
        let bmask = board_mask(board);
        let mut h = Hands { combo: vec![], c1: vec![], c2: vec![], w: vec![], mask: vec![] };
        for (i, &(a, b)) in combos().iter().enumerate() {
            let m = (1u64 << a) | (1u64 << b);
            if weights[i] > 0.0 && m & bmask == 0 {
                h.combo.push(i as u16);
                h.c1.push(a);
                h.c2.push(b);
                h.w.push(weights[i] as f32);
                h.mask.push(m);
            }
        }
        h
    }
    pub fn len(&self) -> usize {
        self.combo.len()
    }
}

/// One hand in a showdown table: strength, hand index, and its cards
/// inline so the sweeps don't chase three more arrays.
#[derive(Clone, Copy)]
struct Entry {
    s: u32,
    i: u16,
    c1: u8,
    c2: u8,
}

/// Per 5-card board: each player's unblocked hands sorted by strength,
/// with a sentinel at each end (s = 0 first, s = u32::MAX last; real
/// strengths are stored +1) so the sweeps need no bounds tests.
struct Showdown {
    /// Board mask (to check two solvers index showdowns alike).
    key: u64,
    sorted: [Vec<Entry>; 2],
}

pub struct Discount {
    /// iteration (1-based); also seeds 16-bit stochastic rounding
    t: u32,
    pos: f32,
    neg: f32,
    strat: f32,
}

impl Discount {
    /// Factors applied at iteration t (1-based) to accumulated values before
    /// this iteration's update. The strategy sum restarts at t = 4^k.
    pub fn at(t: u32) -> Discount {
        let prev = (t - 1) as f64;
        let mut k = 1u32;
        while k * 4 <= t {
            k *= 4;
        }
        let tg = (t - k) as f64;
        Discount {
            t,
            pos: (prev.powf(ALPHA) / (prev.powf(ALPHA) + 1.0)) as f32,
            neg: BETA as f32,
            strat: (tg / (tg + 1.0)).powf(GAMMA) as f32,
        }
    }
}

pub struct Solver {
    pub pot: f64,
    pub hands: [Hands; 2],
    same: [Vec<i32>; 2],
    showdowns: Vec<Showdown>,
    pub root: Node,
    pub iterations: u32,
    norm: f64,
    /// Per suit swap (same order as the tree builder's), per player: hand
    /// index -> index of the swapped hand.
    hand_perm: Vec<[Vec<u32>; 2]>,
    compress: bool,
    /// Allocate regrets and strategy sums (false for a probe evaluator,
    /// which only reads another solver's tree).
    storage: bool,
    /// Rake: fraction of the final pot, capped (bb). 0 = none.
    rake_rate: f64,
    rake_cap: f64,
}

#[inline(never)]
fn regret_match(r: &[f32], n_actions: usize, h: usize) -> Vec<f32> {
    // Action-major passes over contiguous rows (vectorizes; the old
    // hand-major loop strided by `h`).
    let mut out: Vec<f32> = r.iter().map(|&x| x.max(0.0)).collect();
    let mut total = vec![0f32; h];
    for row in out.chunks_exact(h) {
        for (t, &x) in total.iter_mut().zip(row) {
            *t += x;
        }
    }
    let uniform = 1.0 / n_actions as f32;
    for row in out.chunks_exact_mut(h) {
        for (x, &t) in row.iter_mut().zip(&total) {
            *x = if t > 0.0 { *x / t } else { uniform };
        }
    }
    out
}

/// Map over a decision node's children: in parallel on the flop and turn
/// (native builds), sequentially on the river where subtrees are small.
/// Results come back in child order either way.
fn par_children<I, T, F>(it: I, parallel: bool, f: F) -> Vec<Vec<f32>>
where
    I: Iterator<Item = T>,
    T: Send,
    F: Fn(T) -> Vec<f32> + Sync + Send,
{
    #[cfg(feature = "parallel")]
    if parallel {
        let items: Vec<T> = it.collect();
        return items.into_par_iter().map(f).collect();
    }
    let _ = parallel;
    it.map(f).collect()
}

fn board_mask(board: &[u8]) -> u64 {
    board.iter().fold(0, |m, &c| m | 1 << c)
}

impl Solver {
    /// `swaps`: suit swaps with their combo permutations, from
    /// `iso::range_swaps` (the same list, in the same order, the tree was
    /// built with).
    pub fn new(board: &[u8], ranges: [&[f64]; 2], pot: f64, root: Node, swaps: &[([u8; 2], Vec<u16>)], compress: bool) -> Result<Solver, String> {
        Self::build(board, ranges, pot, root, swaps, compress, true)
    }

    /// A solver that holds no tree or storage, only hands and showdown
    /// tables, for evaluating `ranges` on a tree another solver built from
    /// the same spec (see `probe_evs`). `root` is that spec's tree, built
    /// afresh: it fixes the showdown indices and is then dropped.
    pub fn evaluator(board: &[u8], ranges: [&[f64]; 2], pot: f64, root: Node, swaps: &[([u8; 2], Vec<u16>)]) -> Result<Solver, String> {
        let mut s = Self::build(board, ranges, pot, root, swaps, false, false)?;
        s.root = Node::Chance { board_len: 0, children: vec![], iso: vec![] };
        Ok(s)
    }

    fn build(board: &[u8], ranges: [&[f64]; 2], pot: f64, mut root: Node, swaps: &[([u8; 2], Vec<u16>)], compress: bool, storage: bool) -> Result<Solver, String> {
        let hands = [Hands::new(ranges[0], board), Hands::new(ranges[1], board)];
        // combo -> hand index, per player (-1 = not in range)
        let pos: [Vec<i32>; 2] = [0, 1].map(|p| {
            let mut v = vec![-1i32; 1326];
            for (j, &c) in hands[p].combo.iter().enumerate() {
                v[c as usize] = j as i32;
            }
            v
        });
        let same = [0, 1].map(|p| hands[p].combo.iter().map(|&c| pos[1 - p][c as usize]).collect());
        let mut hand_perm = Vec::with_capacity(swaps.len());
        for (_, cp) in swaps {
            let perm = [0, 1].map(|p| hands[p].combo.iter().map(|&c| pos[p][cp[c as usize] as usize]).collect::<Vec<i32>>());
            // Exactly symmetric ranges map every in-range hand into the range.
            if perm.iter().flatten().any(|&j| j < 0) {
                return Err("a suit swap maps a hand outside the range".into());
            }
            hand_perm.push(perm.map(|v| v.into_iter().map(|j| j as u32).collect()));
        }
        let mut s = Solver { pot, hands, same, showdowns: Vec::new(), root: Node::Chance { board_len: 0, children: vec![], iso: vec![] }, iterations: 0, norm: 0.0, hand_perm, compress, storage, rake_rate: 0.0, rake_cap: 0.0 };
        if s.hands[0].len() == 0 || s.hands[1].len() == 0 {
            return Err("ranges are empty after removing board cards".into());
        }
        let w1: Vec<f32> = s.hands[1].w.clone();
        let cs = s.compat_sum(0, &w1);
        s.norm = s.hands[0].w.iter().zip(&cs).map(|(&a, &b)| a as f64 * b).sum();
        if s.norm <= 0.0 {
            return Err("every pair of hands shares a card; nothing to solve".into());
        }
        let mut index: HashMap<u64, u32> = HashMap::new();
        s.init(&mut root, &mut index);
        s.root = root;
        Ok(s)
    }

    fn init(&mut self, node: &mut Node, index: &mut HashMap<u64, u32>) {
        match node {
            Node::Terminal { showdown: true, board, sd, .. } => {
                let key = board_mask(board);
                *sd = match index.get(&key) {
                    Some(&i) => i,
                    None => {
                        let i = self.showdowns.len() as u32;
                        self.showdowns.push(self.showdown_table(board));
                        index.insert(key, i);
                        i
                    }
                };
                *board = Vec::new(); // only needed to build the table
            }
            Node::Terminal { .. } => {}
            Node::Chance { children, .. } => {
                for (_, c) in children.iter_mut() {
                    self.init(c, index);
                }
            }
            Node::Decision { player, actions, children, regret, strat, .. } => {
                if self.storage {
                    let n = actions.len() * self.hands[*player].len();
                    *regret = Store::zeros(n, self.compress, true);
                    *strat = Store::zeros(n, self.compress, false);
                }
                for c in children.iter_mut() {
                    self.init(c, index);
                }
            }
        }
    }

    fn showdown_table(&self, board: &[u8]) -> Showdown {
        let key = board_mask(board);
        let sorted = [0, 1].map(|p| {
            let h = &self.hands[p];
            let mut v: Vec<Entry> = (0..h.len())
                .filter(|&i| h.mask[i] & key == 0)
                .map(|i| {
                    let cards = [h.c1[i], h.c2[i], board[0], board[1], board[2], board[3], board[4]];
                    Entry { s: strength(&cards) + 1, i: i as u16, c1: h.c1[i], c2: h.c2[i] }
                })
                .collect();
            v.sort_unstable_by_key(|e| (e.s, e.i));
            v.insert(0, Entry { s: 0, i: 0, c1: 0, c2: 0 });
            v.push(Entry { s: u32::MAX, i: 0, c1: 0, c2: 0 });
            v
        });
        Showdown { key, sorted }
    }

    // ---------- terminals ----------

    fn compat_sum(&self, p: usize, r_opp: &[f32]) -> Vec<f64> {
        let (mine, opp) = (&self.hands[p], &self.hands[1 - p]);
        let mut per_card = [0f64; 52];
        let mut total = 0f64;
        for j in 0..opp.len() {
            let r = r_opp[j] as f64;
            total += r;
            per_card[opp.c1[j] as usize] += r;
            per_card[opp.c2[j] as usize] += r;
        }
        (0..mine.len())
            .map(|i| {
                let mut v = total - per_card[mine.c1[i] as usize] - per_card[mine.c2[i] as usize];
                let s = self.same[p][i];
                if s >= 0 {
                    v += r_opp[s as usize] as f64;
                }
                v
            })
            .collect()
    }

    /// `payoff` times the opponent reach compatible with each of p's hands
    /// (compat_sum fused with the scaling: one pass, one allocation).
    #[inline(never)]
    fn fold_values(&self, p: usize, r_opp: &[f32], payoff: f64) -> Vec<f32> {
        let (mine, opp) = (&self.hands[p], &self.hands[1 - p]);
        let mut per_card = [0f64; 64]; // & 63 below: no bounds checks
        let mut total = 0f64;
        for ((&r, &a), &b) in r_opp.iter().zip(&opp.c1).zip(&opp.c2) {
            if r == 0.0 {
                continue; // most deep-tree reach entries are zero
            }
            let r = r as f64;
            total += r;
            per_card[(a & 63) as usize] += r;
            per_card[(b & 63) as usize] += r;
        }
        if total == 0.0 {
            return vec![0f32; mine.len()];
        }
        let same = &self.same[p];
        mine.c1
            .iter()
            .zip(&mine.c2)
            .zip(same)
            .map(|((&a, &b), &sm)| {
                let mut v = total - per_card[(a & 63) as usize] - per_card[(b & 63) as usize];
                if sm >= 0 {
                    v += r_opp[sm as usize] as f64;
                }
                (payoff * v) as f32
            })
            .collect()
    }

    /// Take `rate` of each called pot as rake, at most `cap` bb. The winner
    /// gets the pot minus rake (folds included, as most postflop rake works).
    pub fn set_rake(&mut self, rate: f64, cap: f64) {
        self.rake_rate = rate.max(0.0);
        self.rake_cap = cap.max(0.0);
    }

    /// Rake on the called pot (an uncalled bet goes back before rake).
    fn rake(&self, inv: &[f64; 2]) -> f64 {
        (self.rake_rate * (self.pot + 2.0 * inv[0].min(inv[1]))).min(self.rake_cap)
    }

    #[inline(never)]
    fn terminal(&self, showdown: bool, folder: usize, inv: &[f64; 2], sd: u32, p: usize, r_opp: &[f32]) -> Vec<f32> {
        let o = 1 - p;
        let rake = self.rake(inv);
        if !showdown {
            let payoff = if folder == o { self.pot / 2.0 + inv[o] - rake } else { -(self.pot / 2.0 + inv[p]) };
            return self.fold_values(p, r_opp, payoff);
        }
        // No opponent hand gets here (common once the strategy stops taking a
        // line): every value is exactly zero, skip the sweeps.
        if r_opp.iter().all(|&r| r == 0.0) {
            return vec![0f32; self.hands[p].len()];
        }
        let sd = &self.showdowns[sd as usize];
        let (sm, so) = (&sd.sorted[p], &sd.sorted[o]);
        let mine = &sm[1..sm.len() - 1];
        // Win W - R, lose -W, tie -R/2 (W = what the loser put in, pot/2
        // + inv). That is (W - R/2)(win - lose) - (R/2) * (compatible
        // opponent reach): the sweeps below, then one fold-style pass.
        let win_amt = self.pot / 2.0 + inv[0] - rake / 2.0;
        let mut out = vec![0f32; self.hands[p].len()];

        // Card index & 63 lets the compiler drop bounds checks (cards < 52).
        // Ascending sweep: opponent hands strictly weaker -> win.
        let mut card = [0f64; 64];
        let mut total = 0f64;
        let mut j = 1;
        for e in mine {
            while so[j].s < e.s {
                let q = so[j];
                let r = r_opp[q.i as usize] as f64;
                if r != 0.0 {
                    total += r;
                    card[(q.c1 & 63) as usize] += r;
                    card[(q.c2 & 63) as usize] += r;
                }
                j += 1;
            }
            let w = total - card[(e.c1 & 63) as usize] - card[(e.c2 & 63) as usize];
            out[e.i as usize] = (win_amt * w) as f32;
        }
        // Descending sweep: opponent hands strictly stronger -> lose.
        card = [0f64; 64];
        total = 0.0;
        let mut j = so.len() - 2;
        for e in mine.iter().rev() {
            while so[j].s > e.s {
                let q = so[j];
                let r = r_opp[q.i as usize] as f64;
                if r != 0.0 {
                    total += r;
                    card[(q.c1 & 63) as usize] += r;
                    card[(q.c2 & 63) as usize] += r;
                }
                j -= 1;
            }
            let l = total - card[(e.c1 & 63) as usize] - card[(e.c2 & 63) as usize];
            out[e.i as usize] -= (win_amt * l) as f32;
        }
        if rake > 0.0 {
            for (x, r) in out.iter_mut().zip(self.fold_values(p, r_opp, -rake / 2.0)) {
                *x += r;
            }
        }
        out
    }

    fn mask_reach(&self, q: usize, r: &[f32], card: u8) -> Vec<f32> {
        let bit = 1u64 << card;
        r.iter().zip(&self.hands[q].mask).map(|(&x, &m)| if m & bit != 0 { 0.0 } else { x }).collect()
    }

    /// Sum child values, zeroing hands that hold the dealt card, then apply
    /// the exact deal weight 1/(N - 4). Cards in `iso` reuse a solved
    /// child's values through the suit swap's hand relabelling. The order
    /// is fixed (independent of thread scheduling), so runs are deterministic.
    fn combine_chance(&self, p: usize, board_len: usize, children: &[(u8, Node)], iso: &[(u8, usize, usize)], vals: Vec<Vec<f32>>) -> Vec<f32> {
        let mask = &self.hands[p].mask;
        let mut out = vec![0f64; self.hands[p].len()];
        for ((card, _), v) in children.iter().zip(&vals) {
            let bit = 1u64 << card;
            for ((o, &x), &m) in out.iter_mut().zip(v).zip(mask) {
                if m & bit == 0 {
                    *o += x as f64;
                }
            }
        }
        for &(card, from, k) in iso {
            let bit = 1u64 << card;
            let (v, perm) = (&vals[from], &self.hand_perm[k][p]);
            for (i, o) in out.iter_mut().enumerate() {
                if mask[i] & bit == 0 {
                    *o += v[perm[i] as usize] as f64;
                }
            }
        }
        let w = 1.0 / (52 - board_len - 4) as f64;
        out.into_iter().map(|x| (x * w) as f32).collect()
    }

    // ---------- CFR ----------

    /// `reach[q]` is player q's reach vector; returns p's counterfactual values.
    pub fn cfr(&self, node: &mut Node, p: usize, reach: [&[f32]; 2], d: &Discount) -> Vec<f32> {
        match node {
            Node::Terminal { showdown, folder, inv, sd, .. } => self.terminal(*showdown, *folder, inv, *sd, p, reach[1 - p]),
            Node::Chance { board_len, children, iso } => {
                let f = |(card, child): &mut (u8, Node)| {
                    let (r0, r1) = (self.mask_reach(0, reach[0], *card), self.mask_reach(1, reach[1], *card));
                    self.cfr(child, p, [&r0, &r1], d)
                };
                // Parallel natively; sequential in WASM. combine_chance sums
                // in a fixed order either way.
                #[cfg(feature = "parallel")]
                let vals: Vec<Vec<f32>> = children.par_iter_mut().map(f).collect();
                #[cfg(not(feature = "parallel"))]
                let vals: Vec<Vec<f32>> = children.iter_mut().map(f).collect();
                self.combine_chance(p, *board_len, children, iso, vals)
            }
            Node::Decision { player, actions, children, regret, strat, street, lock, .. } => {
                let a = *player;
                let na = actions.len();
                let h = self.hands[a].len();
                let mut sigma = regret_match(&regret.read(), na, h);
                if let Some(l) = lock {
                    l.apply(&mut sigma, h);
                }
                // Each child sees the acting player's reach times that action's row.
                let f = |(k, child): (usize, &mut Node)| {
                    let rk: Vec<f32> = reach[a].iter().zip(&sigma[k * h..(k + 1) * h]).map(|(&r, &s)| r * s).collect();
                    let mut r = reach;
                    r[a] = &rk;
                    self.cfr(child, p, r, d)
                };
                let vals: Vec<Vec<f32>> = par_children(children.iter_mut().enumerate(), *street < 5, f);
                if a == p {
                    let mut node_v = vec![0f32; h];
                    for k in 0..na {
                        for i in 0..h {
                            node_v[i] += sigma[k * h + i] * vals[k][i];
                        }
                    }
                    regret.update(d.t as u64, |rg| {
                        for (row, v) in rg.chunks_exact_mut(h).zip(&vals) {
                            for ((x, &vk), &nv) in row.iter_mut().zip(v).zip(&node_v) {
                                *x = *x * if *x > 0.0 { d.pos } else { d.neg } + vk - nv;
                            }
                        }
                    });
                    strat.update(d.t as u64, |st| {
                        for (row, sg) in st.chunks_exact_mut(h).zip(sigma.chunks_exact(h)) {
                            for ((x, &s), &r) in row.iter_mut().zip(sg).zip(reach[p]) {
                                *x = *x * d.strat + r * s;
                            }
                        }
                    });
                    node_v
                } else {
                    let mut out = vec![0f32; self.hands[p].len()];
                    for v in vals {
                        for (x, y) in out.iter_mut().zip(v) {
                            *x += y;
                        }
                    }
                    out
                }
            }
        }
    }

    pub fn iterate(&mut self) {
        self.iterations += 1;
        let d = Discount::at(self.iterations);
        let mut root = std::mem::replace(&mut self.root, Node::Chance { board_len: 0, children: vec![], iso: vec![] });
        let (w0, w1) = (self.hands[0].w.clone(), self.hands[1].w.clone());
        for p in 0..2 {
            self.cfr(&mut root, p, [&w0, &w1], &d);
        }
        self.root = root;
    }

    // ---------- evaluation ----------

    pub fn average_strategy(strat: &[f32], na: usize, h: usize) -> Vec<f32> {
        regret_match(strat, na, h)
    }

    fn value(&self, node: &Node, p: usize, reach: [&[f32]; 2], br: bool) -> Vec<f32> {
        match node {
            Node::Terminal { showdown, folder, inv, sd, .. } => self.terminal(*showdown, *folder, inv, *sd, p, reach[1 - p]),
            Node::Chance { board_len, children, iso } => {
                let f = |(card, child): &(u8, Node)| {
                    let (r0, r1) = (self.mask_reach(0, reach[0], *card), self.mask_reach(1, reach[1], *card));
                    self.value(child, p, [&r0, &r1], br)
                };
                #[cfg(feature = "parallel")]
                let vals: Vec<Vec<f32>> = children.par_iter().map(f).collect();
                #[cfg(not(feature = "parallel"))]
                let vals: Vec<Vec<f32>> = children.iter().map(f).collect();
                self.combine_chance(p, *board_len, children, iso, vals)
            }
            Node::Decision { player, actions, children, strat, street, lock, .. } => {
                let a = *player;
                let na = actions.len();
                let h = self.hands[a].len();
                // A best response at its own unlocked node never reads the
                // strategy (a probe evaluator has none stored there).
                let mut sigma = if a == p && br && lock.is_none() { Vec::new() } else { Self::average_strategy(&strat.read(), na, h) };
                if let Some(l) = lock {
                    l.apply(&mut sigma, h);
                }
                let hp = self.hands[p].len();
                let f = |(k, child): (usize, &Node)| {
                    if a == p {
                        return self.value(child, p, reach, br);
                    }
                    let rk: Vec<f32> = reach[a].iter().zip(&sigma[k * h..(k + 1) * h]).map(|(&r, &s)| r * s).collect();
                    let mut r = reach;
                    r[a] = &rk;
                    self.value(child, p, r, br)
                };
                let vals: Vec<Vec<f32>> = par_children(children.iter().enumerate(), *street < 5, f);
                // A best response can't deviate where the hand is locked: those
                // hands play the locked strategy, the rest take the max.
                let locked = |i: usize| lock.as_ref().is_some_and(|l| l.locked[i]);
                let mut out: Vec<f32> = (0..hp)
                    .map(|i| if a == p && br && !locked(i) { f32::NEG_INFINITY } else { 0.0 })
                    .collect();
                for (k, v) in vals.into_iter().enumerate() {
                    if a != p {
                        for (x, y) in out.iter_mut().zip(v) {
                            *x += y;
                        }
                    } else {
                        for i in 0..hp {
                            if br && !locked(i) {
                                out[i] = out[i].max(v[i]);
                            } else {
                                out[i] += sigma[k * h + i] * v[i];
                            }
                        }
                    }
                }
                out
            }
        }
    }

    /// Each player's EV per hand at `node` (average strategies), given the
    /// players' reach on arriving there: counterfactual value divided by the
    /// opponent reach compatible with the hand. Same zero-sum convention as
    /// `ev()` (relative to owning half the starting pot). NaN when no
    /// opponent hand can be there, or the hand itself never gets there.
    pub fn hand_evs(&self, node: &Node, reach: [&[f32]; 2]) -> [Vec<f32>; 2] {
        [0, 1].map(|p| self.per_hand(node, p, reach, false))
    }

    /// Value per hand (`br`: best-response value) divided by the compatible
    /// opponent reach; NaN where the hand or every opponent hand is absent.
    fn per_hand(&self, node: &Node, p: usize, reach: [&[f32]; 2], br: bool) -> Vec<f32> {
        let v = self.value(node, p, reach, br);
        let w = self.compat_sum(p, reach[1 - p]);
        v.iter()
            .zip(&w)
            .zip(reach[p])
            .map(|((&x, &c), &own)| if c > 0.0 && own > 0.0 { (x as f64 / c) as f32 } else { f32::NAN })
            .collect()
    }

    /// Run by an `evaluator` (self) on `solved`'s tree: each of player p's
    /// hands in the evaluator's range, best-responding from the root to the
    /// opponent's average strategy in `solved` (which never adapts to it).
    /// EV per hand, same convention as `hand_evs`. The opponent's hands must
    /// match `solved`'s, and both must have built the same tree; the
    /// evaluator's own range is free, so it can hold hands `solved` never
    /// played (a hand's EV if added to the range at a tiny weight).
    pub fn probe_evs(&self, solved: &Solver, p: usize) -> Result<Vec<f32>, String> {
        let o = 1 - p;
        if self.hands[o].combo != solved.hands[o].combo || self.hands[o].w != solved.hands[o].w {
            return Err("probe: the opponent's range differs from the solved one".into());
        }
        if self.showdowns.len() != solved.showdowns.len() || self.showdowns.iter().zip(&solved.showdowns).any(|(a, b)| a.key != b.key) {
            return Err("probe: the evaluator's tree differs from the solved one".into());
        }
        if self.hand_perm.len() != solved.hand_perm.len() {
            return Err("probe: the evaluator's suit swaps differ from the solved one's".into());
        }
        let mut reach = [&self.hands[0].w[..], &self.hands[1].w[..]];
        reach[o] = &solved.hands[o].w;
        Ok(self.per_hand(&solved.root, p, reach, true))
    }

    fn expected(&self, p: usize, br: bool) -> f64 {
        let v = self.value(&self.root, p, [&self.hands[0].w, &self.hands[1].w], br);
        self.hands[p].w.iter().zip(&v).map(|(&w, &x)| w as f64 * x as f64).sum::<f64>() / self.norm
    }

    pub fn ev(&self) -> [f64; 2] {
        [self.expected(0, false), self.expected(1, false)]
    }

    /// (BR values, mean BR gain in bb, as % of pot)
    pub fn exploitability(&self) -> ([f64; 2], f64, f64) {
        let br = [self.expected(0, true), self.expected(1, true)];
        // Mean gain from best-responding. Without rake the game is zero-sum
        // (EVs sum to 0), so the EV passes can be skipped.
        let e = if self.rake_rate > 0.0 && self.rake_cap > 0.0 {
            let ev = self.ev();
            (br[0] - ev[0] + br[1] - ev[1]) / 2.0
        } else {
            (br[0] + br[1]) / 2.0
        };
        (br, e, 100.0 * e / self.pot)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::Session;
    use crate::cards::parse_board;

    /// Deterministic pseudo-random weights in [0, 1), with some zeros.
    fn weights(seed: u64, n: usize) -> Vec<f64> {
        let mut x = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (0..n)
            .map(|_| {
                x = x.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                let u = (x >> 40) as f64 / (1u64 << 24) as f64;
                if u < 0.3 { 0.0 } else { u }
            })
            .collect()
    }

    fn session(board: &str, oop: &[f64], ip: &[f64], extra: &str) -> Session {
        let spec = format!(
            r#"{{"board":"{board}","pot":10,"stack":45,"oop":{:?},"ip":{:?},
            "bet_tree":{{"streets":{{"flop":{{"bets":[0.5],"raises":[]}},"turn":{{"bets":[0.5],"raises":[]}},
            "river":{{"bets":[0.5],"raises":[2.5],"bet_all_in":true}}}},"max_raises":1}},
            "iterations":1000,"report_every":20{extra}}}"#,
            oop, ip
        );
        Session::new(&spec).unwrap()
    }

    /// O(H^2) reference for one showdown: win W - R, lose -W, tie -R/2,
    /// against every opponent hand that shares no card.
    fn naive_showdown(s: &Solver, board: &[u8], p: usize, r_opp: &[f32], w: f64, rake: f64) -> Vec<f64> {
        let (mine, opp) = (&s.hands[p], &s.hands[1 - p]);
        let st = |c1: u8, c2: u8| strength(&[c1, c2, board[0], board[1], board[2], board[3], board[4]]);
        (0..mine.len())
            .map(|i| {
                let si = st(mine.c1[i], mine.c2[i]);
                (0..opp.len())
                    .filter(|&j| mine.mask[i] & opp.mask[j] == 0)
                    .map(|j| {
                        let sj = st(opp.c1[j], opp.c2[j]);
                        let pay = if si > sj { w - rake } else if si < sj { -w } else { -rake / 2.0 };
                        pay * r_opp[j] as f64
                    })
                    .sum()
            })
            .collect()
    }

    #[test]
    fn showdown_and_fold_match_brute_force() {
        let board = parse_board("Kh9d5c2sJh").unwrap();
        for (seed, rake) in [(1u64, 0.0), (2, 0.05), (3, 0.2)] {
            let (w0, w1) = (weights(seed, 1326), weights(seed + 100, 1326));
            let mut ses = session("Kh9d5c2sJh", &w0, &w1, "");
            ses.solver.set_rake(rake, 3.0);
            let s = &ses.solver;
            for p in 0..2 {
                let r_opp: Vec<f32> = weights(seed + 7 + p as u64, s.hands[1 - p].len()).iter().map(|&x| x as f32).collect();
                let inv = [6.0, 6.0];
                let r = s.rake(&inv);
                let got = s.terminal(true, 0, &inv, 0, p, &r_opp);
                let want = naive_showdown(s, &board, p, &r_opp, 5.0 + 6.0, r);
                for (g, w) in got.iter().zip(&want) {
                    assert!((*g as f64 - w).abs() < 1e-3 * (1.0 + w.abs()), "showdown p{p} rake {rake}: {g} vs {w}");
                }
                // Fold: opponent folded after putting in 2 (bettor had 6).
                let inv = [if p == 0 { 6.0 } else { 2.0 }, if p == 0 { 2.0 } else { 6.0 }];
                let got = s.terminal(false, 1 - p, &inv, 0, p, &r_opp);
                let pay = 5.0 + 2.0 - s.rake(&inv);
                let (mine, opp) = (&s.hands[p], &s.hands[1 - p]);
                for i in 0..mine.len() {
                    let want: f64 = (0..opp.len()).filter(|&j| mine.mask[i] & opp.mask[j] == 0).map(|j| pay * r_opp[j] as f64).sum();
                    assert!((got[i] as f64 - want).abs() < 1e-3 * (1.0 + want.abs()), "fold p{p}");
                }
            }
        }
    }

    #[test]
    fn regret_matching_and_discounts() {
        // 2 actions x 3 hands: positive part normalized; all-negative -> uniform.
        let s = regret_match(&[1.0, -1.0, 0.0, 3.0, -2.0, 0.0], 2, 3);
        assert_eq!(s, vec![0.25, 0.5, 0.5, 0.75, 0.5, 0.5]);
        let d1 = Discount::at(1);
        assert_eq!((d1.pos, d1.neg, d1.strat), (0.0, 0.5, 0.0));
        // Strategy sums restart at t = 4^k.
        assert_eq!(Discount::at(4).strat, 0.0);
        assert_eq!(Discount::at(16).strat, 0.0);
        assert!(Discount::at(10).strat > 0.0 && Discount::at(10).strat < 1.0);
        let d = Discount::at(100);
        assert!(d.pos > 0.99 && d.pos < 1.0);
    }

    #[test]
    fn isomorphism_matches_solving_every_card() {
        let w = vec![1.0; 1326]; // symmetric ranges: every suit swap qualifies
        let mut on = session("Kh9h5c2c", &w, &w, "");
        let mut off = session("Kh9h5c2c", &w, &w, r#","isomorphism":false"#);
        assert!(on.stats.decision < off.stats.decision);
        on.step(5);
        off.step(5);
        let (a, b) = (on.solver.ev(), off.solver.ev());
        assert!((a[0] - b[0]).abs() < 1e-4, "{a:?} vs {b:?}");
    }

    #[test]
    fn preview_is_the_outputs_root_node() {
        let (w0, w1) = (weights(7, 1326), weights(8, 1326));
        let mut s = session("Kh9d5c2sJh", &w0, &w1, r#","node_details":true"#);
        s.step(30);
        let p: serde_json::Value = serde_json::from_str(&s.preview_json()).unwrap();
        let o: serde_json::Value = serde_json::from_str(&s.output_json(0.0)).unwrap();
        let nodes = p["nodes"].as_array().unwrap();
        assert_eq!(nodes.len(), 1);
        let root = &o["nodes"][0];
        for k in ["path", "player", "actions", "strategy"] {
            assert_eq!(nodes[0][k], root[k], "{k}");
        }
        assert!(nodes[0].get("ev").is_none(), "preview skips the EV pass");
        assert_eq!(p["hands"], o["hands"]);
        assert_eq!(p["iterations"], o["iterations"]);
    }

    #[test]
    fn checkpoint_round_trip() {
        let (w0, w1) = (weights(5, 1326), weights(6, 1326));
        for extra in ["", r#","compress":true"#] {
            let mut a = session("Kh9d5c2s", &w0, &w1, extra);
            a.step(7);
            let ck = a.checkpoint();
            let mut b = session("Kh9d5c2s", &w0, &w1, extra);
            b.load_checkpoint(&ck).unwrap();
            assert_eq!(b.solver.iterations, 7);
            a.step(3);
            b.step(3);
            assert_eq!(a.solver.ev(), b.solver.ev());
            let mut other = session("Kh9d5c2s", &w1, &w0, extra);
            assert!(other.load_checkpoint(&ck).is_err());
            assert!(b.load_checkpoint(&ck[..ck.len() - 1]).is_err());
        }
    }

    /// A probe's EV for hands the solver played equals the solver's own
    /// best-response value for them (other probe hands don't matter: a
    /// best response is per hand); hands it never played get finite EVs.
    #[test]
    fn probe_matches_best_response_and_scores_new_hands() {
        let cards = crate::cards::combos();
        // Ranges built from ranks only, so the suit swaps on this board apply.
        let high = |c: usize| (cards[c].0 % 13).max(cards[c].1 % 13) >= 8;
        let ip: Vec<f64> = (0..1326).map(|c| if high(c) { 1.0 } else { 0.0 }).collect();
        let oop = vec![1.0; 1326];
        let all = format!(r#","probe":{{"player":1,"range":{:?}}}"#, vec![0.01f64; 1326]);
        for board in ["Kh9h5c2c", "Kh9d5c2sJh"] {
            let mut s = session(board, &oop, &ip, &all);
            s.step(40);
            let (_, ev_solver) = s.probe.as_ref().unwrap();
            let probe = ev_solver.probe_evs(&s.solver, 1).unwrap();
            let w = [&s.solver.hands[0].w[..], &s.solver.hands[1].w[..]];
            let br = s.solver.per_hand(&s.solver.root, 1, w, true);
            let at: HashMap<u16, f32> = ev_solver.hands[1].combo.iter().copied().zip(probe.iter().copied()).collect();
            for (c, b) in s.solver.hands[1].combo.iter().zip(&br) {
                let g = at[c];
                assert!((g - b).abs() < 1e-4 * (1.0 + b.abs()), "{board} combo {c}: probe {g} vs br {b}");
            }
            assert!(ev_solver.hands[1].len() > s.solver.hands[1].len());
            assert!(probe.iter().all(|x| x.is_finite()), "{board}: every probe hand can be there");
            let o: serde_json::Value = serde_json::from_str(&s.output_json(0.0)).unwrap();
            assert_eq!(o["probe"]["hands"].as_array().unwrap().len(), ev_solver.hands[1].len());
            assert!(o["probe"]["equity"].as_array().unwrap().iter().all(|e| e.as_f64().is_some_and(|e| (0.0..=1.0).contains(&e))));
        }
    }

    #[test]
    fn probe_rejects_what_it_cant_evaluate() {
        let w = vec![1.0; 1326];
        let spec = |extra: &str| {
            format!(
                r#"{{"board":"Kh9h5c2c","pot":10,"stack":45,"oop":{w:?},"ip":{w:?},
                "bet_tree":{{"streets":{{"flop":{{"bets":[0.5],"raises":[]}},"turn":{{"bets":[0.5],"raises":[]}},
                "river":{{"bets":[0.5],"raises":[]}}}},"max_raises":1}},"iterations":10{extra}}}"#
            )
        };
        // Not symmetric under the board's d<->s swap: drops 2d3d (combo
        // 585) but keeps 2s3s.
        let mut lop = vec![1.0; 1326];
        lop[585] = 0.0;
        let bad = [
            format!(r#","probe":{{"player":1,"range":{lop:?}}}"#),
            format!(r#","probe":{{"player":2,"range":{w:?}}}"#),
            format!(r#","probe":{{"player":1,"range":"AA"}},"locks":[{{"path":"","strategy":[{w:?},{:?}]}}]"#, vec![0.0; 1326]),
        ];
        for extra in bad {
            assert!(Session::new(&spec(&extra)).is_err(), "{extra:.60}");
        }
        assert!(Session::new(&spec(r#","probe":{"player":0,"range":"22+, A2s+"}"#)).is_ok());
    }

    #[test]
    fn zero_sum_values_and_exploitability_fall() {
        let w = vec![1.0; 1326];
        let mut s = session("Kh9d5c2sJh", &w, &weights(9, 1326), "");
        let e0 = s.solver.exploitability().1;
        s.step(200);
        let ev = s.solver.ev();
        assert!((ev[0] + ev[1]).abs() < 1e-4);
        let e1 = s.solver.exploitability().1;
        assert!(e1 < e0 / 20.0, "{e0} -> {e1}");
    }
}
