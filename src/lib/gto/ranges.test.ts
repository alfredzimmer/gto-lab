import { COMBOS_PER_KIND, handClasses } from "./ranges";

describe("handClasses", () => {
  const classes = handClasses();

  test("169 classes, 1326 combos", () => {
    expect(classes).toHaveLength(169);
    expect(classes.reduce((n, c) => n + COMBOS_PER_KIND[c.kind], 0)).toBe(1326);
  });

  test("grid layout: pairs on the diagonal, suited above, offsuit below", () => {
    const at = (row: number, col: number) =>
      classes.find((c) => c.row === row && c.col === col)?.label;
    expect(at(0, 0)).toBe("AA");
    expect(at(0, 1)).toBe("AKs");
    expect(at(1, 0)).toBe("AKo");
    expect(at(12, 12)).toBe("22");
    expect(at(11, 12)).toBe("32s");
  });
});
