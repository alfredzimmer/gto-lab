/**
 * Equity distribution curves for the study page's equity chart.
 *
 * For one player: their hands sorted from strongest to weakest by equity vs
 * the opponent's range, x = cumulative share of the range (by weight), y =
 * equity. The area under the curve is the range's average equity (range
 * advantage); the left end shows how much of the range is near-nuts (nuts
 * advantage).
 */

/** A hand counts as "nutted" at or above this equity. */
export const NUTS_EQUITY = 0.8;

export interface EquityCurve {
  /** [x, y] with x in 0..1 (share of range, strongest first), y in 0..1 */
  points: [number, number][];
  /** weighted average equity */
  avg: number;
  /** share of the range (by weight) at or above NUTS_EQUITY */
  nuts: number;
}

/**
 * `equity[k]` is the equity of combo `hands[k]` (null/NaN = never meets a
 * live opponent hand, skipped); `weights[combo]` is that combo's weight in
 * the range. Returns at most `maxPoints` points.
 */
export function equityCurve(
  hands: number[],
  equity: (number | null)[],
  weights: number[],
  maxPoints = 200,
): EquityCurve {
  const rows: { eq: number; w: number }[] = [];
  hands.forEach((c, k) => {
    const eq = equity[k];
    const w = weights[c] ?? 0;
    if (w > 0 && eq !== null && Number.isFinite(eq)) rows.push({ eq, w });
  });
  rows.sort((a, b) => b.eq - a.eq);
  const total = rows.reduce((s, r) => s + r.w, 0);
  if (total <= 0) return { points: [], avg: Number.NaN, nuts: Number.NaN };
  let cum = 0;
  let sum = 0;
  let nutsW = 0;
  const all: [number, number][] = [[0, rows[0].eq]];
  for (const r of rows) {
    cum += r.w;
    sum += r.w * r.eq;
    if (r.eq >= NUTS_EQUITY) nutsW += r.w;
    all.push([cum / total, r.eq]);
  }
  // Downsample evenly in x, keeping both ends.
  const step = Math.max(1, Math.ceil(all.length / maxPoints));
  const points = all.filter((_, i) => i % step === 0 || i === all.length - 1);
  return { points, avg: sum / total, nuts: nutsW / total };
}

/** Curve value at share x (step-wise, like the sorted data). */
export function valueAt(curve: EquityCurve, x: number): number {
  const p = curve.points;
  if (!p.length) return Number.NaN;
  for (let i = 1; i < p.length; i++) if (p[i][0] >= x) return p[i][1];
  return p[p.length - 1][1];
}
