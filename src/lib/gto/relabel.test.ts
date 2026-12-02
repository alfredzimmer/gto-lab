/**
 * @jest-environment node
 *
 * A library flop shown under other suits must keep each combo's meaning:
 * the combo whose suit isn't on the board (no flush potential) has to stay
 * the one whose suit isn't on the shown board.
 */
import fs from "node:fs";
import path from "node:path";
import { relabelSolution, suitMapBetween } from "./flops";
import {
  type PostflopSolution,
  boardCards,
  indexSolution,
  reachAlong,
} from "./postflop";

const stored = indexSolution(
  JSON.parse(
    fs.readFileSync(
      path.join(
        __dirname,
        "../../../public/data/postflop/BTN-r2.5_BB-c/KcQdTh.json",
      ),
      "utf8",
    ),
  ) as PostflopSolution,
);

/** Strategy of each J9s combo of `player` at `line`, keyed by its suit. */
function j9s(s: ReturnType<typeof indexSolution>, line: string) {
  const node = s.nodes.get(line);
  if (!node) throw new Error(line);
  const out: Record<string, number[]> = {};
  s.sol.hands[node.player].forEach((h, i) => {
    if ([h[0], h[2]].sort().join("") === "9J" && h[1] === h[3])
      out[h[1]] = node.strategy.map((row) => row[i]);
  });
  return out;
}

const freeSuit = (flop: string) =>
  "cdhs".split("").find((s) => !boardCards(flop).some((c) => c[1] === s));

test("suit map sends the stored free suit to the shown free suit", () => {
  const map = suitMapBetween(["Kc", "Qd", "Th"], ["Ks", "Qd", "Th"]);
  expect(map).toEqual({ c: "s", d: "d", h: "h", s: "c" });
});

test("relabelled strategies keep their meaning (KcQdTh shown as KsQdTh)", () => {
  const shown = relabelSolution(
    stored,
    suitMapBetween(["Kc", "Qd", "Th"], ["Ks", "Qd", "Th"]),
  );
  expect(shown.sol.flop).toBe("KsQdTh");
  const line = "x b4.12"; // BB check-raise spot, where J9s splits by suit
  const before = j9s(stored, line);
  const after = j9s(shown, line);
  // The free suit's combo plays the same in both, under its own label.
  expect(after[freeSuit("KsQdTh") as string]).toEqual(
    before[freeSuit("KcQdTh") as string],
  );
  // And each board suit maps to the matching board suit.
  expect(after.s).toEqual(before.c); // shares the king's suit
  expect(after.d).toEqual(before.d);
  expect(after.h).toEqual(before.h);
  // Reach follows the same mapping through the whole line.
  const r0 = reachAlong(stored, line.split(" "));
  const r1 = reachAlong(shown, line.split(" "));
  expect(r1).toEqual(r0); // same hand order, so identical vectors
});
