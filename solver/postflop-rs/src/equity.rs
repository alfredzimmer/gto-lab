//! Range-vs-range equity on a 3-5 card board: for every hand of each
//! player, its share of the pot at showdown against the other player's
//! weighted range, averaged over all remaining runouts, with exact card
//! removal. Feeds the study page's equity distribution chart (range and
//! nuts advantage).

use crate::cards::strength;
use crate::solver::Hands;

pub struct RangeEquity {
    /// combo indices per player (same order as `equity`)
    pub hands: [Vec<u16>; 2],
    /// equity per hand, 0..1 (NaN if the hand never meets a live opponent hand)
    pub equity: [Vec<f64>; 2],
}

/// Per-runout state for one player: unblocked hands sorted by strength.
fn sorted(h: &Hands, board: &[u8; 5], dead: u64) -> Vec<(u32, u32)> {
    let mut v: Vec<(u32, u32)> = (0..h.len())
        .filter(|&i| h.mask[i] & dead == 0)
        .map(|i| (strength(&[h.c1[i], h.c2[i], board[0], board[1], board[2], board[3], board[4]]), i as u32))
        .collect();
    v.sort_unstable();
    v
}

/// Adds, for each of `mine`'s hands, its weighted wins + half ties and the
/// total compatible opponent weight on this runout.
fn accumulate(mine: &Hands, sm: &[(u32, u32)], opp: &Hands, so: &[(u32, u32)], num: &mut [f64], den: &mut [f64]) {
    // total and per-card opponent weight among hands live on this runout
    let mut total = 0f64;
    let mut card = [0f64; 52];
    for &(_, j) in so {
        let j = j as usize;
        let w = opp.w[j] as f64;
        total += w;
        card[opp.c1[j] as usize] += w;
        card[opp.c2[j] as usize] += w;
    }
    // Identical combo (shares both cards) is subtracted twice below, so add
    // it back once. O(1) lookup by combo index (live opponent hands only).
    let mut by_combo = [0f64; 1326];
    for &(_, j) in so {
        let j = j as usize;
        by_combo[opp.combo[j] as usize] = opp.w[j] as f64;
    }
    let same = |i: usize| -> f64 { by_combo[mine.combo[i] as usize] };
    let mut lower = vec![0f64; sm.len()];
    let (mut run, mut rc) = (0f64, [0f64; 52]);
    let mut j = 0;
    for (k, &(s, i)) in sm.iter().enumerate() {
        while j < so.len() && so[j].0 < s {
            let q = so[j].1 as usize;
            let w = opp.w[q] as f64;
            run += w;
            rc[opp.c1[q] as usize] += w;
            rc[opp.c2[q] as usize] += w;
            j += 1;
        }
        let i = i as usize;
        lower[k] = run - rc[mine.c1[i] as usize] - rc[mine.c2[i] as usize];
    }
    let (mut run, mut rc) = (0f64, [0f64; 52]);
    let mut j = so.len();
    for (k, &(s, i)) in sm.iter().enumerate().rev() {
        while j > 0 && so[j - 1].0 > s {
            let q = so[j - 1].1 as usize;
            let w = opp.w[q] as f64;
            run += w;
            rc[opp.c1[q] as usize] += w;
            rc[opp.c2[q] as usize] += w;
            j -= 1;
        }
        let i = i as usize;
        let higher = run - rc[mine.c1[i] as usize] - rc[mine.c2[i] as usize];
        let compat = total - card[mine.c1[i] as usize] - card[mine.c2[i] as usize] + same(i);
        let ties = (compat - lower[k] - higher).max(0.0);
        num[i] += lower[k] + 0.5 * ties;
        den[i] += compat;
    }
}

pub fn range_equity(board: &[u8], ranges: [&[f64]; 2]) -> Result<RangeEquity, String> {
    if !(3..=5).contains(&board.len()) {
        return Err("board must have 3-5 cards".into());
    }
    let hands = [Hands::new(ranges[0], board), Hands::new(ranges[1], board)];
    if hands[0].len() == 0 || hands[1].len() == 0 {
        return Err("a range is empty on this board".into());
    }
    let used: u64 = board.iter().fold(0, |m, &c| m | 1 << c);
    let free: Vec<u8> = (0..52u8).filter(|c| used & (1 << c) == 0).collect();
    let mut runouts: Vec<[u8; 5]> = Vec::new();
    match board.len() {
        5 => runouts.push([board[0], board[1], board[2], board[3], board[4]]),
        4 => {
            for &r in &free {
                runouts.push([board[0], board[1], board[2], board[3], r]);
            }
        }
        _ => {
            for (a, &t) in free.iter().enumerate() {
                for &r in &free[a + 1..] {
                    runouts.push([board[0], board[1], board[2], t, r]);
                }
            }
        }
    }
    let mut num = [vec![0f64; hands[0].len()], vec![0f64; hands[1].len()]];
    let mut den = [vec![0f64; hands[0].len()], vec![0f64; hands[1].len()]];
    for b in &runouts {
        let dead = b.iter().fold(0u64, |m, &c| m | 1 << c);
        let s = [sorted(&hands[0], b, dead), sorted(&hands[1], b, dead)];
        let (n0, n1) = num.split_at_mut(1);
        let (d0, d1) = den.split_at_mut(1);
        accumulate(&hands[0], &s[0], &hands[1], &s[1], &mut n0[0], &mut d0[0]);
        accumulate(&hands[1], &s[1], &hands[0], &s[0], &mut n1[0], &mut d1[0]);
    }
    let eq = |n: &[f64], d: &[f64]| n.iter().zip(d).map(|(a, b)| if *b > 0.0 { a / b } else { f64::NAN }).collect();
    Ok(RangeEquity {
        hands: [hands[0].combo.clone(), hands[1].combo.clone()],
        equity: [eq(&num[0], &den[0]), eq(&num[1], &den[1])],
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cards::{combos, parse_board, parse_card};

    fn range(hands: &[&str]) -> Vec<f64> {
        let idx: Vec<(u8, u8)> = combos();
        let mut w = vec![0.0; 1326];
        for h in hands {
            let (a, b) = (parse_card(&h[..2]).unwrap(), parse_card(&h[2..]).unwrap());
            let k = idx.iter().position(|&(x, y)| (x, y) == (a.min(b), a.max(b))).unwrap();
            w[k] = 1.0;
        }
        w
    }

    #[test]
    fn river_nuts_vs_bluff_catcher() {
        let board = parse_board("AsKsQd7h2c").unwrap();
        let oop = range(&["JhTh", "4c3c"]);
        let ip = range(&["8h8d"]);
        let r = range_equity(&board, [&oop, &ip]).unwrap();
        // JT (straight) beats 88; 43 loses to it
        for (k, &c) in r.hands[0].iter().enumerate() {
            let (a, _) = combos()[c as usize];
            let want = if a % 13 == 8 || a % 13 == 9 { 1.0 } else { 0.0 };
            assert!((r.equity[0][k] - want).abs() < 1e-9, "{c} {}", r.equity[0][k]);
        }
        assert!((r.equity[1][0] - 0.5).abs() < 1e-9); // 88 wins vs 43, loses vs JT
    }

    #[test]
    fn flop_equities_sum_to_one_heads_up() {
        // AA vs KK on a dry flop: equities of the two single combos sum to 1.
        let board = parse_board("7c4d2h").unwrap();
        let r = range_equity(&board, [&range(&["AsAh"]), &range(&["KsKh"])]).unwrap();
        let (a, k) = (r.equity[0][0], r.equity[1][0]);
        assert!((a + k - 1.0).abs() < 1e-9);
        assert!(a > 0.8 && a < 0.95, "AA vs KK {a}");
    }
}
