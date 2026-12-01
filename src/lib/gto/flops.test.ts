/**
 * @jest-environment node
 */
import fs from "node:fs";
import path from "node:path";
import { type PostflopSolution, indexSolution } from "./postflop";
import {
  type FlopTable,
  canonicalize,
  nearestSolved,
  relabelSolution,
  suitMapBetween,
} from "./flops";

const table = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, "../../../public/data/postflop/flops.json"),
    "utf8",
  ),
) as {
  flops: { flop: string; weight: number; features: number[] }[];
  feature_weights: number[];
  subset: string[];
};

const cards = (f: string) => [f.slice(0, 2), f.slice(2, 4), f.slice(4, 6)];

describe("canonical flops (same rule as solver/scripts/flop_subset.py)", () => {
  test("known examples", () => {
    expect(canonicalize(cards("Kh7d2c")).canon).toBe("Kc7d2h");
    expect(canonicalize(cards("Ks7c2h")).canon).toBe("Kc7d2h");
    expect(canonicalize(cards("2c7dKh")).canon).toBe("Kc7d2h"); // order doesn't matter
    expect(canonicalize(cards("Th8h3h")).canon).toBe("Tc8c3c");
    expect(canonicalize(cards("QhQd5c")).canon).toBe("QcQd5h");
  });

  test("every Python canonical flop is a fixed point; 22,100 flops make 1,755 classes", () => {
    for (const f of table.flops)
      expect(canonicalize(cards(f.flop)).canon).toBe(f.flop);
    const RANKS = "23456789TJQKA";
    const SUITS = "cdhs";
    const all: string[] = [];
    for (let i = 0; i < 52; i++)
      all.push(RANKS[i % 13] + SUITS[Math.floor(i / 13)]);
    const counts = new Map<string, number>();
    for (let a = 0; a < 52; a++)
      for (let b = a + 1; b < 52; b++)
        for (let c = b + 1; c < 52; c++) {
          const k = canonicalize([all[a], all[b], all[c]]).canon;
          counts.set(k, (counts.get(k) ?? 0) + 1);
        }
    expect(counts.size).toBe(1755);
    for (const f of table.flops) expect(counts.get(f.flop)).toBe(f.weight);
  });
});

describe("relabelling a stored solution into the user's suits", () => {
  test("maps every card consistently", () => {
    const m = suitMapBetween(cards("Kh7d2c"), cards("Ks7c2h"));
    expect(m).toMatchObject({ h: "s", d: "c", c: "h" });
    const sol = indexSolution({
      spot: {
        id: "x",
        matchup: "m",
        pot_type: "srp",
        oop: "BB",
        ip: "BTN",
        pot: 5.5,
        stack: 97.5,
      },
      flop: "Kh7d2c",
      bet_tree: { streets: {}, max_raises: 1 },
      iterations: 1,
      exploitability_pct_pot: 0.4,
      ev: [0, 0],
      hands: [["AhKd", "8c9c"], ["QsQh"]],
      weights: [[1, 1], [1]],
      nodes: [],
    } as PostflopSolution);
    const r = relabelSolution(sol, m);
    expect(r.sol.flop).toBe("Ks7c2h");
    expect(r.sol.hands[0]).toEqual(["AsKc", "8h9h"]);
    expect(r.sol.hands[1]).toEqual(["QdQs"]);
    expect(() => suitMapBetween(cards("Kh7d2c"), cards("Kh8d2c"))).toThrow();
  });
});

describe("nearest solved texture", () => {
  test("prefers the same suit pattern and pairing", () => {
    const t: FlopTable = {
      features: new Map(table.flops.map((f) => [f.flop, f.features])),
      featureWeights: table.feature_weights,
      subset: table.subset,
    };
    const solved = ["Kc7d2h", "Tc8c3c", "QcQd5h", "Ac9d4h"];
    expect(nearestSolved(t, canonicalize(cards("Kh6d2c")).canon, solved)).toBe(
      "Kc7d2h",
    );
    expect(nearestSolved(t, canonicalize(cards("9s7s2s")).canon, solved)).toBe(
      "Tc8c3c",
    );
    expect(nearestSolved(t, canonicalize(cards("JsJd4c")).canon, solved)).toBe(
      "QcQd5h",
    );
  });
});
