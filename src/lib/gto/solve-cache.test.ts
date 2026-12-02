/**
 * @jest-environment node
 */
import "fake-indexeddb/auto";
import type { PostflopSolution } from "./postflop";
import {
  MAX_ENTRIES,
  clearFlopSolves,
  flopCacheKey,
  hash53,
  loadFlopSolve,
  saveFlopSolve,
} from "./solve-cache";

const parts = {
  spot: "BTN-r2.5_BB-c",
  canon: "Kh8d3c",
  pot: 5.5,
  stack: 97.5,
  ranges: [
    [1, 0.5, 0],
    [0, 1, 0.25],
  ] as [number[], number[]],
  target: 0.5,
  trees: [{ max_raises: 1 }],
};

function fakeSolution(flop: string): PostflopSolution {
  return {
    spot: {
      id: parts.spot,
      matchup: "BTN vs BB",
      pot_type: "SRP",
      oop: "BB",
      ip: "BTN",
      pot: parts.pot,
      stack: parts.stack,
    },
    flop,
    bet_tree: { streets: {}, max_raises: 1 },
    iterations: 120,
    exploitability_pct_pot: 0.42,
    ev: [2.1, 3.4],
    hands: [["AhKh"], ["QsQd"]],
    weights: [[1], [0.5]],
    nodes: [],
  };
}

beforeEach(() => clearFlopSolves());

describe("flopCacheKey", () => {
  test("is stable for equal inputs", () => {
    expect(flopCacheKey(parts)).toBe(flopCacheKey({ ...parts }));
  });

  test("changes with anything that changes the solve", () => {
    const base = flopCacheKey(parts);
    const variants = [
      { ...parts, canon: "Kh8d3d" },
      { ...parts, pot: 6 },
      { ...parts, stack: 97 },
      { ...parts, target: 0.3 },
      { ...parts, trees: [{ max_raises: 2 }] },
      // same pot reached by another preflop line: different ranges
      { ...parts, ranges: [[1, 0.5, 0.01], parts.ranges[1]] },
    ];
    for (const v of variants)
      expect(flopCacheKey(v as typeof parts)).not.toBe(base);
  });

  test("hash53 gives 14 hex digits", () => {
    expect(hash53("")).toMatch(/^[0-9a-f]{14}$/);
    expect(hash53("a")).not.toBe(hash53("b"));
  });
});

describe("stored flop solves", () => {
  test("a saved solve loads back", async () => {
    const key = flopCacheKey(parts);
    expect(await loadFlopSolve(key)).toBeNull();
    await saveFlopSolve(key, fakeSolution("Kh8d3c"));
    const got = await loadFlopSolve(key);
    expect(got?.flop).toBe("Kh8d3c");
    expect(got?.exploitability_pct_pot).toBe(0.42);
    expect(got?.hands).toEqual([["AhKh"], ["QsQd"]]);
  });

  test("saving again replaces the entry", async () => {
    const key = flopCacheKey(parts);
    await saveFlopSolve(key, fakeSolution("Kh8d3c"));
    await saveFlopSolve(key, fakeSolution("Ks8h3d"));
    expect((await loadFlopSolve(key))?.flop).toBe("Ks8h3d");
  });

  test("keeps only the most recently used entries", async () => {
    const now = jest.spyOn(Date, "now");
    let t = 1_000;
    now.mockImplementation(() => t++);
    try {
      for (let i = 0; i < MAX_ENTRIES; i++)
        await saveFlopSolve(`k${i}`, fakeSolution(`f${i}`));
      // Using k0 makes k1 the least recently used.
      expect(await loadFlopSolve("k0")).not.toBeNull();
      await saveFlopSolve("new", fakeSolution("new"));
      expect(await loadFlopSolve("k1")).toBeNull();
      expect(await loadFlopSolve("k0")).not.toBeNull();
      expect(await loadFlopSolve("k2")).not.toBeNull();
      expect(await loadFlopSolve("new")).not.toBeNull();
    } finally {
      now.mockRestore();
    }
  });
});
