/**
 * @jest-environment node
 */
import fs from "node:fs";
import path from "node:path";
import { type PreflopData, indexTree } from "../gto/preflop";
import { parsePokerStars } from "./pokerstars";
import { classLabel, reviewPreflop, reviewTotals } from "./preflop-review";

const tree = indexTree(
  JSON.parse(
    fs.readFileSync(
      path.join(__dirname, "../../../public/data/preflop-6max.json"),
      "utf8",
    ),
  ) as PreflopData,
);
const { hands } = parsePokerStars(
  fs.readFileSync(path.join(__dirname, "__fixtures__/pokerstars.txt"), "utf8"),
);

test("class labels", () => {
  expect(classLabel("AhKd")).toBe("AKo");
  expect(classLabel("8s9s")).toBe("98s");
  expect(classLabel("7c7d")).toBe("77");
});

test("the button's 2.5bb open with AKo is graded exactly", () => {
  const r = reviewPreflop(tree, hands[0]);
  expect(r.stopped).toBeNull();
  expect(r.offStack).toBe(false);
  expect(r.decisions).toHaveLength(1);
  const d = r.decisions[0];
  expect(d.node.position).toBe("BTN");
  expect(d.action).toBe("r2.5");
  expect(d.approx).toBe(false);
  expect(d.grade.verdict).toBe("best");
  expect(d.grade.evLoss).toBeCloseTo(0);
});

test("the big blind's call is graded with the defence strategy", () => {
  const r = reviewPreflop(tree, hands[1]);
  expect(r.decisions.map((d) => d.node.position)).toEqual(["BB"]);
  const g = r.decisions[0].grade;
  expect(g.mix.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 2);
  expect(g.evLoss).toBeDefined();
});

test("five-handed hands aren't graded against the 6-max tree", () => {
  const r = reviewPreflop(tree, hands[2]);
  expect(r.decisions).toEqual([]);
  expect(r.stopped).toMatch(/5 players/);
});

test("off sizes map to the nearest solved raise, marked approximate", () => {
  const h = {
    ...hands[0],
    preflop: ["UTG:f", "HJ:f", "CO:f", "BTN:r4", "SB:f", "BB:c"],
  };
  const d = reviewPreflop(tree, h).decisions[0];
  expect(d.action).toBe("r2.5");
  expect(d.approx).toBe(true);
});

test("a limp stops the review with a reason", () => {
  const h = { ...hands[0], heroPos: "BB", preflop: ["UTG:c", "HJ:f"] };
  const r = reviewPreflop(tree, h);
  expect(r.decisions).toEqual([]);
  expect(r.stopped).toMatch(/UTG limps/);
  expect(reviewTotals([r])).toEqual({ decisions: 0, mistakes: 0, evLost: 0 });
});
