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
}

#[derive(Deserialize, Clone, Debug)]
pub struct BetTree {
    pub streets: HashMap<String, StreetSizes>,
    pub max_raises: u32,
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
        })
    }

    fn actions(&self, s: &State) -> Vec<(String, f64)> {
        let (p, o) = (s.to_act, 1 - s.to_act);
        let sizes = &self.bt.streets[street_name(s.board.len())];
        let remaining = self.stack - s.inv[p];
        let facing = s.street_inv[o] - s.street_inv[p];
        let mut out: Vec<(String, f64)> = Vec::new();
        let mut amounts: Vec<f64> = Vec::new();

        let mut add_aggr = |add: f64, out: &mut Vec<(String, f64)>| {
            let add = add.min(remaining);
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
            for &f in &sizes.bets {
                add_aggr((f * cur_pot).max(1.0), &mut out);
            }
            if sizes.bet_all_in {
                add_aggr(remaining, &mut out);
            }
        } else {
            out.push(("f".into(), 0.0));
            out.push(("c".into(), facing.min(remaining)));
            if remaining > facing + EPS && s.n_bets <= self.bt.max_raises {
                for &m in &sizes.raises {
                    add_aggr(m * s.street_inv[o] - s.street_inv[p], &mut out);
                }
                add_aggr(remaining, &mut out);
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
            });
        }
        self.next_street(&s.board, inv)
    }

    fn next_street(&self, board: &[u8], inv: [f64; 2]) -> Node {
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
                self.next_street(&nb, inv)
            } else {
                self.decision(State {
                    board: nb,
                    inv,
                    street_inv: [0.0; 2],
                    to_act: 0,
                    n_bets: 0,
                    checked: false,
                    path: String::new(),
                })
            };
            children.push((card, child));
        }
        Node::Chance { board_len: board.len(), children, iso }
    }
}
