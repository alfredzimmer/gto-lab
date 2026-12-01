import { NUTS_EQUITY, equityCurve, pointAt } from "./equity-chart";

describe("equity curve", () => {
  test("weakest first, weighted average, nuts share, hand labels", () => {
    const weights = [1, 3, 0, 1];
    const names = ["8s5s", "AhKd", "2c2d", "QsQh"];
    const c = equityCurve(
      [0, 1, 2, 3],
      [0.9, 0.5, 1, null],
      weights,
      (i) => names[i],
    );
    // combo 2 has weight 0, combo 3 has no equity: both skipped
    expect(c.avg).toBeCloseTo((0.9 * 1 + 0.5 * 3) / 4);
    expect(c.nuts).toBeCloseTo(1 / 4);
    expect(NUTS_EQUITY).toBe(0.8);
    expect(c.points[0]).toEqual({ x: 0.75, y: 0.5, hand: "AhKd" });
    expect(c.points[c.points.length - 1]).toEqual({
      x: 1,
      y: 0.9,
      hand: "8s5s",
    });
    expect(pointAt(c, 0.1)?.hand).toBe("AhKd");
    expect(pointAt(c, 0.99)?.hand).toBe("8s5s"); // the nuts sit at the right
  });

  test("downsamples long curves but keeps the strongest hand", () => {
    const n = 1000;
    const hands = Array.from({ length: n }, (_, i) => i);
    const c = equityCurve(
      hands,
      hands.map((i) => i / n),
      new Array(n).fill(1),
      String,
      100,
    );
    expect(c.points.length).toBeLessThanOrEqual(102);
    expect(c.points[c.points.length - 1]).toMatchObject({ x: 1, hand: "999" });
    expect(c.avg).toBeCloseTo(0.4995, 3);
    // hover lookups use every hand, not the downsampled points
    expect(c.all).toHaveLength(n);
    expect(pointAt(c, 0.5005)?.hand).toBe("500");
  });

  test("empty range", () => {
    const c = equityCurve([0], [0.5], [0]);
    expect(c.points).toEqual([]);
    expect(c.all).toEqual([]);
    expect(pointAt(c, 0.5)).toBeNull();
  });
});
