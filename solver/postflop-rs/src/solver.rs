//! Range-vs-range Discounted CFR with exact best response. A port of
//! `poker_solver/postflop/solver.py` with the same update order, so a run of
//! N iterations matches the Python reference up to f32 rounding.
//!
//! Differences from the reference are performance only:
//! - showdowns use an O(H) two-pointer sweep over hands sorted by strength
//!   with a 52-entry per-card blocker sum, instead of (52, H) prefix sums;
//! - chance-node children are traversed in parallel (rayon);
//! - a dealt card that is a suit-swapped copy of another is not solved;
//!   its values are read from the other child with hands relabelled
//!   (see iso.rs);
//! - regrets and strategy sums are stored as f32.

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

/// Per 5-card board: each player's unblocked hands sorted by strength.
struct Showdown {
    sorted: [Vec<(u32, u32)>; 2],
}

pub struct Discount {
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
    showdowns: HashMap<u64, Showdown>,
    pub root: Node,
    pub iterations: u32,
    norm: f64,
    /// Per suit swap (same order as the tree builder's), per player: hand
    /// index -> index of the swapped hand.
    hand_perm: Vec<[Vec<u32>; 2]>,
    compress: bool,
}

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

fn board_mask(board: &[u8]) -> u64 {
    board.iter().fold(0, |m, &c| m | 1 << c)
}

impl Solver {
    pub fn new(board: &[u8], ranges: [&[f64]; 2], pot: f64, mut root: Node, swaps: &[[u8; 2]], compress: bool) -> Result<Solver, String> {
        let hands = [Hands::new(ranges[0], board), Hands::new(ranges[1], board)];
        let mut same: [Vec<i32>; 2] = [vec![], vec![]];
        for p in 0..2 {
            let pos: HashMap<u16, i32> =
                hands[1 - p].combo.iter().enumerate().map(|(j, &c)| (c, j as i32)).collect();
            same[p] = hands[p].combo.iter().map(|c| *pos.get(c).unwrap_or(&-1)).collect();
        }
        let mut s = Solver { pot, hands, same, showdowns: HashMap::new(), root: Node::Chance { board_len: 0, children: vec![], iso: vec![] }, iterations: 0, norm: 0.0, hand_perm: vec![], compress };
        if s.hands[0].len() == 0 || s.hands[1].len() == 0 {
            return Err("ranges are empty after removing board cards".into());
        }
        for &sw in swaps {
            let cp = crate::iso::combo_perm(sw);
            let mut pair: [Vec<u32>; 2] = [vec![], vec![]];
            for p in 0..2 {
                let h = &s.hands[p];
                let pos: HashMap<u16, u32> = h.combo.iter().enumerate().map(|(j, &c)| (c, j as u32)).collect();
                for &c in &h.combo {
                    pair[p].push(*pos.get(&cp[c as usize]).ok_or("a suit swap maps a hand outside the range")?);
                }
            }
            s.hand_perm.push(pair);
        }
        let w1: Vec<f32> = s.hands[1].w.clone();
        let cs = s.compat_sum(0, &w1);
        s.norm = s.hands[0].w.iter().zip(&cs).map(|(&a, &b)| a as f64 * b).sum();
        if s.norm <= 0.0 {
            return Err("every pair of hands shares a card; nothing to solve".into());
        }
        let mut boards = Vec::new();
        s.init(&mut root, &mut boards);
        for b in boards {
            s.add_showdown(&b);
        }
        s.root = root;
        Ok(s)
    }

    fn init(&self, node: &mut Node, boards: &mut Vec<Vec<u8>>) {
        match node {
            Node::Terminal { showdown: true, board, .. } => {
                boards.push(board.clone());
            }
            Node::Terminal { .. } => {}
            Node::Chance { children, .. } => {
                for (_, c) in children.iter_mut() {
                    self.init(c, boards);
                }
            }
            Node::Decision { player, actions, children, regret, strat, .. } => {
                let n = actions.len() * self.hands[*player].len();
                *regret = Store::zeros(n, self.compress, true);
                *strat = Store::zeros(n, self.compress, false);
                for c in children.iter_mut() {
                    self.init(c, boards);
                }
            }
        }
    }

    fn add_showdown(&mut self, board: &[u8]) {
        let key = board_mask(board);
        if self.showdowns.contains_key(&key) {
            return;
        }
        let sorted = [0, 1].map(|p| {
            let h = &self.hands[p];
            let mut v: Vec<(u32, u32)> = (0..h.len())
                .filter(|&i| h.mask[i] & key == 0)
                .map(|i| {
                    let cards = [h.c1[i], h.c2[i], board[0], board[1], board[2], board[3], board[4]];
                    (strength(&cards), i as u32)
                })
                .collect();
            v.sort_unstable();
            v
        });
        self.showdowns.insert(key, Showdown { sorted });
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

    fn terminal(&self, showdown: bool, folder: usize, inv: &[f64; 2], board: &[u8], p: usize, r_opp: &[f32]) -> Vec<f32> {
        let o = 1 - p;
        if !showdown {
            let payoff = if folder == o { self.pot / 2.0 + inv[o] } else { -(self.pot / 2.0 + inv[p]) };
            return self.compat_sum(p, r_opp).iter().map(|v| (payoff * v) as f32).collect();
        }
        let sd = &self.showdowns[&board_mask(board)];
        let (mine, opp) = (&self.hands[p], &self.hands[o]);
        let (sm, so) = (&sd.sorted[p], &sd.sorted[o]);
        let win_amt = self.pot / 2.0 + inv[0];
        let mut out = vec![0f32; mine.len()];
        let mut win = vec![0f64; sm.len()];

        // Ascending sweep: opponent hands strictly weaker.
        let mut card = [0f64; 52];
        let mut total = 0f64;
        let mut j = 0;
        for (k, &(s, i)) in sm.iter().enumerate() {
            while j < so.len() && so[j].0 < s {
                let q = so[j].1 as usize;
                let r = r_opp[q] as f64;
                total += r;
                card[opp.c1[q] as usize] += r;
                card[opp.c2[q] as usize] += r;
                j += 1;
            }
            let i = i as usize;
            win[k] = total - card[mine.c1[i] as usize] - card[mine.c2[i] as usize];
        }
        // Descending sweep: opponent hands strictly stronger.
        card = [0f64; 52];
        total = 0.0;
        let mut j = so.len();
        for (k, &(s, i)) in sm.iter().enumerate().rev() {
            while j > 0 && so[j - 1].0 > s {
                let q = so[j - 1].1 as usize;
                let r = r_opp[q] as f64;
                total += r;
                card[opp.c1[q] as usize] += r;
                card[opp.c2[q] as usize] += r;
                j -= 1;
            }
            let i = i as usize;
            let lose = total - card[mine.c1[i] as usize] - card[mine.c2[i] as usize];
            out[i] = (win_amt * (win[k] - lose)) as f32;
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
            Node::Terminal { showdown, folder, inv, board } => self.terminal(*showdown, *folder, inv, board, p, reach[1 - p]),
            Node::Chance { board_len, children, iso } => {
                let f = |(card, child): &mut (u8, Node)| {
                    let (r0, r1) = (self.mask_reach(0, reach[0], *card), self.mask_reach(1, reach[1], *card));
                    self.cfr(child, p, [&r0, &r1], d)
                };
                // Parallel natively; sequential in WASM. Summation order is the
                // same either way (combine_chance sums in card order).
                #[cfg(feature = "parallel")]
                let vals: Vec<Vec<f32>> = children.par_iter_mut().map(f).collect();
                #[cfg(not(feature = "parallel"))]
                let vals: Vec<Vec<f32>> = children.iter_mut().map(f).collect();
                self.combine_chance(p, *board_len, children, iso, vals)
            }
            Node::Decision { player, actions, children, regret, strat, .. } => {
                let a = *player;
                let na = actions.len();
                let h = self.hands[a].len();
                let mut rg = regret.load();
                let sigma = regret_match(&rg, na, h);
                if a == p {
                    let mut vals: Vec<Vec<f32>> = Vec::with_capacity(na);
                    for (k, child) in children.iter_mut().enumerate() {
                        let rp: Vec<f32> = (0..h).map(|i| reach[p][i] * sigma[k * h + i]).collect();
                        let mut r = reach;
                        r[p] = &rp;
                        vals.push(self.cfr(child, p, r, d));
                    }
                    let mut node_v = vec![0f32; h];
                    for k in 0..na {
                        for i in 0..h {
                            node_v[i] += sigma[k * h + i] * vals[k][i];
                        }
                    }
                    let mut st = strat.load();
                    for k in 0..na {
                        for i in 0..h {
                            let idx = k * h + i;
                            let old = rg[idx];
                            rg[idx] = old * if old > 0.0 { d.pos } else { d.neg } + vals[k][i] - node_v[i];
                            st[idx] = st[idx] * d.strat + reach[p][i] * sigma[idx];
                        }
                    }
                    regret.save(rg);
                    strat.save(st);
                    node_v
                } else {
                    let mut out = vec![0f32; self.hands[p].len()];
                    for (k, child) in children.iter_mut().enumerate() {
                        let ro: Vec<f32> = (0..h).map(|i| reach[a][i] * sigma[k * h + i]).collect();
                        let mut r = reach;
                        r[a] = &ro;
                        let v = self.cfr(child, p, r, d);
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
            Node::Terminal { showdown, folder, inv, board } => self.terminal(*showdown, *folder, inv, board, p, reach[1 - p]),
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
            Node::Decision { player, actions, children, strat, .. } => {
                let a = *player;
                let na = actions.len();
                let h = self.hands[a].len();
                let sigma = Self::average_strategy(&strat.load(), na, h);
                let hp = self.hands[p].len();
                let mut out = vec![if a == p && br { f32::NEG_INFINITY } else { 0.0 }; hp];
                for (k, child) in children.iter().enumerate() {
                    if a != p {
                        let ro: Vec<f32> = (0..h).map(|i| reach[a][i] * sigma[k * h + i]).collect();
                        let mut r = reach;
                        r[a] = &ro;
                        for (x, y) in out.iter_mut().zip(self.value(child, p, r, br)) {
                            *x += y;
                        }
                    } else {
                        let v = self.value(child, p, reach, br);
                        for i in 0..hp {
                            if br {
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
        let e = (br[0] + br[1]) / 2.0;
        (br, e, 100.0 * e / self.pot)
    }
}
