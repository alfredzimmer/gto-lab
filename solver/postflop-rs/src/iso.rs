//! Suit isomorphism for chance nodes.
//!
//! If swapping two suits leaves both ranges and the board unchanged, the
//! subtree after dealing card `c` is the subtree after dealing its swapped
//! image `c'` with every hand relabelled the same way. So only one of them
//! is solved: player p's value for hand i after `c` equals the value for the
//! swapped hand after `c'`. With symmetric ranges, symmetric hands receive
//! the same updates, so this matches solving every card up to f32 rounding.
//!
//! The gain depends on the board: a monotone flop shares 26 of 49 turn cards,
//! a two-tone flop 13; a rainbow flop shares none at the turn but can at the
//! river when the turn pairs a suit. Paired boards also allow swaps between
//! the two paired suits.

use crate::cards::combos;

/// Card with suits a and b exchanged.
pub fn swap_card(sw: [u8; 2], c: u8) -> u8 {
    let (r, s) = (c % 13, c / 13);
    let s = if s == sw[0] {
        sw[1]
    } else if s == sw[1] {
        sw[0]
    } else {
        s
    };
    s * 13 + r
}

/// Does the swap map the board (as a set) onto itself?
pub fn fixes_board(sw: [u8; 2], board: &[u8]) -> bool {
    board.iter().all(|&c| board.contains(&swap_card(sw, c)))
}

fn combo_index() -> Vec<u16> {
    // (a, b) with a < b -> index in combos()
    let mut idx = vec![u16::MAX; 52 * 52];
    for (i, &(a, b)) in combos().iter().enumerate() {
        idx[a as usize * 52 + b as usize] = i as u16;
    }
    idx
}

/// Index map over the 1326 combos for one swap.
pub fn combo_perm(sw: [u8; 2]) -> Vec<u16> {
    let idx = combo_index();
    combos()
        .iter()
        .map(|&(a, b)| {
            let (x, y) = (swap_card(sw, a), swap_card(sw, b));
            let (x, y) = if x < y { (x, y) } else { (y, x) };
            idx[x as usize * 52 + y as usize]
        })
        .collect()
}

/// Suit swaps under which both 1326-weight ranges are invariant, within a
/// relative tolerance (ranges carried over from a previous street's solve
/// are symmetric only up to rounding).
pub fn range_swaps(ranges: [&[f64]; 2]) -> Vec<[u8; 2]> {
    const REL_TOL: f64 = 1e-4;
    let mut out = Vec::new();
    for a in 0..4u8 {
        for b in (a + 1)..4u8 {
            let perm = combo_perm([a, b]);
            let ok = ranges.iter().all(|w| {
                let max = w.iter().cloned().fold(0.0, f64::max);
                w.iter().enumerate().all(|(i, &x)| (x - w[perm[i] as usize]).abs() <= REL_TOL * max)
            });
            if ok {
                out.push([a, b]);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cards::parse_board;

    #[test]
    fn swaps_and_boards() {
        let b = parse_board("Kh9h5h").unwrap();
        // c=0 d=1 h=2 s=3
        assert!(fixes_board([0, 1], &b) && fixes_board([1, 3], &b));
        assert!(!fixes_board([2, 3], &b));
        let b = parse_board("KcKd5h").unwrap();
        assert!(fixes_board([0, 1], &b) && !fixes_board([0, 3], &b));
        let perm = combo_perm([0, 1]);
        assert!(perm.iter().enumerate().all(|(i, &j)| perm[j as usize] as usize == i));
    }

    #[test]
    fn symmetric_ranges_allow_every_swap() {
        let w = vec![1.0; 1326];
        assert_eq!(range_swaps([&w, &w]).len(), 6);
        let mut v = w.clone();
        v[0] = 0.5; // 2c3c only
        assert!(range_swaps([&w, &v]).iter().all(|sw| !sw.contains(&0)));
    }
}
