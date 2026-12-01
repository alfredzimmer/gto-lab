//! Cards, the 1326 combos, and a 7-card evaluator.
//!
//! Same encoding as the Python side: rank = c % 13 (0 = deuce .. 12 = ace),
//! suit = c / 13 in the order c, d, h, s. `strength` packs `evaluate7`'s
//! tuple exactly like `poker_solver.postflop.solver._strength`, so the two
//! implementations order hands identically.

pub const RANKS: &[u8] = b"23456789TJQKA";
pub const SUITS: &[u8] = b"cdhs";

pub fn combos() -> Vec<(u8, u8)> {
    let mut v = Vec::with_capacity(1326);
    for a in 0..52u8 {
        for b in (a + 1)..52u8 {
            v.push((a, b));
        }
    }
    v
}

pub fn parse_card(s: &str) -> Result<u8, String> {
    let b = s.as_bytes();
    if b.len() != 2 {
        return Err(format!("bad card {s:?}"));
    }
    let r = RANKS
        .iter()
        .position(|&x| x == b[0].to_ascii_uppercase())
        .ok_or(format!("bad rank in {s:?}"))?;
    let su = SUITS
        .iter()
        .position(|&x| x == b[1].to_ascii_lowercase())
        .ok_or(format!("bad suit in {s:?}"))?;
    Ok((su * 13 + r) as u8)
}

pub fn card_str(c: u8) -> String {
    format!("{}{}", RANKS[(c % 13) as usize] as char, SUITS[(c / 13) as usize] as char)
}

pub fn parse_board(s: &str) -> Result<Vec<u8>, String> {
    let s: String = s.chars().filter(|c| !c.is_whitespace()).collect();
    if !s.is_ascii() || s.len() % 2 != 0 || !(6..=10).contains(&s.len()) {
        return Err(format!("board must be 3-5 cards, got {s:?}"));
    }
    let cards: Vec<u8> = (0..s.len())
        .step_by(2)
        .map(|i| parse_card(&s[i..i + 2]))
        .collect::<Result<_, _>>()?;
    for i in 0..cards.len() {
        if cards[..i].contains(&cards[i]) {
            return Err(format!("duplicate card in board {s:?}"));
        }
    }
    Ok(cards)
}

fn straight_high(mask: u16) -> Option<u8> {
    // bit r set = rank r present; ace also plays low (rank -1).
    for high in (3..=12u8).rev() {
        let ok = (0..5).all(|i| {
            let r = high as i8 - i;
            if r == -1 {
                mask & (1 << 12) != 0
            } else {
                mask & (1 << r) != 0
            }
        });
        if ok {
            return Some(high);
        }
    }
    None
}

fn pack(t: &[u8]) -> u32 {
    let mut v = t[0] as u32;
    for &r in &t[1..] {
        v = v * 16 + r as u32 + 1;
    }
    for _ in 0..(6 - t.len()) {
        v *= 16;
    }
    v
}

/// Port of `hand_eval.evaluate7`, packed to an orderable u32.
pub fn strength(cards: &[u8; 7]) -> u32 {
    let mut rc = [0u8; 13];
    let mut sc = [0u8; 4];
    let mut ranks: Vec<u8> = Vec::with_capacity(7);
    for &c in cards {
        rc[(c % 13) as usize] += 1;
        sc[(c / 13) as usize] += 1;
        ranks.push(c % 13);
    }
    ranks.sort_unstable_by(|a, b| b.cmp(a));
    let flush_suit = (0..4).find(|&s| sc[s] >= 5);
    let mut flush_ranks: Vec<u8> = Vec::new();
    if let Some(fs) = flush_suit {
        flush_ranks = cards.iter().filter(|&&c| (c / 13) as usize == fs).map(|&c| c % 13).collect();
        flush_ranks.sort_unstable_by(|a, b| b.cmp(a));
        let m = flush_ranks.iter().fold(0u16, |m, &r| m | (1 << r));
        if let Some(h) = straight_high(m) {
            return pack(&[8, h]);
        }
    }
    // (count, rank) descending
    let mut by: Vec<(u8, u8)> = (0..13u8).filter(|&r| rc[r as usize] > 0).map(|r| (rc[r as usize], r)).collect();
    by.sort_unstable_by(|a, b| b.cmp(a));

    if by[0].0 == 4 {
        let q = by[0].1;
        let k = *ranks.iter().find(|&&r| r != q).unwrap();
        return pack(&[7, q, k]);
    }
    if by[0].0 == 3 {
        let t = by[0].1;
        if let Some(&(_, p)) = by[1..].iter().find(|&&(n, _)| n >= 2) {
            return pack(&[6, t, p]);
        }
    }
    if flush_suit.is_some() {
        let mut v = vec![5];
        v.extend_from_slice(&flush_ranks[..5]);
        return pack(&v);
    }
    let all_mask = ranks.iter().fold(0u16, |m, &r| m | (1 << r));
    if let Some(h) = straight_high(all_mask) {
        return pack(&[4, h]);
    }
    if by[0].0 == 3 {
        let t = by[0].1;
        let k: Vec<u8> = ranks.iter().copied().filter(|&r| r != t).take(2).collect();
        return pack(&[3, t, k[0], k[1]]);
    }
    if by[0].0 == 2 {
        if by[1].0 == 2 {
            let (hi, lo) = (by[0].1, by[1].1);
            let k = *ranks.iter().find(|&&r| r != hi && r != lo).unwrap();
            return pack(&[2, hi, lo, k]);
        }
        let p = by[0].1;
        let mut v = vec![1, p];
        v.extend(ranks.iter().copied().filter(|&r| r != p).take(3));
        return pack(&v);
    }
    let mut v = vec![0];
    v.extend_from_slice(&ranks[..5]);
    pack(&v)
}
