/**
 * Equity distribution curves for the study page's equity chart.
 *
 * For one player: their hands sorted from weakest to strongest by equity vs
 * the opponent's range, x = cumulative share of the range (by weight), y =
 * equity. The area under the curve is the range's average equity (range
 * advantage); the right end shows how much of the range is near-nuts and
 * which hands they are (nuts advantage).
 */

/** A hand counts as "nutted" at or above this equity. */
export const NUTS_EQUITY = 0.8;

export interface CurvePoint {
  /** share of the range at or below this hand, 0..1 (weakest first) */
  x: number;
  /** equity of this hand vs the opponent's range, 0..1 */
  y: number;
  /** the hand, e.g. "8s5s" */
  hand: string;
}

export interface EquityCurve {
  /** downsampled points, for drawing */
  points: CurvePoint[];
  /** every hand, for exact hover lookups */
  all: CurvePoint[];
  /** weighted average equity */
  avg: number;
  /** share of the range (by weight) at or above NUTS_EQUITY */
  nuts: number;
}

/**
 * `equity[k]` is the equity of combo `hands[k]` (null/NaN = never meets a
 * live opponent hand, skipped); `weights[combo]` is that combo's weight in
 * the range; `label(combo)` names it. Returns at most `maxPoints` points
 * (both ends always kept).
 */
export function equityCurve(
  hands: number[],
  equity: (number | null)[],
  weights: number[],
  label: (combo: number) => string = String,
  maxPoints = 240,
): EquityCurve {
  const rows: { eq: number; w: number; c: number }[] = [];
  hands.forEach((c, k) => {
    const eq = equity[k];
    const w = weights[c] ?? 0;
    if (w > 0 && eq !== null && Number.isFinite(eq)) rows.push({ eq, w, c });
  });
  rows.sort((a, b) => a.eq - b.eq); // weakest first
  const total = rows.reduce((s, r) => s + r.w, 0);
  if (total <= 0)
    return { points: [], all: [], avg: Number.NaN, nuts: Number.NaN };
  let cum = 0;
  let sum = 0;
  let nutsW = 0;
  const all: CurvePoint[] = [];
  for (const r of rows) {
    cum += r.w;
    sum += r.w * r.eq;
    if (r.eq >= NUTS_EQUITY) nutsW += r.w;
    all.push({ x: cum / total, y: r.eq, hand: label(r.c) });
  }
  const step = Math.max(1, Math.ceil(all.length / maxPoints));
  const points = all.filter((_, i) => i % step === 0 || i === all.length - 1);
  return { points, all, avg: sum / total, nuts: nutsW / total };
}

/** The hand at share x of the range (weakest = 0, strongest = 1). */
export function pointAt(curve: EquityCurve, x: number): CurvePoint | null {
  const p = curve.all;
  if (!p.length) return null;
  for (const pt of p) if (pt.x >= x) return pt;
  return p[p.length - 1];
}
