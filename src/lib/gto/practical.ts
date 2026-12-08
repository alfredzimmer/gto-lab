/**
 * Typical ranges for cold-callers, whose solved ranges are distorted.
 *
 * The preflop model keeps every flop heads-up: players behind a flat call
 * can't overcall, and a flat caller is folded when the opener calls a
 * squeeze. That makes cold-calling expensive, so the equilibrium 3-bets its
 * strong hands and flats only leftovers, when it flats at all: CO/HJ/BTN
 * cold-calls of HJ/CO opens come out at 0 combos, SB flats the button with
 * ~5 (KJo), and BTN flats UTG with 58 combos of A9s, KJs, ATo, KQo and
 * 22-66 (no TT, QJs, JTs), so UTG bets its whole range on JJT. Solving a
 * flop from such a range says nothing.
 *
 * So every cold-caller (anyone but the big blind flatting an open) gets a
 * typical cold-calling range for its seat instead, and the page says so.
 * The big blind's flat is a real defence and stays solved. These ranges are
 * a modelling choice, not solver output; the real fix is a preflop tree
 * with overcalls (ROADMAP.md).
 */

import type { PreflopSpot } from "./preflop";

/** Cold-call (flat) range by the opener's seat, for an in-position caller. */
const COLD_CALL: Record<string, string> = {
  UTG: "66-TT, AJs-AQs, KQs, QJs, JTs, T9s",
  HJ: "44-TT, ATs-AQs, KJs-KQs, QJs, JTs, T9s, 98s, AQo",
  CO: "22-99, A9s-AJs, KTs-KQs, QTs+, JTs, T9s, 98s, 87s, AJo, KQo",
};

/** The small blind's flat (out of position, more squeezes behind it). */
const SB_FLAT = "22-99, ATs-AJs, KTs-KQs, QJs, JTs, T9s";

/** What a flat caller continues with when squeezed and the opener folds. */
const VS_SQUEEZE = "88-TT, AJs-AQs, KQs";

const RANKS = "AKQJT98765432";

/** Hand-class label from two ranks (higher first) and a suffix. */
function label(hi: string, lo: string, kind: "" | "s" | "o"): string {
  return hi === lo ? hi + lo : hi + lo + kind;
}

/**
 * Class labels in a range string: "22-99", "TT+", "77", "A9s-AJs",
 * "QTs+", "JTs", "AQo". Throws on anything else.
 */
export function parseRange(text: string): Set<string> {
  const out = new Set<string>();
  const ri = (c: string) => {
    const i = RANKS.indexOf(c);
    if (i < 0) throw new Error(`bad rank in ${text}`);
    return i;
  };
  for (const raw of text.split(",")) {
    const t = raw.trim();
    if (!t) continue;
    const m = t.match(
      /^([2-9TJQKA])([2-9TJQKA])([so]?)(\+)?(?:-([2-9TJQKA])([2-9TJQKA])([so]?))?$/,
    );
    if (!m) throw new Error(`can't read "${t}" in a range`);
    const [, a, b, kind, plus, c, d] = m;
    const k = kind as "" | "s" | "o";
    if (a === b) {
      // Pairs: "77", "TT+", "22-99".
      const lo = ri(a);
      const hi = plus ? 0 : c ? ri(c) : lo;
      for (let i = Math.min(lo, hi); i <= Math.max(lo, hi); i++)
        out.add(RANKS[i] + RANKS[i]);
      continue;
    }
    if (!k) throw new Error(`"${t}" needs s or o`);
    // Fixed high card, kicker range: "A9s-AJs", "QTs+" (up to just below Q).
    const top = ri(a);
    const k1 = ri(b);
    const k2 = plus ? top + 1 : d ? ri(d) : k1;
    if (c && c !== a)
      throw new Error(`"${t}": both ends need the same high card`);
    for (let i = Math.min(k1, k2); i <= Math.max(k1, k2); i++)
      if (i > top) out.add(label(a, RANKS[i], k));
  }
  return out;
}

export interface PracticalRange {
  /** 0 = out of position, 1 = in position (the spot's player order) */
  side: 0 | 1;
  position: string;
  /** combos the solved strategy actually brings here */
  solvedCombos: number;
  /** the range string used instead */
  text: string;
  weights: number[];
}

const CLASS_COMBOS = (c: string) =>
  c.length === 2 ? 6 : c.endsWith("s") ? 4 : 12;

export function comboCount(weights: number[], classes: string[]): number {
  return weights.reduce((s, w, i) => s + w * CLASS_COMBOS(classes[i]), 0);
}

/** The typical range for `position` along `spot`'s line, if there is one. */
function template(spot: PreflopSpot, position: string): string | null {
  const tokens = spot.path.split(" ").map((t) => t.split(":"));
  const open = tokens.find(([, a]) => a.startsWith("r"));
  if (!open) return null;
  const mine = tokens.filter(([p]) => p === position).map(([, a]) => a);
  // A cold-caller of the open: their first action is a call, and they're not
  // the big blind (whose flat is a solved defence).
  if (mine[0] !== "c" || position === "BB") return null;
  const flat = position === "SB" ? SB_FLAT : COLD_CALL[open[0]];
  if (!flat) return null;
  // Then squeezed and calling it: continue with the top of the flat range.
  if (mine.length > 1) {
    const keep = parseRange(VS_SQUEEZE);
    return [...parseRange(flat)].filter((c) => keep.has(c)).join(", ");
  }
  return flat;
}

/**
 * Each player's range for a flop solve in `spot`: the solved preflop range,
 * or a typical one for a cold-caller (see the header).
 */
export function spotRanges(
  spot: PreflopSpot,
  reach: Record<string, number[]>,
  classes: string[],
): { ranges: [number[], number[]]; practical: PracticalRange[] } {
  const practical: PracticalRange[] = [];
  const ranges = ([spot.oop, spot.ip] as const).map((pos, side) => {
    const solved = reach[pos];
    const n = comboCount(solved, classes);
    const text = template(spot, pos);
    if (!text) return solved;
    const set = parseRange(text);
    const weights = classes.map((c) => (set.has(c) ? 1 : 0));
    practical.push({
      side: side as 0 | 1,
      position: pos,
      solvedCombos: n,
      text,
      weights,
    });
    return weights;
  }) as [number[], number[]];
  return { ranges, practical };
}
