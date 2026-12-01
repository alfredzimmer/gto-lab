//! Storage for per-node regrets and strategy sums: full f32, or 16-bit
//! integers with one f32 scale per node (half the memory; the approach
//! b-inary/postflop-solver calls compression).
//!
//! A packed node is decoded to f32 when visited, updated, and re-encoded
//! with a fresh scale (the node's max magnitude maps to the integer max), so
//! the relative error per entry is at most 1/65534 of the node's largest
//! value. Regrets are signed (i16); strategy sums are non-negative (u16).

pub enum Store {
    Full(Vec<f32>),
    I16 { q: Vec<i16>, scale: f32 },
    U16 { q: Vec<u16>, scale: f32 },
}

impl Store {
    pub fn zeros(n: usize, packed: bool, signed: bool) -> Store {
        match (packed, signed) {
            (false, _) => Store::Full(vec![0.0; n]),
            (true, true) => Store::I16 { q: vec![0; n], scale: 0.0 },
            (true, false) => Store::U16 { q: vec![0; n], scale: 0.0 },
        }
    }

    pub fn load(&self) -> Vec<f32> {
        match self {
            Store::Full(v) => v.clone(),
            Store::I16 { q, scale } => q.iter().map(|&x| x as f32 * scale).collect(),
            Store::U16 { q, scale } => q.iter().map(|&x| x as f32 * scale).collect(),
        }
    }

    pub fn save(&mut self, v: Vec<f32>) {
        match self {
            Store::Full(old) => *old = v,
            Store::I16 { q, scale } => {
                let max = v.iter().fold(0f32, |m, x| m.max(x.abs()));
                *scale = max / i16::MAX as f32;
                let inv = if max > 0.0 { 1.0 / *scale } else { 0.0 };
                for (o, x) in q.iter_mut().zip(&v) {
                    *o = (x * inv).round() as i16;
                }
            }
            Store::U16 { q, scale } => {
                let max = v.iter().fold(0f32, |m, &x| m.max(x));
                *scale = max / u16::MAX as f32;
                let inv = if max > 0.0 { 1.0 / *scale } else { 0.0 };
                for (o, x) in q.iter_mut().zip(&v) {
                    *o = (x * inv).round().max(0.0) as u16;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip() {
        let v = vec![-3.0, 0.0, 1.5, 3.0, 1e-6];
        let mut s = Store::zeros(5, true, true);
        s.save(v.clone());
        for (a, b) in s.load().iter().zip(&v) {
            assert!((a - b).abs() <= 3.0 / 32767.0);
        }
        let mut u = Store::zeros(3, true, false);
        u.save(vec![0.0, 2.0, 4.0]);
        assert_eq!(u.load(), vec![0.0, 2.0, 4.0]);
        let mut f = Store::zeros(2, false, true);
        f.save(vec![1.0, -1.0]);
        assert_eq!(f.load(), vec![1.0, -1.0]);
    }
}
