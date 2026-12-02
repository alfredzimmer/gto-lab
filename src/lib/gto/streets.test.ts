/**
 * @jest-environment node
 */
import fs from "node:fs";
import path from "node:path";
import { type PostflopSolution, indexSolution } from "./postflop";
import {
  COMBO_STRINGS,
  cardInt,
  cardStr,
  classesToCombos,
  comboIndex,
  flopSpec,
  nextStreetSpec,
  toSolution,
} from "./streets";
import { FLOP_LEAN, FLOP_TREES, LIBRARY_TREE } from "./trees";
import { WasmSolver, estimate_bytes, initSync } from "./wasm/postflop_rs.js";

const bt = {
  streets: {
    flop: { bets: [0.33, 0.75], raises: [3], bet_all_in: false },
    turn: { bets: [0.66], raises: [3], bet_all_in: false },
    river: { bets: [0.75], raises: [3], bet_all_in: false },
  },
  max_raises: 1,
};

describe("card and combo encoding", () => {
  test("matches the solver's order", () => {
    expect(cardInt("2c")).toBe(0);
    expect(cardInt("As")).toBe(51);
    expect(cardStr(cardInt("Th"))).toBe("Th");
    expect(COMBO_STRINGS).toHaveLength(1326);
    expect(COMBO_STRINGS[0]).toBe("2c3c");
    expect(COMBO_STRINGS[1325]).toBe("KsAs");
    for (const i of [0, 1, 50, 51, 777, 1325]) {
      const h = COMBO_STRINGS[i];
      expect(comboIndex(cardInt(h.slice(2)), cardInt(h.slice(0, 2)))).toBe(i);
    }
  });
});

describe("next street spec", () => {
  const sol: PostflopSolution = {
    spot: {
      id: "x",
      matchup: "BTN vs BB (srp)",
      pot_type: "srp",
      oop: "BB",
      ip: "BTN",
      pot: 5.5,
      stack: 97.5,
    },
    flop: "Kh7d2c",
    bet_tree: bt,
    iterations: 1,
    exploitability_pct_pot: 0,
    ev: [0, 0],
    hands: [
      ["AsAh", "4s5s"],
      ["QsKs", "6d6h"],
    ],
    weights: [
      [1, 0.5],
      [1, 1],
    ],
    nodes: [
      {
        path: "",
        player: 0,
        actions: ["x", "b1.82"],
        strategy: [
          [1, 1],
          [0, 0],
        ],
      },
      {
        path: "x",
        player: 1,
        actions: ["x", "b1.82"],
        strategy: [
          [0.5, 1],
          [0.5, 0],
        ],
      },
      {
        path: "x b1.82",
        player: 0,
        actions: ["f", "c"],
        strategy: [
          [0, 1],
          [1, 0],
        ],
      },
    ],
  };
  const s = indexSolution(sol);

  test("ranges follow the line; the dealt card blocks combos; pot grows", () => {
    const spec = nextStreetSpec(s, ["x", "b1.82", "c"], "4s");
    expect(spec.board).toBe("Kh7d2c4s");
    expect(spec.pot).toBeCloseTo(5.5 + 2 * 1.82);
    expect(spec.stack).toBeCloseTo(97.5 - 1.82);
    const ia = comboIndex(cardInt("As"), cardInt("Ah"));
    expect(spec.oop[ia]).toBe(1); // AA checked, then called
    // 4s5s is blocked by the 4s turn (and folded anyway)
    expect(spec.oop[comboIndex(cardInt("4s"), cardInt("5s"))]).toBe(0);
    expect(spec.ip[comboIndex(cardInt("Qs"), cardInt("Ks"))]).toBe(0.5); // bet half
    expect(spec.ip[comboIndex(cardInt("6d"), cardInt("6h"))]).toBe(0); // always checked
    expect(() => nextStreetSpec(s, ["x", "x"], "Kh")).toThrow();
  });
});

describe("flop spec", () => {
  const classes = ["AA", "AKs", "AKo", "72o"];
  const spot = {
    id: "BTN-r2.5_BB-c",
    matchup: "BTN vs BB (srp)",
    pot_type: "srp",
    oop: "BB",
    ip: "BTN",
    pot: 5.5,
    stack: 97.5,
  };

  test("class weights spread onto their combos", () => {
    const w = classesToCombos([1, 0.5, 0.25, 0], classes);
    const count = (x: number) => w.filter((v) => v === x).length;
    expect(count(1)).toBe(6); // AA
    expect(count(0.5)).toBe(4); // AKs
    expect(count(0.25)).toBe(12); // AKo
    expect(w[comboIndex(cardInt("Ah"), cardInt("Kh"))]).toBe(0.5);
    expect(w[comboIndex(cardInt("Kd"), cardInt("Ah"))]).toBe(0.25);
  });

  test("board cards block combos; pot, stack and 16-bit storage set", () => {
    const spec = flopSpec(
      spot,
      [
        [1, 1, 1, 1],
        [1, 0, 0, 0],
      ],
      classes,
      "Ah7d2c",
    );
    expect(spec.board).toBe("Ah7d2c");
    expect(spec.pot).toBe(5.5);
    expect(spec.stack).toBe(97.5);
    expect(spec.compress).toBe(true);
    expect(spec.bet_tree).toBe(FLOP_TREES[0]);
    expect(spec.ip.filter((v) => v > 0).length).toBe(3); // AA minus the Ah
    expect(spec.oop[comboIndex(cardInt("7c"), cardInt("2d"))]).toBe(1);
    expect(spec.oop[comboIndex(cardInt("7d"), cardInt("2s"))]).toBe(0);
  });

  test("rejects bad flops and empty ranges", () => {
    const r: [number[], number[]] = [
      [1, 1, 1, 1],
      [1, 1, 1, 1],
    ];
    expect(() => flopSpec(spot, r, classes, "AhAh2c")).toThrow();
    expect(() => flopSpec(spot, r, classes, "Ah7d")).toThrow();
    expect(() =>
      flopSpec(
        spot,
        [
          [1, 1, 1, 1],
          [0, 0, 0, 0],
        ],
        classes,
        "Kh7d2c",
      ),
    ).toThrow(/BTN has no hands/);
  });
});

describe("WASM solver", () => {
  beforeAll(() => {
    const bytes = fs.readFileSync(
      path.join(__dirname, "../../../public/wasm/postflop_rs_bg.wasm"),
    );
    initSync({ module: bytes });
  });

  test("polarized river converges to the closed-form equilibrium", () => {
    // OOP: nuts (JT, Broadway) or air (43); IP: bluff-catcher (88).
    // Pot-size bet: bet all value, bluff half the air; IP calls half.
    const oop = new Array(1326).fill(0);
    const ip = new Array(1326).fill(0);
    COMBO_STRINGS.forEach((h, i) => {
      const r = new Set([h[0], h[2]]);
      if (r.has("J") && r.has("T") && h[0] !== h[2]) oop[i] = 1;
      if (r.has("4") && r.has("3") && h[0] !== h[2]) oop[i] = 1;
      if (h[0] === "8" && h[2] === "8") ip[i] = 1;
    });
    const spec = {
      board: "AsKsQd7h2c",
      pot: 10,
      stack: 10,
      oop,
      ip,
      bet_tree: {
        streets: { river: { bets: [1.0], raises: [], bet_all_in: false } },
        max_raises: 0,
      },
      iterations: 2000,
      report_every: 500,
      target_pct_pot: null,
    };
    const solver = new WasmSolver(JSON.stringify(spec));
    while (!solver.done()) solver.step(100);
    const out = JSON.parse(solver.output());
    solver.free();
    const root = out.nodes.find((n: { path: string }) => n.path === "");
    const bet = root.actions.indexOf("a10");
    const byClass: Record<string, number[]> = { JT: [], "43": [] };
    out.hands[0].forEach((ci: number, k: number) => {
      const h = COMBO_STRINGS[ci];
      byClass[h.includes("J") ? "JT" : "43"].push(root.strategy[bet][k]);
    });
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    expect(mean(byClass.JT)).toBeCloseTo(1, 1);
    expect(mean(byClass["43"])).toBeCloseTo(0.5, 1);
    expect(out.ev[0]).toBeCloseTo(2.5, 1);
    // and the result wraps into the library schema
    const parent = indexSolution({
      spot: {
        id: "x",
        matchup: "m",
        pot_type: "srp",
        oop: "BB",
        ip: "BTN",
        pot: 10,
        stack: 10,
      },
      flop: "AsKsQd7h",
      bet_tree: spec.bet_tree as never,
      iterations: 1,
      exploitability_pct_pot: 0,
      ev: [0, 0],
      hands: [[], []],
      weights: [[], []],
      nodes: [],
    });
    const wrapped = toSolution(
      parent,
      { ...spec, target_pct_pot: 0.5 } as never,
      out,
    );
    expect(wrapped.sol.flop).toBe("AsKsQd7h2c");
    expect(
      wrapped.sol.hands[1].every((h) => h[0] === "8" && h[2] === "8"),
    ).toBe(true);
  });

  test("16-bit storage halves memory and still solves; finish() stops early", () => {
    const oop = new Array(1326).fill(0);
    const ip = new Array(1326).fill(0);
    COMBO_STRINGS.forEach((h, i) => {
      if (h.includes("A") || h[0] === h[2]) oop[i] = 1;
      if (h.includes("K") || h[0] === h[2]) ip[i] = 1;
    });
    const base = {
      board: "Kh7d2c5s",
      pot: 10,
      stack: 40,
      oop,
      ip,
      bet_tree: LIBRARY_TREE,
      iterations: 300,
      report_every: 50,
      target_pct_pot: 0.5,
    };
    const full = estimate_bytes(JSON.stringify(base));
    const half = estimate_bytes(JSON.stringify({ ...base, compress: true }));
    expect(half).toBe(full / 2);
    expect(
      estimate_bytes(JSON.stringify({ ...base, bet_tree: FLOP_LEAN })),
    ).toBeLessThan(full);

    const solver = new WasmSolver(JSON.stringify({ ...base, compress: true }));
    while (!solver.done()) solver.step(25);
    const out = JSON.parse(solver.output());
    solver.free();
    expect(out.exploitability.at(-1).pct_pot).toBeLessThanOrEqual(0.5);

    const early = new WasmSolver(JSON.stringify({ ...base, compress: true }));
    early.step(7);
    early.finish();
    expect(early.done()).toBe(true);
    const e = JSON.parse(early.output());
    early.free();
    expect(e.iterations).toBe(7);
    expect(e.exploitability.at(-1).iteration).toBe(7);
  });

  test("raise_all_in: false leaves only the sized raise", () => {
    const oop = new Array(1326).fill(0);
    const ip = new Array(1326).fill(0);
    oop[comboIndex(cardInt("Ac"), cardInt("Ad"))] = 1;
    ip[comboIndex(cardInt("Kc"), cardInt("Kd"))] = 1;
    const spec = (raise_all_in: boolean) => ({
      board: "2h7s9cTd3s",
      pot: 10,
      stack: 100,
      oop,
      ip,
      bet_tree: {
        streets: { river: { bets: [0.5], raises: [3], raise_all_in } },
        max_raises: 1,
      },
      iterations: 1,
      report_every: 1,
    });
    const facing = (raise_all_in: boolean) => {
      const s = new WasmSolver(JSON.stringify(spec(raise_all_in)));
      s.step(1);
      const out = JSON.parse(s.output());
      s.free();
      return out.nodes.find((n: { path: string }) => n.path === "x b5").actions;
    };
    expect(facing(true)).toEqual(["f", "c", "r15", "a100"]);
    expect(facing(false)).toEqual(["f", "c", "r15"]);
  });
});
