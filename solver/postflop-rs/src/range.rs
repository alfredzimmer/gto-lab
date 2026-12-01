//! Range strings -> weights over the 1326 combos.
//!
//! Comma-separated tokens, each with an optional `:weight` (default 1):
//! - classes: `AA`, `AKs`, `AKo`, `AK` (suited and offsuit);
//! - single combos: `AhKh`;
//! - plus forms: `22+` (22..AA), `ATs+` (ATs..AKs: the kicker climbs to one
//!   below the top card), `KTo+`;
//! - dash forms: `QQ-99`, `A5s-A2s`, `KTo-K8o` (same top card; either end
//!   first).
//!
//! The same syntax as `poker_solver.postflop.cards.parse_range`, plus the
//! dash forms. A later token overwrites an earlier one for the same combo.

use crate::cards::{combos, parse_card, RANKS, SUITS};

fn rank(c: char) -> Option<u8> {
    RANKS.iter().position(|&r| r == c.to_ascii_uppercase() as u8).map(|r| r as u8)
}

fn index_of(a: u8, b: u8) -> usize {
    let (a, b) = if a < b { (a, b) } else { (b, a) };
    // combos() enumerates (a, b), a < b, a-major: closed form of its index.
    let (a, b) = (a as usize, b as usize);
    a * (103 - a) / 2 + (b - a - 1)
}

/// Combos of one class: ranks r1, r2 and kind 's', 'o' or ' ' (both).
fn class_combos(r1: u8, r2: u8, kind: char) -> Vec<usize> {
    let mut out = Vec::new();
    for s1 in 0..4u8 {
        for s2 in 0..4u8 {
            let (a, b) = (s1 * 13 + r1, s2 * 13 + r2);
            if a == b || (r1 == r2 && s1 >= s2) {
                continue;
            }
            if (kind == 's' && s1 != s2) || (kind == 'o' && s1 == s2) {
                continue;
            }
            out.push(index_of(a, b));
        }
    }
    out
}

/// A class token like `AKs`: (high rank, low rank, kind).
fn class(tok: &str) -> Result<(u8, u8, char), String> {
    let cs: Vec<char> = tok.chars().collect();
    let bad = || format!("bad range token {tok:?}; use AA, AKs, AKo, AK, AhKh, 22+, ATs+, QQ-99 or A5s-A2s");
    if !(2..=3).contains(&cs.len()) {
        return Err(bad());
    }
    let (a, b) = (rank(cs[0]).ok_or_else(bad)?, rank(cs[1]).ok_or_else(bad)?);
    let kind = match cs.get(2).map(|c| c.to_ascii_lowercase()) {
        None => ' ',
        Some(k @ ('s' | 'o')) if a != b => k,
        _ => return Err(bad()),
    };
    Ok((a.max(b), a.min(b), kind))
}

/// Combo indices for one token (no weight).
fn token_combos(tok: &str) -> Result<Vec<usize>, String> {
    let b = tok.as_bytes();
    if b.len() == 4 && SUITS.contains(&b[1].to_ascii_lowercase()) && SUITS.contains(&b[3].to_ascii_lowercase()) {
        let (x, y) = (parse_card(&tok[..2])?, parse_card(&tok[2..])?);
        if x == y {
            return Err(format!("{tok:?} uses one card twice"));
        }
        return Ok(vec![index_of(x, y)]);
    }
    if let Some(base) = tok.strip_suffix('+') {
        let (hi, lo, kind) = class(base)?;
        return Ok(if hi == lo {
            (hi..13).flat_map(|r| class_combos(r, r, ' ')).collect()
        } else {
            (lo..hi).flat_map(|k| class_combos(hi, k, kind)).collect()
        });
    }
    if let Some((x, y)) = tok.split_once('-') {
        let ((h1, l1, k1), (h2, l2, k2)) = (class(x)?, class(y)?);
        if k1 != k2 {
            return Err(format!("{tok:?}: both ends must be the same kind"));
        }
        if h1 == l1 && h2 == l2 {
            let (a, b) = (h1.min(h2), h1.max(h2));
            return Ok((a..=b).flat_map(|r| class_combos(r, r, ' ')).collect());
        }
        if h1 != h2 || h1 == l1 || h2 == l2 {
            return Err(format!("{tok:?}: a dash range keeps the top card, like A5s-A2s"));
        }
        let (a, b) = (l1.min(l2), l1.max(l2));
        return Ok((a..=b).flat_map(|k| class_combos(h1, k, k1)).collect());
    }
    let (hi, lo, kind) = class(tok)?;
    Ok(class_combos(hi, lo, kind))
}

/// Weights over the 1326 combos (index order of `cards::combos`).
pub fn parse_range(text: &str) -> Result<Vec<f64>, String> {
    debug_assert_eq!(combos().len(), 1326);
    let mut w = vec![0.0; 1326];
    for raw in text.split(',') {
        let raw = raw.trim();
        if raw.is_empty() {
            continue;
        }
        let (tok, weight) = match raw.split_once(':') {
            Some((t, x)) => {
                let x: f64 = x.trim().parse().map_err(|_| format!("bad weight in {raw:?}"))?;
                if !(0.0..=1.0).contains(&x) {
                    return Err(format!("weight in {raw:?} must be in [0, 1]"));
                }
                (t.trim(), x)
            }
            None => (raw, 1.0),
        };
        for i in token_combos(tok)? {
            w[i] = weight;
        }
    }
    Ok(w)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn count(text: &str) -> usize {
        parse_range(text).unwrap().iter().filter(|&&x| x > 0.0).count()
    }

    #[test]
    fn index_matches_combo_order() {
        for (i, &(a, b)) in combos().iter().enumerate() {
            assert_eq!(index_of(a, b), i);
            assert_eq!(index_of(b, a), i);
        }
    }

    #[test]
    fn counts() {
        assert_eq!(count("AA"), 6);
        assert_eq!(count("AKs"), 4);
        assert_eq!(count("AKo"), 12);
        assert_eq!(count("AK"), 16);
        assert_eq!(count("22+"), 78);
        assert_eq!(count("ATs+"), 16); // ATs AJs AQs AKs
        assert_eq!(count("QQ-99"), 24);
        assert_eq!(count("99-QQ"), 24);
        assert_eq!(count("A5s-A2s"), 16);
        assert_eq!(count("KTo-K8o"), 36);
        assert_eq!(count("AhKh"), 1);
        assert_eq!(count("AA, AA"), 6);
    }

    #[test]
    fn weights_and_overrides() {
        let w = parse_range("AK:0.5, AhKh").unwrap();
        let ahkh = index_of(parse_card("Ah").unwrap(), parse_card("Kh").unwrap());
        assert_eq!(w[ahkh], 1.0);
        assert_eq!(w.iter().filter(|&&x| x == 0.5).count(), 15);
    }

    #[test]
    fn errors() {
        for bad in ["AAs", "AKx", "A", "Q9s-J9s", "AKs-AQo", "AhAh", "AA:2", "AA:x", "ZZ"] {
            assert!(parse_range(bad).is_err(), "{bad} should fail");
        }
    }
}
