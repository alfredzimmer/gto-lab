/**
 * The 169 starting-hand classes on the 13x13 grid, and the grid types the
 * preflop page fills in (see preflop.ts).
 *
 * A hand class ("AKs", "77", "T9o") stands for its combos: pairs 6,
 * suited 4, offsuit 12. Grid row/col 0 is the ace; suited classes sit above
 * the diagonal (col > row), offsuit below.
 */

export const RANK_CHARS = [
  "A",
  "K",
  "Q",
  "J",
  "T",
  "9",
  "8",
  "7",
  "6",
  "5",
  "4",
  "3",
  "2",
] as const;

export interface HandClass {
  label: string;
  /** grid row/col, 0 = Ace. Suited above the diagonal (col > row). */
  row: number;
  col: number;
  kind: "pair" | "suited" | "offsuit";
}

/** Combos per hand-class kind before any card removal. */
export const COMBOS_PER_KIND = { pair: 6, suited: 4, offsuit: 12 } as const;

export function handClasses(): HandClass[] {
  const out: HandClass[] = [];
  for (let row = 0; row < 13; row++) {
    for (let col = 0; col < 13; col++) {
      const hi = RANK_CHARS[Math.min(row, col)];
      const lo = RANK_CHARS[Math.max(row, col)];
      if (row === col)
        out.push({ label: `${hi}${lo}`, row, col, kind: "pair" });
      else if (col > row)
        out.push({ label: `${hi}${lo}s`, row, col, kind: "suited" });
      else out.push({ label: `${hi}${lo}o`, row, col, kind: "offsuit" });
    }
  }
  return out;
}

/** One concrete combo of a hand class with its exact strategy. */
export interface ComboStrategy {
  /** the two card ints, higher rank first */
  cards: [number, number];
  /** action probabilities aligned with `actions` */
  probs: number[];
}

export interface RangeCell extends HandClass {
  /** live combo count after dead-card removal (0 when fully blocked) */
  combos: number;
  /** average action probabilities aligned with `actions`; null when out of range */
  probs: number[] | null;
  /** every live combo with its own strategy (empty preflop) */
  comboList: ComboStrategy[];
}

export interface RangeGrid {
  cells: RangeCell[];
  /** legal action tokens at this node */
  actions: string[];
  /** combo-weighted average mix across the whole range */
  aggregate: number[];
  actingSeat: number;
}
