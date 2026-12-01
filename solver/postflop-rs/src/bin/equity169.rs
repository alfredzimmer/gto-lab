//! 169x169 preflop all-in equity table for the preflop solver.
//!
//!   equity169 [samples_per_pair] > equity_169.json
//!
//! Classes use the usual 13x13 grid: row/col 0..12 = A..2; row == col is a
//! pair, row < col suited, row > col offsuit. For each class pair, `compat`
//! counts the combo pairs that share no card (exact card removal between the
//! two hands), and `equity[i][j]` is class i's all-in equity against class j,
//! estimated by cycling through those combo pairs with random 5-card boards
//! (ties count half). Standard error is about 0.5/sqrt(samples).

use postflop_rs::cards::{strength, RANKS};
use rayon::prelude::*;

fn class_name(row: usize, col: usize) -> String {
    let r = |x: usize| RANKS[12 - x] as char;
    match row.cmp(&col) {
        std::cmp::Ordering::Equal => format!("{}{}", r(row), r(row)),
        std::cmp::Ordering::Less => format!("{}{}s", r(row), r(col)),
        std::cmp::Ordering::Greater => format!("{}{}o", r(col), r(row)),
    }
}

fn class_combos(row: usize, col: usize) -> Vec<(u8, u8)> {
    let hi = (12 - row.min(col)) as u8;
    let lo = (12 - row.max(col)) as u8;
    let mut v = Vec::new();
    for s1 in 0..4u8 {
        for s2 in 0..4u8 {
            let ok = if row == col { s1 < s2 } else if row < col { s1 == s2 } else { s1 != s2 };
            if ok {
                v.push((s1 * 13 + hi, s2 * 13 + lo));
            }
        }
    }
    v
}

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545F4914F6CDD1D)
    }
}

fn main() {
    let samples: u64 = std::env::args().nth(1).map(|s| s.parse().expect("samples")).unwrap_or(20000);
    let classes: Vec<(usize, usize)> = (0..13).flat_map(|r| (0..13).map(move |c| (r, c))).collect();
    let combos: Vec<Vec<(u8, u8)>> = classes.iter().map(|&(r, c)| class_combos(r, c)).collect();
    let n = classes.len();

    let pairs: Vec<(usize, usize)> = (0..n).flat_map(|i| (i..n).map(move |j| (i, j))).collect();
    let results: Vec<(usize, usize, f64, u32)> = pairs
        .par_iter()
        .map(|&(i, j)| {
            let mut compat = Vec::new();
            for &a in &combos[i] {
                for &b in &combos[j] {
                    if a.0 != b.0 && a.0 != b.1 && a.1 != b.0 && a.1 != b.1 {
                        compat.push((a, b));
                    }
                }
            }
            if i == j || compat.is_empty() {
                return (i, j, 0.5, compat.len() as u32);
            }
            let mut rng = Rng(0x9E3779B97F4A7C15 ^ ((i * 1000 + j) as u64 + 1));
            let mut score = 0f64;
            for s in 0..samples {
                let (a, b) = compat[(s as usize) % compat.len()];
                let used = (1u64 << a.0) | (1u64 << a.1) | (1u64 << b.0) | (1u64 << b.1);
                let mut board = [0u8; 5];
                let mut mask = used;
                let mut k = 0;
                while k < 5 {
                    let c = (rng.next() % 52) as u8;
                    if mask & (1 << c) == 0 {
                        mask |= 1 << c;
                        board[k] = c;
                        k += 1;
                    }
                }
                let ha = strength(&[a.0, a.1, board[0], board[1], board[2], board[3], board[4]]);
                let hb = strength(&[b.0, b.1, board[0], board[1], board[2], board[3], board[4]]);
                score += if ha > hb { 1.0 } else if ha == hb { 0.5 } else { 0.0 };
            }
            (i, j, score / samples as f64, compat.len() as u32)
        })
        .collect();

    let mut eq = vec![vec![0f64; n]; n];
    let mut cp = vec![vec![0u32; n]; n];
    for (i, j, e, c) in results {
        eq[i][j] = e;
        eq[j][i] = 1.0 - e;
        cp[i][j] = c;
        cp[j][i] = c;
    }
    let round = |x: f64| (x * 1e5).round() / 1e5;
    let eq: Vec<Vec<f64>> = eq.into_iter().map(|r| r.into_iter().map(round).collect()).collect();
    let names: Vec<String> = classes.iter().map(|&(r, c)| class_name(r, c)).collect();
    println!(
        "{}",
        serde_json::json!({"classes": names, "samples": samples, "equity": eq, "compat": cp})
    );
}
