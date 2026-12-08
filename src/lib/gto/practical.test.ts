/**
 * @jest-environment node
 */
import fs from "node:fs";
import path from "node:path";
import { comboCount, parseRange, spotRanges } from "./practical";
import { type PreflopData, indexTree, reachAlong } from "./preflop";

const data = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, "../../../public/data/preflop-6max.json"),
    "utf8",
  ),
) as PreflopData;
const tree = indexTree(data);
const rangesOf = (id: string) => {
  const spot = data.spots.find((s) => s.id === id);
  if (!spot) throw new Error(id);
  return spotRanges(spot, reachAlong(tree, spot.path.split(" ")), data.classes);
};

describe("parseRange", () => {
  test("pairs, kicker runs and plus forms", () => {
    expect([...parseRange("22-44")].sort()).toEqual(["22", "33", "44"]);
    expect(parseRange("JJ+").size).toBe(4);
    expect([...parseRange("A9s-AJs")].sort()).toEqual(["A9s", "AJs", "ATs"]);
    expect([...parseRange("QTs+")].sort()).toEqual(["QJs", "QTs"]);
    expect([...parseRange("AQo, KQs")].sort()).toEqual(["AQo", "KQs"]);
  });
  test("rejects nonsense", () => {
    expect(() => parseRange("AK")).toThrow();
    expect(() => parseRange("A9s-KJs")).toThrow();
    expect(() => parseRange("XYs")).toThrow();
  });
});

describe("spotRanges", () => {
  test("every heads-up pot gets a usable range for both players", () => {
    // Narrow but real ranges stay (calling a 4-bet: ~16 combos); cold-calls
    // are replaced, so every range is at least ~2 classes.
    for (const s of data.spots) {
      const { ranges } = rangesOf(s.id);
      for (const r of ranges)
        expect([s.id, comboCount(r, data.classes) >= 12]).toEqual([s.id, true]);
    }
  });

  test("solved ranges stay where they are meaningful", () => {
    expect(rangesOf("BTN-r2.5_BB-c").practical).toEqual([]); // BB's defence
    expect(rangesOf("UTG-r2.5_BB-c").practical).toEqual([]);
    expect(rangesOf("UTG-r2.5_BB-r10_UTG-r23_BB-c").practical).toEqual([]); // narrow 4-bet pot, but real
  });

  test("cold-callers get the typical range, labelled", () => {
    const sb = rangesOf("BTN-r2.5_SB-c");
    expect(sb.practical).toHaveLength(1);
    expect(sb.practical[0].position).toBe("SB");
    expect(sb.practical[0].solvedCombos).toBeLessThan(20);
    expect(sb.ranges[0]).toBe(sb.practical[0].weights); // SB is out of position
    // HJ never flats UTG in the solution (0 combos).
    const hj = rangesOf("UTG-r2.5_HJ-c");
    expect(hj.practical.map((x) => x.position)).toEqual(["HJ"]);
    // Squeezed and calling: the top of the flat range only.
    const sq = rangesOf("UTG-r2.5_HJ-c_BB-r12.5_HJ-c").practical[0];
    expect(sq.text).toBe("TT, 99, 88, AQs, AJs, KQs");
  });

  test("a sizeable but distorted cold-call is replaced too", () => {
    // BTN flats UTG with 58 combos of leftovers (A9s, KJs, ATo, KQo, 22-66).
    const btn = rangesOf("UTG-r2.5_BTN-c").practical;
    expect(btn.map((x) => x.position)).toEqual(["BTN"]);
    expect(btn[0].solvedCombos).toBeGreaterThan(50);
    expect(btn[0].text).toBe("66-TT, AJs-AQs, KQs, QJs, JTs, T9s");
  });
});
