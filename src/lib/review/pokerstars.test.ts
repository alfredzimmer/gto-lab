/**
 * @jest-environment node
 */
import fs from "node:fs";
import path from "node:path";
import { parsePokerStars } from "./pokerstars";

const text = fs.readFileSync(
  path.join(__dirname, "__fixtures__/pokerstars.txt"),
  "utf8",
);
const { hands, skipped } = parsePokerStars(text);

test("cash hands parse; a tournament is skipped with a reason", () => {
  expect(hands.map((h) => h.id)).toEqual([
    "100000000001",
    "100000000002",
    "100000000003",
    "100000000001", // the file repeats it; the store dedupes by key
  ]);
  expect(skipped).toEqual([
    { id: "100000000004", reason: "not a No Limit Hold'em cash hand" },
  ]);
});

test("a won pot with an uncalled bet returned", () => {
  const h = hands[0];
  expect(h.key).toBe("pokerstars:100000000001");
  expect(h.hero).toBe("Hero");
  expect(h.heroPos).toBe("BTN");
  expect(h.heroCards).toBe("AhKd");
  expect(h.board).toBe("Kh7d2c");
  expect(h.preflop).toEqual([
    "UTG:f",
    "HJ:f",
    "CO:f",
    "BTN:r2.5",
    "SB:f",
    "BB:c",
  ]);
  // In 1.25 + 0.85 - 0.85 returned = 1.25; collected 2.62 -> +1.37 = 2.74 bb
  expect(h.net).toBeCloseTo(2.74);
  expect(h.showdown).toBe(false);
  expect(h.bb).toBe(0.5);
  expect(h.currency).toBe("USD");
  expect(h.effStack).toBe(100);
});

test("a showdown loss from the big blind", () => {
  const h = hands[1];
  expect(h.heroPos).toBe("BB");
  expect(h.preflop).toEqual([
    "UTG:f",
    "HJ:f",
    "CO:f",
    "BTN:r2.5",
    "SB:f",
    "BB:c",
  ]);
  expect(h.board).toBe("Ts7c2d4hKd");
  // 1.25 + 1.50 + 3 = 5.75 lost = -11.5 bb
  expect(h.net).toBeCloseTo(-11.5);
  expect(h.showdown).toBe(true);
});

test("a sitting-out player isn't dealt in; folding preflop costs nothing", () => {
  const h = hands[2];
  expect(h.players).toBe(5);
  // 5 players from the dead-ish button: Erin (seat 6) sits out, so the
  // button is the seat before the next live seat.
  expect(h.heroPos).toBe("CO");
  expect(h.preflop[0]).toBe("HJ:r2.5");
  expect(h.net).toBe(0);
});
