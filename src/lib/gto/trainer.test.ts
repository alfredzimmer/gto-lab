/**
 * @jest-environment node
 */
import fs from "node:fs";
import path from "node:path";
import { type PreflopData, indexTree } from "./preflop";
import {
  EMPTY_SCORE,
  addToScore,
  deal,
  grade,
  randomCombo,
  spotKind,
  trainerSpots,
} from "./trainer";

const data = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, "../../../public/data/preflop-6max.json"),
    "utf8",
  ),
) as PreflopData;
const tree = indexTree(data);
const spots = trainerSpots(tree);

/** Deterministic rng (mulberry32). */
function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("trainer spots", () => {
  test("kinds from the raises before the decision", () => {
    expect(spotKind([])).toBe("open");
    expect(spotKind(["UTG:f", "HJ:r2.5"])).toBe("vs-open");
    expect(spotKind(["UTG:r2.5", "HJ:r7.5"])).toBe("vs-3bet");
    expect(spotKind(["UTG:r2.5", "HJ:r7.5", "UTG:r17"])).toBe("vs-4bet");
  });

  test("only solved, reachable decisions; every kind is present", () => {
    expect(spots.length).toBeGreaterThan(20);
    for (const s of spots) {
      expect(s.node.trained && !s.node.rare).toBe(true);
      expect(s.freq).toBeGreaterThan(0);
    }
    const kinds = new Set(spots.map((s) => s.kind));
    expect([...kinds].sort()).toEqual(
      ["open", "vs-3bet", "vs-4bet", "vs-open"].sort(),
    );
    // UTG's open is reached on every deal.
    expect(spots.find((s) => s.tokens.length === 0)?.freq).toBeCloseTo(1);
  });
});

describe("deal", () => {
  test("hands come from the range that reaches the spot", () => {
    const r = rng(1);
    for (let i = 0; i < 200; i++) {
      const d = deal(tree, spots, r);
      if (!d) throw new Error("no deal");
      // The acting player's own earlier actions must allow this hand.
      let w = 1;
      d.spot.tokens.forEach((t, j) => {
        const node = tree.nodes.get(d.spot.tokens.slice(0, j).join(" "));
        if (node?.position !== d.spot.node.position) return;
        w *= node.strategy[node.actions.indexOf(t.split(":")[1])][d.cls];
      });
      expect(w).toBeGreaterThan(0.004);
      expect(d.combo).toHaveLength(4);
    }
  });

  test("filters by kind and position; nothing matching gives null", () => {
    const r = rng(2);
    for (let i = 0; i < 50; i++) {
      const d = deal(tree, spots, r, ["vs-3bet"], ["UTG"]);
      expect(d?.spot.kind).toBe("vs-3bet");
      expect(d?.spot.node.position).toBe("UTG");
    }
    expect(deal(tree, spots, r, ["open"], ["BB"])).toBeNull();
  });

  test("combos match their class", () => {
    const r = rng(3);
    // AA (index 0), AKs (1), AKo (13)
    expect(randomCombo(0, r)).toMatch(/^A[shdc]A[shdc]$/);
    const s = randomCombo(1, r);
    expect(s[0] + s[2]).toBe("AK");
    expect(s[1]).toBe(s[3]);
    const o = randomCombo(13, r);
    expect(o[1]).not.toBe(o[3]);
    const p = randomCombo(0, r);
    expect(p[1]).not.toBe(p[3]);
  });
});

describe("grade", () => {
  const node = {
    path: "x",
    position: "BTN",
    actions: ["f", "c", "r7.5"],
    trained: true,
    rare: false,
    strategy: [[0.05], [0.6], [0.35]],
  };
  test("best, ok within the mix, mistake below 15%", () => {
    expect(grade(node, 0, "c").verdict).toBe("best");
    expect(grade(node, 0, "r7.5").verdict).toBe("ok");
    const g = grade(node, 0, "f");
    expect(g.verdict).toBe("mistake");
    expect(g.best).toBe("c");
    expect(g.freq).toBeCloseTo(0.05);
  });
  test("EV loss against the solution's own mix", () => {
    const withEv = { ...node, ev: [[-1], [0.5], [0.4]] };
    // Solution: .05 * -1 + .6 * .5 + .35 * .4 = 0.39
    expect(grade(withEv, 0, "c").evLoss).toBeCloseTo(0);
    expect(grade(withEv, 0, "r7.5").evLoss).toBeCloseTo(0);
    expect(grade(withEv, 0, "f").evLoss).toBeCloseTo(1.39);
    expect(grade(node, 0, "f").evLoss).toBeUndefined();
  });

  test("exported EVs: the solution's actions are within a hair of each other", () => {
    // Mixed hands are indifferent at equilibrium: no action the solver
    // takes loses much.
    for (const sp of spots.slice(0, 40))
      for (let c = 0; c < 169; c++)
        sp.node.actions.forEach((a, k) => {
          if (sp.node.strategy[k][c] < 0.2) return;
          const g = grade(sp.node, c, a);
          if (g.evLoss !== undefined) expect(g.evLoss).toBeLessThan(0.15);
        });
  });

  test("score and streak", () => {
    let s = EMPTY_SCORE;
    s = addToScore(s, "best");
    s = addToScore(s, "ok");
    expect(s.streak).toBe(2);
    s = addToScore(s, "mistake");
    expect(s).toEqual({
      hands: 3,
      best: 1,
      ok: 1,
      mistakes: 1,
      streak: 0,
      evLost: 0,
    });
    expect(addToScore(s, "ok", 0.25).evLost).toBeCloseTo(0.25);
  });
});
