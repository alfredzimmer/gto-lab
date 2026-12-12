/**
 * Flop trainer: a decision on a library flop (precomputed, loads instantly)
 * and a hand from the range that reaches it, graded by the solution's
 * frequencies (trainer.ts `grade`). Library nodes store each hand's EV at
 * the node, not per action, so there's no EV-loss grading here.
 */

import {
  type IndexedSolution,
  type PostflopNode,
  actionInfo,
  displayCombo,
  reachAlong,
} from "./postflop";

export interface FlopSpot {
  tokens: string[];
  node: PostflopNode;
  /** how often the line happens given both starting ranges, 0..1 */
  freq: number;
}

function share(reach: number[], start: number[]): number {
  let a = 0;
  let b = 0;
  for (let i = 0; i < reach.length; i++) {
    a += reach[i];
    b += start[i];
  }
  return b > 0 ? a / b : 0;
}

/** Every flop decision with its line's frequency (both players' actions). */
export function flopSpots(s: IndexedSolution): FlopSpot[] {
  return s.sol.nodes
    .map((node) => {
      const tokens = node.path ? node.path.split(" ") : [];
      const r = reachAlong(s, tokens);
      const freq =
        share(r[0], s.sol.weights[0]) * share(r[1], s.sol.weights[1]);
      return { tokens, node, freq };
    })
    .filter((x) => x.freq > 1e-4);
}

export interface FlopDeal {
  spot: FlopSpot;
  /** index into sol.hands[player] */
  hand: number;
  /** display spelling, e.g. "KsQs" */
  combo: string;
}

function pick(weights: number[], rng: () => number): number {
  const total = weights.reduce((t, w) => t + w, 0);
  let x = rng() * total;
  for (let i = 0; i < weights.length; i++) {
    x -= weights[i];
    if (x < 0) return i;
  }
  return weights.length - 1;
}

/**
 * Deal a decision (by line frequency, square-rooted so raises still come
 * up) and a hand from the acting player's range there, leaning toward
 * mixed or close answers.
 */
export function dealFlop(
  s: IndexedSolution,
  spots: FlopSpot[],
  rng: () => number = Math.random,
): FlopDeal | null {
  if (!spots.length) return null;
  const spot =
    spots[
      pick(
        spots.map((x) => Math.sqrt(x.freq)),
        rng,
      )
    ];
  const p = spot.node.player;
  const reach = reachAlong(s, spot.tokens)[p];
  const w = reach.map((r, h) => {
    if (r < 1e-3) return 0;
    const top = Math.max(...spot.node.strategy.map((row) => row[h]));
    return r * (0.25 + (1 - top));
  });
  if (w.every((x) => x === 0)) return null;
  const hand = pick(w, rng);
  return { spot, hand, combo: displayCombo(s.sol.hands[p][hand]) };
}

/** "BB checks · BTN bets 1.82 (33%)" for the flop actions before a node. */
export function describeFlopLine(s: IndexedSolution, tokens: string[]): string {
  const names = [s.sol.spot.oop, s.sol.spot.ip];
  const parts: string[] = [];
  tokens.forEach((t, i) => {
    const before = tokens.slice(0, i);
    const node = s.nodes.get(before.join(" "));
    if (!node) return;
    const info = actionInfo(s, before, node).find((a) => a.token === t);
    const verb = (info?.label ?? t)
      .replace(/^Check$/, "checks")
      .replace(/^Bet /, "bets ")
      .replace(/^Call /, "calls ")
      .replace(/^Raise /, "raises to ")
      .replace(/^All-in /, "all-in ")
      .replace(/^Fold$/, "folds");
    parts.push(`${names[node.player]} ${verb}`);
  });
  return parts.length ? parts.join(" · ") : "First to act";
}
