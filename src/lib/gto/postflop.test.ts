import {
  type PostflopSolution,
  actionInfo,
  classOf,
  describeBetTree,
  displayCombo,
  indexSolution,
  postflopGrid,
  rangeStats,
  reachAlong,
  stateAt,
  streetContrib,
} from "./postflop";

// A tiny hand-built solution in the library's format: BTN vs BB, pot 5.5.
const sol: PostflopSolution = {
  spot: {
    id: "BTN-r2.5_BB-c",
    matchup: "BTN vs BB (srp)",
    pot_type: "srp",
    oop: "BB",
    ip: "BTN",
    pot: 5.5,
    stack: 97.5,
  },
  flop: "Kh7d2c",
  bet_tree: { streets: {}, max_raises: 1 },
  iterations: 150,
  exploitability_pct_pot: 1.9,
  ev: [-1, 1],
  hands: [
    ["AsAh", "3c4c"],
    ["QsKs", "5d6d"],
  ],
  weights: [
    [1, 0.5],
    [1, 1],
  ],
  nodes: [
    {
      path: "",
      player: 0,
      actions: ["x", "b1.82", "b4.12"],
      strategy: [
        [0.5, 1],
        [0.5, 0],
        [0, 0],
      ],
    },
    {
      path: "x",
      player: 1,
      actions: ["x", "b1.82", "b4.12"],
      strategy: [
        [0, 1],
        [1, 0],
        [0, 0],
      ],
    },
    {
      path: "x b1.82",
      player: 0,
      actions: ["f", "c", "r5.45", "a97.5"],
      strategy: [
        [0, 1],
        [1, 0],
        [0, 0],
        [0, 0],
      ],
    },
  ],
};
const s = indexSolution(sol);

describe("postflop study data", () => {
  test("combo display and classes", () => {
    expect(displayCombo("3c4c")).toBe("4c3c");
    expect(displayCombo("QsKs")).toBe("KsQs");
    expect(classOf("3c4c")).toBe("43s");
    expect(classOf("AsAh")).toBe("AA");
    expect(classOf("5d6h")).toBe("65o");
  });

  test("states: decision, fold, street over", () => {
    expect(stateAt(s, []).kind).toBe("decision");
    expect(stateAt(s, ["x", "b1.82", "f"])).toEqual({
      kind: "fold",
      winner: 1,
    });
    expect(stateAt(s, ["x", "x"])).toEqual({
      kind: "street-over",
      allIn: false,
    });
    expect(stateAt(s, ["x", "b1.82", "c"])).toEqual({
      kind: "street-over",
      allIn: false,
    });
    expect(streetContrib(s, ["x", "b1.82", "c"])).toEqual([1.82, 1.82]);
  });

  test("action labels use pot percentages", () => {
    const root = s.nodes.get("") ?? sol.nodes[0];
    const info = actionInfo(s, [], root);
    expect(info.map((a) => a.label)).toEqual([
      "Check",
      "Bet 1.82 (33%)",
      "Bet 4.12 (75%)",
    ]);
    const facing = actionInfo(s, ["x", "b1.82"], sol.nodes[2]);
    expect(facing.map((a) => a.label)).toEqual([
      "Fold",
      "Call 1.82",
      "Raise 5.45",
      "All-in 97.5",
    ]);
  });

  test("reach and grid aggregate by class with range weights", () => {
    const tokens = ["x", "b1.82"];
    const reach = reachAlong(s, tokens);
    expect(reach[0]).toEqual([0.5, 0.5]); // AA checked half; 43s (weight 0.5) always checked
    expect(reach[1]).toEqual([1, 0]); // KQs bets, 65s checks back
    const g = postflopGrid(s, sol.nodes[2], reach);
    const aa = g.cells.find((c) => c.label === "AA");
    expect(aa?.probs).toEqual([0, 1, 0, 0]);
    expect(aa?.weight).toBeCloseTo(0.5 / 6); // one combo at 0.5 of 6 live AA combos
    const k43 = g.cells.find((c) => c.label === "43s");
    expect(k43?.combos[0].cards).toBe("4c3c");
    expect(g.totalCombos).toBeCloseTo(1);
    expect(g.aggregate).toEqual([0.5, 0.5, 0, 0]);
  });

  test("grid carries per-hand EV (as pot share) and equity when present", () => {
    const reach = reachAlong(s, ["x", "b1.82"]);
    const node = {
      ...sol.nodes[2],
      ev: [
        [1.5, null],
        [0, 0],
      ],
      equity: [
        [0.9, null],
        [0.5, 0.5],
      ],
    };
    const g = postflopGrid(s, node, reach, 4);
    const aa = g.cells.find((c) => c.label === "AA");
    expect(aa?.combos[0].ev).toBeCloseTo(5.5); // 1.5 + offset 4
    expect(aa?.combos[0].equity).toBeCloseTo(0.9);
    expect(aa?.ev).toBeCloseTo(5.5);
    // a hand with no details (null) gets none
    const k43 = g.cells.find((c) => c.label === "43s");
    expect(k43?.combos[0].ev).toBeUndefined();
    expect(k43?.ev).toBeUndefined();
    // nodes without details are unchanged
    expect(postflopGrid(s, sol.nodes[2], reach).cells[0].ev).toBeUndefined();
  });
});

describe("bet tree description", () => {
  test("reads the solution's own tree", () => {
    expect(
      describeBetTree({
        streets: {
          flop: { bets: [0.33, 0.75], raises: [3], bet_all_in: false },
          turn: { bets: [0.66], raises: [3], bet_all_in: false },
          river: { bets: [0.75], raises: [3], bet_all_in: false },
        },
        max_raises: 1,
      }),
    ).toBe(
      "flop 33% / 75%, turn 66%, river 75%; 1 raise per street (3× or all-in)",
    );
  });
  test("describes streets that raise differently one by one", () => {
    expect(
      describeBetTree({
        streets: {
          flop: { bets: [0.33, 0.75], raises: [3], raise_all_in: false },
          turn: { bets: [0.66], raises: [], raise_all_in: false },
          river: { bets: [0.75], raises: [] },
        },
        max_raises: 1,
      }),
    ).toBe(
      "flop 33% / 75% (raise 3×), turn 66% (no raises), river 75% (raise all-in)",
    );
  });

  test("range stats: combos always, EV / equity / EQR with node details", () => {
    const tokens = ["x", "b1.82"];
    const reach = reachAlong(s, tokens);
    const plain = rangeStats(s, tokens, sol.nodes[2], reach);
    expect(plain[0]).toEqual({ combos: 1 });
    expect(plain[1]).toEqual({ combos: 1 });
    // Pot here: 5.5 + 0 + 1.82. BB holds AA (reach .5) and 43s (.5).
    const node = {
      ...sol.nodes[2],
      ev: [
        [2, 0],
        [-1, null],
      ],
      equity: [
        [0.9, 0.3],
        [0.4, null],
      ],
    };
    const [bb, btn] = rangeStats(s, tokens, node, reach);
    const pot = 5.5 + 1.82;
    // BB: mean EV 1 + half the starting pot (2.75) + 0 put in this street.
    expect(bb.combos).toBeCloseTo(1);
    expect(bb.ev).toBeCloseTo(3.75);
    expect(bb.equity).toBeCloseTo(0.6);
    expect(bb.eqr).toBeCloseTo(3.75 / (0.6 * pot));
    // BTN bet QsKs (reach 1) and checked 5d6d (reach 0, no details).
    expect(btn.ev).toBeCloseTo(-1 + 2.75 + 1.82);
    expect(btn.equity).toBeCloseTo(0.4);
  });
});
