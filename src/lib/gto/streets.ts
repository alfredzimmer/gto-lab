/**
 * Turn and river by re-solving in the browser.
 *
 * When a street's action closes, the next street is solved as its own
 * subgame. Each player's range is their reach in the current solution
 * (starting weights × their own action probabilities along the line), minus
 * combos blocked by the new card. The pot and stack come from the closed
 * line. The solver (WASM build of solver/postflop-rs) returns the same
 * schema as the flop library, so the study page treats all streets alike.
 *
 * Caveat: re-solving a later street with ranges fixed by the earlier
 * solution is the standard approach (it's what commercial tools do), but
 * isn't guaranteed to match a full-game solve. Each re-solve reports its
 * own exploitability.
 */

import type { BetTree, IndexedSolution, PostflopSolution } from "./postflop";
import {
  boardCards,
  indexSolution,
  reachAlong,
  streetContrib,
} from "./postflop";
import { FLOP_TREES, RESOLVE_TREE } from "./trees";

/** Card encoding shared by the browser-side solver helpers (deuce first). */
export const RANKS = "23456789TJQKA";
export const SUITS = "cdhs";

/** Card string ("Ah") to the solver's int encoding: suit*13 + rank (2 = 0). */
export function cardInt(card: string): number {
  const r = RANKS.indexOf(card[0]);
  const s = SUITS.indexOf(card[1]);
  if (r < 0 || s < 0) throw new Error(`bad card ${card}`);
  return s * 13 + r;
}

export function cardStr(c: number): string {
  return RANKS[c % 13] + SUITS[Math.floor(c / 13)];
}

/** Index of the combo {a, b} in the solver's 1326 order (itertools.combinations). */
export function comboIndex(x: number, y: number): number {
  const [a, b] = x < y ? [x, y] : [y, x];
  return a * 51 - (a * (a - 1)) / 2 + (b - a - 1);
}

/** All 1326 combos as card strings, in solver order. */
export const COMBO_STRINGS: string[] = (() => {
  const out: string[] = [];
  for (let a = 0; a < 52; a++)
    for (let b = a + 1; b < 52; b++) out.push(cardStr(a) + cardStr(b));
  return out;
})();

export interface SolveSpec {
  board: string;
  pot: number;
  stack: number;
  oop: number[];
  ip: number[];
  bet_tree: BetTree;
  iterations: number;
  report_every: number;
  target_pct_pot: number;
  /** also return per-hand EV and equity at every node */
  node_details?: boolean;
  /** 16-bit regret/strategy storage: half the memory (flop trees) */
  compress?: boolean;
}

const RANKS_HI = "AKQJT98765432";

/** "AKs"-style class label of a two-card combo string like "Ah Kh" / "AhKh". */
function classLabel(a: string, b: string): string {
  const [hi, lo] =
    RANKS_HI.indexOf(a[0]) <= RANKS_HI.indexOf(b[0]) ? [a, b] : [b, a];
  if (hi[0] === lo[0]) return hi[0] + lo[0];
  return hi[0] + lo[0] + (hi[1] === lo[1] ? "s" : "o");
}

/** Per-class weights (in `classes` order) spread onto the 1326 combos. */
export function classesToCombos(
  weights: number[],
  classes: string[],
): number[] {
  const idx = new Map(classes.map((c, i) => [c, i]));
  return COMBO_STRINGS.map((h) => {
    const i = idx.get(classLabel(h.slice(0, 2), h.slice(2, 4)));
    return i === undefined ? 0 : weights[i];
  });
}

/** What a flop solve needs to know about the pot. */
export interface FlopSpot {
  id: string;
  matchup: string;
  pot_type: string;
  oop: string;
  ip: string;
  pot: number;
  stack: number;
}

/**
 * Solver input for `flop` in `spot`, from each player's per-class preflop
 * range. The worker picks the tree (see trees.ts); `bet_tree` here is the
 * richest candidate. 16-bit storage keeps big trees in memory.
 */
export function flopSpec(
  spot: FlopSpot,
  ranges: [number[], number[]],
  classes: string[],
  flop: string,
  opts: { iterations?: number; target_pct_pot?: number } = {},
): SolveSpec {
  const cards = boardCards(flop);
  if (cards.length !== 3 || new Set(cards).size !== 3)
    throw new Error(`${flop} isn't a flop of three different cards`);
  const dead = new Set(cards.map(cardInt));
  const weights = ranges.map((r) => {
    const w = classesToCombos(r, classes);
    COMBO_STRINGS.forEach((h, i) => {
      if (dead.has(cardInt(h.slice(0, 2))) || dead.has(cardInt(h.slice(2, 4))))
        w[i] = 0;
    });
    return w;
  });
  for (const p of [0, 1] as const)
    if (!weights[p].some((x) => x > 0))
      throw new Error(
        `${p === 0 ? spot.oop : spot.ip} has no hands on this flop.`,
      );
  return {
    board: flop,
    pot: spot.pot,
    stack: spot.stack,
    oop: weights[0],
    ip: weights[1],
    bet_tree: FLOP_TREES[0],
    iterations: opts.iterations ?? 500,
    report_every: 10,
    target_pct_pot: opts.target_pct_pot ?? 0.5,
    compress: true,
    node_details: true,
  };
}

/**
 * Solver input for the street after `tokens` closes `s`'s street, with
 * `card` dealt. Callers check the street is closed (stateAt "street-over").
 */
export function nextStreetSpec(
  s: IndexedSolution,
  tokens: string[],
  card: string,
  opts: { iterations?: number; target_pct_pot?: number } = {},
): SolveSpec {
  const board = s.sol.flop + card;
  if (s.sol.flop.includes(card))
    throw new Error(`${card} is already on the board`);
  const dealt = cardInt(card);
  const reach = reachAlong(s, tokens);
  const weights: [number[], number[]] = [
    new Array(1326).fill(0),
    new Array(1326).fill(0),
  ];
  for (const p of [0, 1] as const) {
    s.sol.hands[p].forEach((h, i) => {
      const a = cardInt(h.slice(0, 2));
      const b = cardInt(h.slice(2, 4));
      if (a === dealt || b === dealt) return;
      weights[p][comboIndex(a, b)] = reach[p][i];
    });
  }
  // A line through a 0%-frequency action leaves a player with no hands.
  const names = [s.sol.spot.oop, s.sol.spot.ip];
  for (const p of [0, 1] as const) {
    if (!weights[p].some((w) => w > 0)) {
      throw new Error(
        `${names[p]} never takes this line in the solved strategy, so there's no range to solve the next street with. Go back and pick an action they actually take.`,
      );
    }
  }
  const c = streetContrib(s, tokens);
  const put = Math.max(c[0], c[1]);
  return {
    board,
    pot: s.sol.spot.pot + c[0] + c[1],
    stack: s.sol.spot.stack - put,
    oop: weights[0],
    ip: weights[1],
    bet_tree: RESOLVE_TREE,
    iterations: opts.iterations ?? 400,
    report_every: 25,
    target_pct_pot: opts.target_pct_pot ?? 0.5,
    node_details: true,
  };
}

/** The solver's CLI/WASM output schema (subset used here). */
export interface SolverOutput {
  /** added by the browser worker: the tree it solved with */
  bet_tree?: BetTree;
  iterations: number;
  exploitability: { iteration: number; pct_pot: number }[];
  ev: [number, number];
  hands: [number[], number[]];
  nodes: PostflopSolution["nodes"];
}

/** Wrap a re-solve's output in the flop-library schema. */
export function toSolution(
  parent: IndexedSolution,
  spec: SolveSpec,
  out: SolverOutput,
): IndexedSolution {
  return solutionFrom(parent.sol.spot, spec, out);
}

/** Wrap a solver output (flop, turn or river) in the flop-library schema. */
export function solutionFrom(
  spot: PostflopSolution["spot"],
  spec: SolveSpec,
  out: SolverOutput,
): IndexedSolution {
  const last = out.exploitability[out.exploitability.length - 1];
  const sol: PostflopSolution = {
    spot: { ...spot, pot: spec.pot, stack: spec.stack },
    flop: spec.board,
    bet_tree: out.bet_tree ?? spec.bet_tree,
    iterations: out.iterations,
    exploitability_pct_pot: last ? last.pct_pot : Number.NaN,
    ev: out.ev,
    hands: out.hands.map((hs) => hs.map((i) => COMBO_STRINGS[i])),
    weights: out.hands.map((hs, p) =>
      hs.map((i) => (p === 0 ? spec.oop[i] : spec.ip[i])),
    ),
    nodes: out.nodes,
  };
  return indexSolution(sol);
}
