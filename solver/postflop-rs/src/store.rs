//! Storage for per-node regrets and strategy sums: full f32, or 16-bit
//! integers with one f32 scale per node (half the memory; the approach
//! b-inary/postflop-solver calls compression).
//!
//! A packed node is decoded to f32 when visited, updated, and re-encoded
//! with a fresh scale (the node's max magnitude maps to the integer max).
//! Encoding rounds stochastically (up with probability equal to the
//! fraction), so the stored value is unbiased: an increment far smaller
//! than one step, like a low-reach hand's strategy-sum update, still
//! accumulates in expectation instead of always rounding back to zero.
//! The "random" bits are a hash of a caller-given seed (the iteration),
//! the position and the value, so runs stay deterministic. Regrets are signed (i16); strategy sums non-negative (u16).

pub enum Store {
    Full(Vec<f32>),
    I16 { q: Vec<i16>, scale: f32 },
    U16 { q: Vec<u16>, scale: f32 },
}

/// Deterministic uniform [0, 1) from a seed, an index and a value.
#[inline]
fn dither(seed: u64, i: usize, x: f32) -> f32 {
    let mut h = seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) ^ (i as u64) ^ ((x.to_bits() as u64) << 32);
    h ^= h >> 33;
    h = h.wrapping_mul(0xff51_afd7_ed55_8ccd);
    h ^= h >> 33;
    (h >> 40) as f32 * (1.0 / (1u64 << 24) as f32)
}

impl Store {
    pub fn zeros(n: usize, packed: bool, signed: bool) -> Store {
        match (packed, signed) {
            (false, _) => Store::Full(vec![0.0; n]),
            (true, true) => Store::I16 { q: vec![0; n], scale: 0.0 },
            (true, false) => Store::U16 { q: vec![0; n], scale: 0.0 },
        }
    }

    /// Values as f32: borrowed when stored full, decoded when packed.
    pub fn read(&self) -> std::borrow::Cow<'_, [f32]> {
        match self {
            Store::Full(v) => std::borrow::Cow::Borrowed(v),
            Store::I16 { q, scale } => q.iter().map(|&x| x as f32 * scale).collect(),
            Store::U16 { q, scale } => q.iter().map(|&x| x as f32 * scale).collect(),
        }
    }

    /// Update in place: `f` gets the values as a mutable f32 slice (the
    /// storage itself when full; a decoded copy, re-encoded after, when packed).
    /// `seed` varies the rounding between calls (pass the iteration).
    pub fn update<R>(&mut self, seed: u64, f: impl FnOnce(&mut [f32]) -> R) -> R {
        if let Store::Full(v) = self {
            return f(v);
        }
        let mut v = self.read().into_owned();
        let r = f(&mut v);
        self.encode(seed, &v);
        r
    }

    /// Append the raw contents (little-endian) for a checkpoint.
    pub fn write_to(&self, out: &mut Vec<u8>) {
        match self {
            Store::Full(v) => v.iter().for_each(|x| out.extend_from_slice(&x.to_le_bytes())),
            Store::I16 { q, scale } => {
                out.extend_from_slice(&scale.to_le_bytes());
                q.iter().for_each(|x| out.extend_from_slice(&x.to_le_bytes()));
            }
            Store::U16 { q, scale } => {
                out.extend_from_slice(&scale.to_le_bytes());
                q.iter().for_each(|x| out.extend_from_slice(&x.to_le_bytes()));
            }
        }
    }

    /// Read back what `write_to` wrote, into a store of the same kind and
    /// length. Advances `pos`.
    pub fn read_from(&mut self, b: &[u8], pos: &mut usize) -> Result<(), String> {
        fn take<'a>(b: &'a [u8], pos: &mut usize, n: usize) -> Result<&'a [u8], String> {
            let s = b.get(*pos..*pos + n).ok_or("checkpoint is truncated")?;
            *pos += n;
            Ok(s)
        }
        match self {
            Store::Full(v) => {
                let raw = take(b, pos, 4 * v.len())?;
                for (x, c) in v.iter_mut().zip(raw.chunks_exact(4)) {
                    *x = f32::from_le_bytes(c.try_into().unwrap());
                }
            }
            Store::I16 { q, scale } => {
                *scale = f32::from_le_bytes(take(b, pos, 4)?.try_into().unwrap());
                let raw = take(b, pos, 2 * q.len())?;
                for (x, c) in q.iter_mut().zip(raw.chunks_exact(2)) {
                    *x = i16::from_le_bytes(c.try_into().unwrap());
                }
            }
            Store::U16 { q, scale } => {
                *scale = f32::from_le_bytes(take(b, pos, 4)?.try_into().unwrap());
                let raw = take(b, pos, 2 * q.len())?;
                for (x, c) in q.iter_mut().zip(raw.chunks_exact(2)) {
                    *x = u16::from_le_bytes(c.try_into().unwrap());
                }
            }
        }
        Ok(())
    }

    fn encode(&mut self, seed: u64, v: &[f32]) {
        match self {
            Store::Full(old) => old.copy_from_slice(v),
            Store::I16 { q, scale } => {
                let max = v.iter().fold(0f32, |m, x| m.max(x.abs()));
                *scale = max / i16::MAX as f32;
                let inv = if max > 0.0 { 1.0 / *scale } else { 0.0 };
                for (i, (o, &x)) in q.iter_mut().zip(v).enumerate() {
                    *o = (x * inv + dither(seed, i, x)).floor().clamp(-(i16::MAX as f32), i16::MAX as f32) as i16;
                }
            }
            Store::U16 { q, scale } => {
                let max = v.iter().fold(0f32, |m, &x| m.max(x));
                *scale = max / u16::MAX as f32;
                let inv = if max > 0.0 { 1.0 / *scale } else { 0.0 };
                for (i, (o, &x)) in q.iter_mut().zip(v).enumerate() {
                    *o = (x * inv + dither(seed, i, x)).floor().clamp(0.0, u16::MAX as f32) as u16;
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
        s.update(1, |x| x.copy_from_slice(&v));
        for (a, b) in s.read().iter().zip(&v) {
            assert!((a - b).abs() <= 3.0 / 32767.0);
        }
        let mut u = Store::zeros(3, true, false);
        u.update(1, |x| x.copy_from_slice(&[0.0, 2.0, 4.0]));
        for (a, b) in u.read().iter().zip([0.0, 2.0, 4.0]) {
            assert!((a - b).abs() <= 4.0 / 65535.0);
        }
        let mut f = Store::zeros(2, false, true);
        f.update(1, |x| x.copy_from_slice(&[1.0, -1.0]));
        assert_eq!(&*f.read(), &[1.0, -1.0]);
    }

    #[test]
    fn tiny_increments_accumulate_in_expectation() {
        // One big entry fixes the scale; the other gets +1e-3 steps per
        // update (well under half a quantization step of 1/65535*1000).
        let mut u = Store::zeros(2, true, false);
        for t in 0..2000 {
            u.update(t, |x| {
                x[0] = 1000.0;
                x[1] += 1e-3;
            });
        }
        let got = u.read()[1];
        assert!((got - 2.0).abs() < 0.5, "expected about 2.0, got {got}");
    }
}
