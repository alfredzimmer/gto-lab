/**
 * Bet trees for solves in the browser.
 *
 * Flops: the worker takes the richest tree in FLOP_TREES whose regret and
 * strategy storage fits its memory budget (~1.7 GB threaded, the browser's
 * WebAssembly memory caps at 4 GB). Memory grows with both ranges' sizes and
 * with how many lines reach the river. Measured on K♥7♦2♣ (16-bit storage):
 * - 4-bet and 3-bet pots fit the library tree (3-bet BTN vs BB: ~0.8 GB);
 * - BTN vs BB single-raised pot (900 vs 443 combos) needs FLOP_LEAN:
 *   ~1.4 GB; the library tree would take ~3.9 GB.
 *
 * Turns and rivers are re-solved with the library tree: one street's subgame
 * is small enough at any pot size.
 */

import type { BetTree } from "./postflop";

/** The precomputed library's tree (solver/poker_solver/postflop/library_tree.json). */
export const LIBRARY_TREE: BetTree = {
  streets: {
    flop: { bets: [0.33, 0.75], raises: [3.0], bet_all_in: false },
    turn: { bets: [0.66], raises: [3.0], bet_all_in: false },
    river: { bets: [0.75], raises: [3.0], bet_all_in: false },
  },
  max_raises: 1,
};

/** Library sizes, raises to 3× only on flop and turn, no river raise. */
export const FLOP_MID: BetTree = {
  streets: {
    flop: { bets: [0.33, 0.75], raises: [3.0], raise_all_in: false },
    turn: { bets: [0.66], raises: [3.0], raise_all_in: false },
    river: { bets: [0.75], raises: [], raise_all_in: false },
  },
  max_raises: 1,
};

/** Flop as the library (raise 3×); turn and river bet or check, no raises. */
export const FLOP_LEAN: BetTree = {
  streets: {
    flop: { bets: [0.33, 0.75], raises: [3.0], raise_all_in: false },
    turn: { bets: [0.66], raises: [], raise_all_in: false },
    river: { bets: [0.75], raises: [], raise_all_in: false },
  },
  max_raises: 1,
};

/** Last resort for very wide ranges: one flop size. */
export const FLOP_MIN: BetTree = {
  streets: {
    flop: { bets: [0.33], raises: [3.0], raise_all_in: false },
    turn: { bets: [0.66], raises: [], raise_all_in: false },
    river: { bets: [0.75], raises: [], raise_all_in: false },
  },
  max_raises: 1,
};

export const FLOP_TREES: BetTree[] = [
  LIBRARY_TREE,
  FLOP_MID,
  FLOP_LEAN,
  FLOP_MIN,
];

export const RESOLVE_TREE = LIBRARY_TREE;
