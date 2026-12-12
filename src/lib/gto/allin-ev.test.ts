import { calledAllInStats, facingAllInStats } from "./allin-ev";
import { cardInt, comboIndex } from "./streets";

const combo = (h: string) =>
  comboIndex(cardInt(h.slice(0, 2)), cardInt(h.slice(2, 4)));
/** 1326-long array with the given combos set. */
function arr(entries: Record<string, number>, fill = 0): number[] {
  const a = new Array(1326).fill(fill);
  for (const [h, v] of Object.entries(entries)) a[combo(h)] = v;
  return a;
}

describe("facingAllInStats", () => {
  const base = {
    pot: 10,
    toCall: 5,
    caller: 1 as const,
    // shover (OOP) holds KcKd; caller holds AhAs (calls) or 7h2s (folds)
    weights: [arr({ KcKd: 1 }), arr({ AhAs: 1, "7h2s": 1 })] as [
      number[],
      number[],
    ],
    callProb: arr({ AhAs: 1, "7h2s": 0 }),
    equity: [
      arr({ KcKd: 0.5 }, Number.NaN),
      arr({ AhAs: 0.8, "7h2s": 0.2 }, Number.NaN),
    ] as [number[], number[]],
    shoverVsCalls: arr({ KcKd: 0.2 }, Number.NaN),
  };

  it("splits the pot exactly between caller and shover", () => {
    const [shover, caller] = facingAllInStats(base);
    // caller: AA calls (0.8 x 15 - 5 = 7), 72 folds (0) -> 3.5
    expect(caller?.ev).toBeCloseTo(3.5);
    // shover: half the time a fold (10), half AA calls (0.2 x 15 = 3) -> 6.5
    expect(shover?.ev).toBeCloseTo(6.5);
    expect((caller?.ev ?? 0) + (shover?.ev ?? 0)).toBeCloseTo(base.pot);
    // EQR = ev / (equity x pot)
    expect(caller?.eqr).toBeCloseTo(3.5 / (0.5 * 10));
    expect(shover?.eqr).toBeCloseTo(6.5 / (0.5 * 10));
  });

  it("applies card removal to the call frequency", () => {
    // The shover's AsKs holds the ace of spades: AhAs is blocked, so
    // only the folding 7h2s is left and the shover always takes the pot.
    const [shover] = facingAllInStats({
      ...base,
      weights: [arr({ AsKs: 1 }), base.weights[1]],
      equity: [arr({ AsKs: 0.5 }, Number.NaN), base.equity[1]],
      shoverVsCalls: arr({}, Number.NaN),
    });
    expect(shover?.ev).toBeCloseTo(10);
  });
});

describe("calledAllInStats", () => {
  it("gives each range its equity share of the pot", () => {
    const [a, b] = calledAllInStats(
      200,
      [arr({ KcKd: 1 }), arr({ AhAs: 1 })],
      [arr({ KcKd: 0.2 }, Number.NaN), arr({ AhAs: 0.8 }, Number.NaN)],
    );
    expect(a?.ev).toBeCloseTo(40);
    expect(b?.ev).toBeCloseTo(160);
    expect(b?.eqr).toBeCloseTo(1);
  });
});
