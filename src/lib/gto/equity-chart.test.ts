import { NUTS_EQUITY, equityCurve, valueAt } from "./equity-chart";

describe("equity curve", () => {
  test("sorted strongest first, weighted average and nuts share", () => {
    // combos 0..3 with equities and weights
    const weights = [1, 3, 0, 1];
    const c = equityCurve([0, 1, 2, 3], [0.9, 0.5, 1, null], weights);
    // combo 2 has weight 0, combo 3 has no equity: both skipped
    expect(c.avg).toBeCloseTo((0.9 * 1 + 0.5 * 3) / 4);
    expect(c.nuts).toBeCloseTo(1 / 4); // only the 0.9 hand is >= NUTS_EQUITY
    expect(NUTS_EQUITY).toBe(0.8);
    expect(c.points[0]).toEqual([0, 0.9]);
    expect(c.points[c.points.length - 1][0]).toBeCloseTo(1);
    expect(valueAt(c, 0.1)).toBeCloseTo(0.9);
    expect(valueAt(c, 0.9)).toBeCloseTo(0.5);
  });

  test("downsamples long curves but keeps both ends", () => {
    const n = 1000;
    const hands = Array.from({ length: n }, (_, i) => i);
    const eq = hands.map((i) => i / n);
    const c = equityCurve(hands, eq, new Array(n).fill(1), 100);
    expect(c.points.length).toBeLessThanOrEqual(102);
    expect(c.points[c.points.length - 1][0]).toBeCloseTo(1);
    expect(c.avg).toBeCloseTo(0.4995, 3);
  });

  test("empty range", () => {
    const c = equityCurve([0], [0.5], [0]);
    expect(c.points).toEqual([]);
    expect(Number.isNaN(c.avg)).toBe(true);
  });
});
