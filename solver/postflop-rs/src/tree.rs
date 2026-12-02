//! Bet tree config and public tree builder. A line-for-line port of
//! `poker_solver/postflop/tree.py`: same legal actions, same labels, same
//! starting-street paths, so the two solvers walk identical trees.

use serde::Deserialize;
use std::collections::HashMap;

const EPS: f64 = 1e-9;

#[derive(Deserialize, Clone, Debug)]
pub struct StreetSizes {
    pub bets: Vec<f64>,
    pub raises: Vec<f64>,
    #[serde(default)]
    pub bet_all_in: bool,
    /// Also bet the geometric size: the same pot fraction on this and every
    /// later street gets the stacks all in by the river.
    #[serde(default)]
    pub geometric: bool,
    /// OOP's lead sizes on the turn/river when IP made the last bet or raise
    /// on the previous street (a "donk" bet). They replace every lead option
    /// there (`bets`, `geometric`, `bet_all_in`, `all_in_spr`). None = lead
    /// as usual; empty = OOP can only check there.
    #[serde(default)]
    pub donk: Option<Vec<f64>>,
    /// Offer all-in as a raise alongside the sized raises (a sized raise that
    /// reaches the stack is all-in either way). Default true; with no sized
    /// raises and this false, the street has no raises at all.
    #[serde(default = "yes")]
    pub raise_all_in: bool,
}

fn yes() -> bool {
    true
}

#[derive(Deserialize, Clone, Debug)]
pub struct BetTree {
    pub streets: HashMap<String, StreetSizes>,
    pub max_raises: u32,
    /// Offer an all-in bet whenever the stack behind is at most this many
    /// pots (stack-to-pot ratio). None = only where `bet_all_in` says.
    #[serde(default)]
    pub all_in_spr: Option<f64>,
    /// Turn a bet or raise into all-in when, once called, the stack behind
    /// would be at most this many pots. None = never.
    #[serde(default)]
    pub force_all_in_spr: Option<f64>,
}

fn street_name(board_len: usize) -> &'static str {
    match board_len {
        3 => "flop",
        4 => "turn",
        _ => "river",
    }
}

/// A node-locked strategy: `sigma[action * H + hand]` for the acting
/// player's hands; only hands with `locked[hand]` use it, the rest are
/// solved as usual.
pub struct Lock {
    pub sigma: Vec<f32>,
    pub locked: Vec<bool>,
}

impl Lock {
    /// Overwrite the locked hands' rows of `sigma` (actions x `h` hands).
    pub fn apply(&self, sigma: &mut [f32], h: usize) {
        for (row, lrow) in sigma.chunks_exact_mut(h).zip(self.sigma.chunks_exact(h)) {
            for ((x, &l), &on) in row.iter_mut().zip(lrow).zip(&self.locked) {
                if on {
                    *x = l;
                }
            }
        }
    }
}

pub enum Node {
    Terminal {
        showdown: bool,
        folder: usize,
        inv: [f64; 2],
        board: Vec<u8>,
        /// Showdown table index, assigned by the solver.
        sd: u32,
    },
    Chance {
        board_len: usize,
        /// One child per dealt card, except cards covered by `iso`.
        children: Vec<(u8, Node)>,
        /// Cards whose subtree is a suit-swapped copy of another child:
        /// (card, index into `children`, index into the builder's `swaps`).
        iso: Vec<(u8, usize, usize)>,
    },
    Decision {
        player: usize,
        actions: Vec<String>,
        children: Vec<Node>,
        /// Board size at this node (3 flop, 4 turn, 5 river).
        street: u8,
        path: String,
        /// Action history; only set on the starting street (empty after a
        /// chance node) to save memory on large trees.
        /// Filled by the solver: [action][hand], row-major.
        regret: crate::store::Store,
        strat: crate::store::Store,
        /// Node lock (starting street only; see api::LockSpec).
        lock: Option<Lock>,
    },
}

#[derive(Clone)]
struct State {
    board: Vec<u8>,
    inv: [f64; 2],
    street_inv: [f64; 2],
    to_act: usize,
    n_bets: u32,
    checked: bool,
    path: String,
    /// Who made the last bet or raise this street, and on the previous one.
    aggressor: Option<usize>,
    prev_aggressor: Option<usize>,
}

pub struct Builder<'a> {
    pub pot: f64,
    pub stack: f64,
    pub bt: &'a BetTree,
    pub start_len: usize,
    /// Suit transpositions under which both ranges and the starting board
    /// are invariant (see `iso::range_swaps`). A dealt card is solved once per class of cards
    /// that a swap fixing the board maps onto each other. Empty = no sharing.
    pub swaps: &'a [[u8; 2]],
}

/// Python's f"{x:.2f}".rstrip("0").rstrip(".")
fn fmt(x: f64) -> String {
    let s = format!("{x:.2}");
    let s = s.trim_end_matches('0');
    s.trim_end_matches('.').to_string()
}

impl<'a> Builder<'a> {
    pub fn build(&self, board: &[u8]) -> Node {
        self.decision(State {
            board: board.to_vec(),
            inv: [0.0; 2],
            street_inv: [0.0; 2],
            to_act: 0,
            n_bets: 0,
            checked: false,
            path: String::new(),
            aggressor: None,
            prev_aggressor: None,
        })
    }

    fn actions(&self, s: &State) -> Vec<(String, f64)> {
        let (p, o) = (s.to_act, 1 - s.to_act);
        let sizes = &self.bt.streets[street_name(s.board.len())];
        let remaining = self.stack - s.inv[p];
        let facing = s.street_inv[o] - s.street_inv[p];
        let mut out: Vec<(String, f64)> = Vec::new();
        let mut amounts: Vec<f64> = Vec::new();

        let force_spr = self.bt.force_all_in_spr;
        let mut add_aggr = |add: f64, out: &mut Vec<(String, f64)>| {
            let mut add = add.min(remaining);
            // Called, would this leave a tiny stack behind? Then just jam.
            if let Some(x) = force_spr {
                let invested = s.inv[p] + add;
                if self.stack - invested <= x * (self.pot + 2.0 * invested) + EPS {
                    add = remaining;
                }
            }
            if add <= facing + EPS || amounts.iter().any(|a| (add - a).abs() < 1e-6) {
                return;
            }
            amounts.push(add);
            let to = s.street_inv[p] + add;
            let label = if add >= remaining - EPS {
                format!("a{}", fmt(to))
            } else if facing <= EPS {
                format!("b{}", fmt(to))
            } else {
                format!("r{}", fmt(to))
            };
            out.push((label, add));
        };

        if facing <= EPS {
            out.push(("x".into(), 0.0));
            let cur_pot = self.pot + s.inv[0] + s.inv[1];
            // OOP leading into last street's aggressor uses the donk sizes.
            let donk = p == 0 && s.n_bets == 0 && !s.checked && s.prev_aggressor == Some(1);
            let (bets, extras) = match (&sizes.donk, donk) {
                (Some(d), true) => (d, false),
                _ => (&sizes.bets, true),
            };
            for &f in bets {
                add_aggr((f * cur_pot).max(1.0), &mut out);
            }
            if extras && sizes.geometric {
                let streets_left = (6 - s.board.len()) as f64;
                let f = ((1.0 + 2.0 * remaining / cur_pot).powf(1.0 / streets_left) - 1.0) / 2.0;
                add_aggr((f * cur_pot).max(1.0), &mut out);
            }
            if extras && (sizes.bet_all_in || self.bt.all_in_spr.is_some_and(|x| remaining <= x * cur_pot + EPS)) {
                add_aggr(remaining, &mut out);
            }
        } else {
            out.push(("f".into(), 0.0));
            out.push(("c".into(), facing.min(remaining)));
            if remaining > facing + EPS && s.n_bets <= self.bt.max_raises {
                for &m in &sizes.raises {
                    add_aggr(m * s.street_inv[o] - s.street_inv[p], &mut out);
                }
                if sizes.raise_all_in {
                    add_aggr(remaining, &mut out);
                }
            }
        }
        out
    }

    fn decision(&self, s: State) -> Node {
        let acts = self.actions(&s);
        let children = acts.iter().map(|(l, a)| self.apply(&s, l, *a)).collect();
        Node::Decision {
            player: s.to_act,
            actions: acts.into_iter().map(|(l, _)| l).collect(),
            children,
            street: s.board.len() as u8,
            path: s.path.clone(),
            regret: crate::store::Store::Full(Vec::new()),
            strat: crate::store::Store::Full(Vec::new()),
            lock: None,
        }
    }

    fn apply(&self, s: &State, label: &str, add: f64) -> Node {
        let (p, o) = (s.to_act, 1 - s.to_act);
        // Paths are only kept on the starting street (see Node::Decision).
        let path = if s.board.len() != self.start_len {
            String::new()
        } else if s.path.is_empty() {
            label.to_string()
        } else {
            format!("{} {}", s.path, label)
        };
        if label == "f" {
            return Node::Terminal { showdown: false, folder: p, inv: s.inv, board: Vec::new(), sd: 0 };
        }
        let mut inv = s.inv;
        let mut street_inv = s.street_inv;
        inv[p] += add;
        street_inv[p] += add;
        let street_over = (label == "x" && s.checked) || label == "c";
        if !street_over {
            return self.decision(State {
                board: s.board.clone(),
                inv,
                street_inv,
                to_act: o,
                n_bets: s.n_bets + if label == "x" { 0 } else { 1 },
                checked: s.checked || label == "x",
                path,
                aggressor: if label == "x" { s.aggressor } else { Some(p) },
                prev_aggressor: s.prev_aggressor,
            });
        }
        self.next_street(&s.board, inv, s.aggressor)
    }

    fn next_street(&self, board: &[u8], inv: [f64; 2], aggressor: Option<usize>) -> Node {
        if board.len() == 5 {
            return Node::Terminal { showdown: true, folder: 0, inv, board: board.to_vec(), sd: 0 };
        }
        let all_in = inv[0].max(inv[1]) >= self.stack - EPS;
        // Swaps that map this board onto itself.
        let live: Vec<usize> =
            (0..self.swaps.len()).filter(|&k| crate::iso::fixes_board(self.swaps[k], board)).collect();
        let mut children: Vec<(u8, Node)> = Vec::new();
        let mut iso = Vec::new();
        for card in 0..52u8 {
            if board.contains(&card) {
                continue;
            }
            // A card is a copy if a live swap maps it to a lower card that
            // has its own child (lower suits are canonical within a class).
            let image = live.iter().find_map(|&k| {
                let img = crate::iso::swap_card(self.swaps[k], card);
                (img < card).then(|| children.iter().position(|(c, _)| *c == img).map(|i| (i, k))).flatten()
            });
            if let Some((idx, k)) = image {
                iso.push((card, idx, k));
                continue;
            }
            let mut nb = board.to_vec();
            nb.push(card);
            let child = if all_in {
                self.next_street(&nb, inv, None)
            } else {
                self.decision(State {
                    board: nb,
                    inv,
                    street_inv: [0.0; 2],
                    to_act: 0,
                    n_bets: 0,
                    checked: false,
                    path: String::new(),
                    aggressor: None,
                    prev_aggressor: aggressor,
                })
            };
            children.push((card, child));
        }
        Node::Chance { board_len: board.len(), children, iso }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cards::parse_board;

    fn st(bets: &[f64]) -> StreetSizes {
        StreetSizes { bets: bets.to_vec(), raises: vec![], bet_all_in: false, geometric: false, donk: None, raise_all_in: true }
    }

    fn tree(flop: StreetSizes, turn: StreetSizes, river: StreetSizes) -> BetTree {
        let streets =
            [("flop", flop), ("turn", turn), ("river", river)].into_iter().map(|(k, v)| (k.to_string(), v)).collect();
        BetTree { streets, max_raises: 0, all_in_spr: None, force_all_in_spr: None }
    }

    fn build(bt: &BetTree, pot: f64, stack: f64) -> Node {
        Builder { pot, stack, bt, start_len: 3, swaps: &[] }.build(&parse_board("Kh7d2c").unwrap())
    }

    /// Follow actions by label prefix; a chance node goes to its first card.
    fn walk<'a>(mut n: &'a Node, line: &[&str]) -> &'a Node {
        for step in line {
            n = match n {
                Node::Chance { children, .. } => &children[0].1,
                _ => n,
            };
            let Node::Decision { actions, children, .. } = n else { panic!("not a decision at {step}") };
            let k =
                actions.iter().position(|a| a.starts_with(step)).unwrap_or_else(|| panic!("{step} not in {actions:?}"));
            n = &children[k];
        }
        match n {
            Node::Chance { children, .. } => &children[0].1,
            _ => n,
        }
    }

    fn actions(n: &Node) -> Vec<String> {
        match n {
            Node::Decision { actions, .. } => actions.clone(),
            _ => panic!("not a decision"),
        }
    }

    #[test]
    fn geometric_size_gets_all_in_by_the_river() {
        let mut g = st(&[]);
        g.geometric = true;
        let bt = tree(g.clone(), g.clone(), g);
        let root = build(&bt, 10.0, 45.0);
        // Bet geometric, call, three streets: the river bet is the jam.
        let river = walk(&root, &["b", "c", "b", "c"]);
        assert!(actions(river).iter().any(|a| a == "a45" || a.starts_with('a')), "{:?}", actions(river));
        assert!(actions(&root).iter().any(|a| a.starts_with("b5.77")), "{:?}", actions(&root));
    }

    #[test]
    fn donk_sizes_apply_only_after_ip_aggression() {
        let mut turn = st(&[0.5]);
        turn.donk = Some(vec![]); // OOP may not lead into the flop aggressor
        let bt = tree(st(&[0.5]), turn, st(&[0.5]));
        let root = build(&bt, 10.0, 100.0);
        assert_eq!(actions(walk(&root, &["x", "b", "c"])), vec!["x"]); // IP bet flop
                                                                       // Empty donk sizes also rule out the jam and geometric leads.
        let mut turn = st(&[0.5]);
        turn.donk = Some(vec![]);
        turn.bet_all_in = true;
        turn.geometric = true;
        let bt2 = tree(st(&[0.5]), turn, st(&[0.5]));
        assert_eq!(actions(walk(&build(&bt2, 10.0, 100.0), &["x", "b", "c"])), vec!["x"]);
        assert!(actions(walk(&root, &["x", "x"])).len() > 1); // no aggressor
        assert!(actions(walk(&root, &["b", "c"])).len() > 1); // OOP was the aggressor
    }

    #[test]
    fn all_in_thresholds() {
        // SPR 0.8 <= 1.0: an all-in bet is offered without bet_all_in.
        let mut bt = tree(st(&[0.5]), st(&[0.5]), st(&[0.5]));
        bt.all_in_spr = Some(1.0);
        assert!(actions(&build(&bt, 10.0, 8.0)).iter().any(|a| a.starts_with('a')));
        // Half-pot bet with 6 behind on a 10 pot: called, 1 behind vs 20 pot
        // (SPR 0.05) -> forced to all-in at 0.1.
        let mut bt = tree(st(&[0.5]), st(&[0.5]), st(&[0.5]));
        bt.force_all_in_spr = Some(0.1);
        assert_eq!(actions(&build(&bt, 10.0, 6.0)), vec!["x", "a6"]);
        bt.force_all_in_spr = None;
        assert_eq!(actions(&build(&bt, 10.0, 6.0)), vec!["x", "b5"]);
    }
}
