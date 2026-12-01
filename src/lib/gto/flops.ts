/**
 * Any flop -> a solved flop.
 *
 * Suit relabelling doesn't change strategy, so every flop belongs to one of
 * 1,755 canonical classes (same rule as solver/scripts/flop_subset.py). If
 * the class is solved, the solution is shown exactly, relabelled into the
 * user's suits. Otherwise the nearest solved texture (weighted feature
 * distance, the same features and weights that chose the library subset) is
 * shown and clearly labelled as an approximation.
 */

import type { IndexedSolution } from "./postflop";
import { indexSolution } from "./postflop";

const RANKS = "23456789TJQKA";
const SUITS = "cdhs";
const PERMS: number[][] = (() => {
  const out: number[][] = [];
  const go = (cur: number[]) => {
    if (cur.length === 4) return void out.push(cur);
    for (let s = 0; s < 4; s++) if (!cur.includes(s)) go([...cur, s]);
  };
  go([]);
  return out;
})();

type Card = [rank: number, suit: number];

function parse(cards: string[]): Card[] {
  return cards.map((c) => [RANKS.indexOf(c[0]), SUITS.indexOf(c[1])]);
}

function sortForm(form: Card[]): Card[] {
  return [...form].sort((a, b) => b[0] - a[0] || a[1] - b[1]);
}

function lessThan(a: Card[], b: Card[]): boolean {
  for (let i = 0; i < a.length; i++) {
    if (a[i][0] !== b[i][0]) return a[i][0] > b[i][0]; // higher rank first
    if (a[i][1] !== b[i][1]) return a[i][1] < b[i][1];
  }
  return false;
}

export interface Canonical {
  /** canonical spelling, e.g. "Kc7d2h" */
  canon: string;
  /** suit char -> canonical suit char, for this flop */
  toCanon: Record<string, string>;
}

/** Canonical class of a flop (3 card strings) and the suit map into it. */
export function canonicalize(cards: string[]): Canonical {
  const parsed = parse(cards);
  let best: { form: Card[]; perm: number[] } | null = null;
  for (const perm of PERMS) {
    const form = sortForm(parsed.map(([r, s]) => [r, perm[s]] as Card));
    if (!best || lessThan(form, best.form)) best = { form, perm };
  }
  if (!best) throw new Error("no permutation");
  const { form, perm } = best;
  const toCanon: Record<string, string> = {};
  SUITS.split("").forEach((s, i) => {
    toCanon[s] = SUITS[perm[i]];
  });
  return { canon: form.map(([r, s]) => RANKS[r] + SUITS[s]).join(""), toCanon };
}

/** Relabel every card in a solution with `suitMap` (stored suit -> shown suit). */
export function relabelSolution(
  s: IndexedSolution,
  suitMap: Record<string, string>,
): IndexedSolution {
  const card = (c: string) => c[0] + suitMap[c[1]];
  const cards = (str: string) => {
    let out = "";
    for (let i = 0; i + 1 < str.length; i += 2)
      out += card(str.slice(i, i + 2));
    return out;
  };
  return indexSolution({
    ...s.sol,
    flop: cards(s.sol.flop),
    hands: s.sol.hands.map((hs) => hs.map(cards)),
  });
}

/** Suit map turning a solution stored as `stored` into the user's `wanted` flop (same class). */
export function suitMapBetween(
  stored: string[],
  wanted: string[],
): Record<string, string> {
  const a = canonicalize(stored);
  const b = canonicalize(wanted);
  if (a.canon !== b.canon) throw new Error("flops are not suit-isomorphic");
  const fromCanonToWanted: Record<string, string> = {};
  for (const [s, c] of Object.entries(b.toCanon)) fromCanonToWanted[c] = s;
  const out: Record<string, string> = {};
  for (const [s, c] of Object.entries(a.toCanon)) out[s] = fromCanonToWanted[c];
  return out;
}

export interface FlopTable {
  features: Map<string, number[]>;
  featureWeights: number[];
  subset: string[];
}

export async function loadFlopTable(): Promise<FlopTable> {
  const res = await fetch("/data/postflop/flops.json");
  if (!res.ok) throw new Error(`flop table: HTTP ${res.status}`);
  const d = (await res.json()) as {
    feature_weights: number[];
    flops: { flop: string; features: number[] }[];
    subset: string[];
  };
  return {
    features: new Map(d.flops.map((f) => [f.flop, f.features])),
    featureWeights: d.feature_weights,
    subset: d.subset,
  };
}

/** Closest solved class to `canon` by weighted texture distance. */
export function nearestSolved(
  table: FlopTable,
  canon: string,
  solved: string[],
): string | null {
  const f = table.features.get(canon);
  if (!f) return null;
  let best: string | null = null;
  let bestD = Number.POSITIVE_INFINITY;
  for (const s of solved) {
    const g = table.features.get(s);
    if (!g) continue;
    let d = 0;
    for (let i = 0; i < f.length; i++)
      d += (table.featureWeights[i] * (f[i] - g[i])) ** 2;
    if (d < bestD) {
      bestD = d;
      best = s;
    }
  }
  return best;
}
