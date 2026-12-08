import fs from "node:fs";
import path from "node:path";
import {
  type PreflopData,
  actionLabels,
  contributions,
  describeLine,
  fmt,
  toCallAt,
  indexTree,
  preflopGrid,
  reachAlong,
  stateAt,
  studyLink,
  validLine,
} from "./preflop";

const data = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, "../../../public/data/preflop-6max.json"),
    "utf8",
  ),
) as PreflopData;
const tree = indexTree(data);
const folds = (n: number) => data.positions.slice(0, n).map((p) => `${p}:f`);
const idx = (label: string) => data.classes.indexOf(label);

describe("preflop explorer data", () => {
  test("root is UTG with fold/open", () => {
    const s = stateAt(tree, []);
    expect(s.kind).toBe("decision");
    if (s.kind !== "decision") return;
    expect(s.node.position).toBe("UTG");
    expect(s.node.actions).toEqual(["f", "r2.5"]);
  });

  test("opening ranges widen by position and grids aggregate correctly", () => {
    const opens = [0, 1, 2, 3, 4].map((k) => {
      const s = stateAt(tree, folds(k));
      if (s.kind !== "decision") throw new Error("expected decision");
      const g = preflopGrid(tree, folds(k), s.node);
      // Everyone folded to here, so the whole range is present.
      expect(g.rangePct).toBeCloseTo(100, 5);
      return g.aggregate[1];
    });
    for (let i = 1; i < opens.length; i++)
      expect(opens[i]).toBeGreaterThan(opens[i - 1]);
    expect(opens[0]).toBeGreaterThan(0.1);
    expect(opens[0]).toBeLessThan(0.22);
  });

  test("ranges narrow along the line: BB facing a BTN open", () => {
    const line = [...folds(3), "BTN:r2.5", "SB:f"];
    const s = stateAt(tree, line);
    expect(s.kind).toBe("decision");
    if (s.kind !== "decision") return;
    expect(s.node.position).toBe("BB");
    expect(actionLabels(tree, line, s.node)).toEqual({
      f: "Fold",
      c: "Call 1.5 BB",
      r10: "Raise to 10 BB (3-bet)",
    });
    const btn = reachAlong(tree, line).BTN;
    expect(btn[idx("AA")]).toBeGreaterThan(0.99);
    expect(btn[idx("72o")]).toBeLessThan(0.01);
    const grid = preflopGrid(tree, line, s.node);
    expect(grid.rangePct).toBeCloseTo(100, 5); // BB hasn't acted yet
  });

  test("terminal states: flop spot, fold-out, all-in", () => {
    const srp = [...folds(3), "BTN:r2.5", "SB:f", "BB:c"];
    const flop = stateAt(tree, srp);
    expect(flop.kind).toBe("flop");
    if (flop.kind === "flop") {
      expect(flop.spot.id).toBe("BTN-r2.5_BB-c");
      expect(flop.spot.pot).toBeCloseTo(5.5);
    }
    expect(contributions(tree, srp)).toMatchObject({
      BTN: 2.5,
      SB: 0.5,
      BB: 2.5,
    });

    const won = stateAt(tree, [...folds(3), "BTN:r2.5", "SB:f", "BB:f"]);
    expect(won).toEqual({ kind: "won", winner: "BTN" });
    expect(stateAt(tree, folds(5))).toEqual({ kind: "won", winner: "BB" });
  });
});

describe("line description", () => {
  test("names opens, 3-bets, squeezes and calls", () => {
    expect(describeLine([])).toBe("Unopened");
    expect(
      describeLine([...folds(3), "BTN:r2.5", "SB:f", "BB:r10", "BTN:c"]),
    ).toBe("BTN opens 2.5 · BB 3-bets 10 · BTN calls");
    expect(describeLine(["UTG:r2.5", "HJ:c", "CO:r10"])).toBe(
      "UTG opens 2.5 · HJ calls · CO squeezes 10",
    );
  });
});

describe("review regressions", () => {
  test("a call never resolves to a fold-out; rare pots are exported and flagged", () => {
    const s = stateAt(tree, ["UTG:r2.5", "HJ:c", "CO:r10", "UTG:f", "HJ:c"]);
    expect(s.kind).toBe("flop");
    if (s.kind === "flop") expect(s.spot.rare).toBe(true);
    for (const spot of data.spots)
      expect(stateAt(tree, spot.path.split(" ")).kind).toBe("flop");
  });

  test("untrained nodes are flagged by the solver export", () => {
    // HJ never flats UTG, so nobody reaches UTG's decision after a CO 3-bet.
    const dead = stateAt(tree, ["UTG:r2.5", "HJ:c", "CO:r10", "UTG:f"]);
    expect(
      dead.kind === "decision" && !dead.node.trained && dead.node.rare,
    ).toBe(true);
    const live = stateAt(tree, [...folds(3), "BTN:r2.5", "SB:f"]);
    expect(
      live.kind === "decision" && live.node.trained && !live.node.rare,
    ).toBe(true);
    // every untrained node is exactly uniform; every uniform node is flagged
    for (const n of data.nodes) {
      const uniform = n.strategy.every((row) =>
        row.every((v) => Math.abs(v - 1 / n.actions.length) < 1e-3),
      );
      expect(uniform).toBe(!n.trained);
    }
  });

  test("fold-outs come from the export, never guessed", () => {
    // HJ still has to act here, so this is not a fold-out
    expect(stateAt(tree, ["UTG:r2.5", "HJ:c", "CO:r10", "UTG:f"]).kind).toBe(
      "decision",
    );
    for (const f of data.folds) {
      expect(stateAt(tree, f.path.split(" ").filter(Boolean))).toEqual({
        kind: "won",
        winner: f.winner,
      });
    }
    expect(stateAt(tree, ["UTG:x"]).kind).toBe("unknown");
  });

  test("class order is enforced", () => {
    const swapped = {
      ...data,
      classes: [data.classes[1], data.classes[0], ...data.classes.slice(2)],
    };
    expect(() => indexTree(swapped)).toThrow(/class order/);
  });

  test("sizes keep two decimals and to-call is shared", () => {
    expect(fmt(17.25)).toBe("17.25");
    expect(fmt(20.7)).toBe("20.7");
    expect(fmt(100)).toBe("100");
    expect(fmt(2.5)).toBe("2.5");
    const sb = stateAt(tree, folds(4));
    if (sb.kind === "decision")
      expect(toCallAt(tree, folds(4), sb.node)).toBe(0.5);
  });
});

describe("study links", () => {
  test("validLine keeps the longest prefix the tree has", () => {
    const line = ["UTG:f", "HJ:f", "CO:f", "BTN:r2.5", "SB:f", "BB:c"];
    expect(validLine(tree, line)).toEqual(line);
    expect(validLine(tree, ["UTG:f", "HJ:r9", "CO:f"])).toEqual(["UTG:f"]);
    expect(validLine(tree, ["HJ:f"])).toEqual([]); // UTG acts first
  });
  test("studyLink encodes the line", () => {
    expect(studyLink(["UTG:f", "HJ:r2.5"])).toBe(
      "/study?line=UTG%3Af%20HJ%3Ar2.5",
    );
  });
});
