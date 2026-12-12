/**
 * @jest-environment node
 */
import fs from "node:fs";
import path from "node:path";
import { describeFlopLine, dealFlop, flopSpots } from "./flop-trainer";
import { type PostflopSolution, indexSolution, reachAlong } from "./postflop";
import { grade } from "./trainer";

const s = indexSolution(
  JSON.parse(
    fs.readFileSync(
      path.join(
        __dirname,
        "../../../public/data/postflop/BTN-r2.5_BB-c/Kc7d2h.json",
      ),
      "utf8",
    ),
  ) as PostflopSolution,
);
const spots = flopSpots(s);

function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("spots: the root always, deeper lines less often", () => {
  const root = spots.find((x) => x.tokens.length === 0);
  expect(root?.freq).toBeCloseTo(1);
  for (const x of spots) expect(x.freq).toBeLessThanOrEqual(1 + 1e-9);
  expect(spots.length).toBeGreaterThan(5);
});

test("deals come from the acting player's range there", () => {
  const r = rng(7);
  for (let i = 0; i < 100; i++) {
    const d = dealFlop(s, spots, r);
    if (!d) throw new Error("no deal");
    const reach = reachAlong(s, d.spot.tokens)[d.spot.node.player];
    expect(reach[d.hand]).toBeGreaterThanOrEqual(1e-3);
    // As FlopTrainer does: node EVs are per player, not per action.
    const g = grade(
      { ...d.spot.node, ev: undefined },
      d.hand,
      d.spot.node.actions[0],
    );
    expect(g.mix.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 2);
    expect(g.evLoss).toBeUndefined();
  }
});

test("line description", () => {
  expect(describeFlopLine(s, [])).toBe("First to act");
  expect(describeFlopLine(s, ["x", "b1.82"])).toBe(
    "BB checks · BTN bets 1.82 (33%)",
  );
});
