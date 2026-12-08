/**
 * @jest-environment node
 */
import "fake-indexeddb/auto";
import fs from "node:fs";
import path from "node:path";
import { parsePokerStars } from "./pokerstars";
import { results } from "./results";
import { allHands, clearHands, importHands } from "./store";

const { hands } = parsePokerStars(
  fs.readFileSync(path.join(__dirname, "__fixtures__/pokerstars.txt"), "utf8"),
);

beforeEach(() => clearHands());

test("importing is idempotent: within a file and across imports", async () => {
  expect(await importHands(hands)).toEqual({ added: 3, duplicates: 1 });
  expect(await importHands(hands)).toEqual({ added: 0, duplicates: 4 });
  const stored = await allHands();
  expect(stored.map((h) => h.id)).toEqual([
    "100000000001",
    "100000000002",
    "100000000003",
  ]);
});

test("results: cumulative, split by showdown, bb/100", async () => {
  await importHands(hands);
  const r = results(await allHands());
  expect(r.hands).toBe(3);
  expect(r.net).toBeCloseTo(2.74 - 11.5);
  expect(r.showdown).toBeCloseTo(-11.5);
  expect(r.nonShowdown).toBeCloseTo(2.74);
  expect(r.bb100).toBeCloseTo((100 * (2.74 - 11.5)) / 3, 1);
  expect(r.points.map((p) => p.n)).toEqual([0, 1, 2, 3]);
  expect(r.points[3].total).toBeCloseTo(r.net);
});
