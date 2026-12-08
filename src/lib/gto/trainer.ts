/**
 * Preflop trainer: deal a decision from the solved preflop tree and grade
 * the answer against the solution's frequencies for that hand.
 *
 * Spots are drawn in proportion to how often they come up (the line's
 * frequency), flattened by a square root so 3-bet and 4-bet spots still
 * appear. The hand is drawn from the range that actually reaches the spot,
 * leaning toward hands whose answer isn't trivial: a pure fold of 72o
 * under the gun teaches little, a mixed AJo does.
 */

import {
  IN_RANGE,
  type PreflopNode,
  type PreflopTree,
  lineFrequency,
  reachAlong,
} from "./preflop";
import { COMBOS_PER_KIND, handClasses } from "./ranges";

const CLASSES = handClasses();

/** What kind of decision a spot is, from the raises before it. */
export type SpotKind = "open" | "vs-open" | "vs-3bet" | "vs-4bet";

export const SPOT_KINDS: { id: SpotKind; label: string }[] = [
  { id: "open", label: "Open" },
  { id: "vs-open", label: "Vs open" },
  { id: "vs-3bet", label: "Vs 3-bet" },
  { id: "vs-4bet", label: "Vs 4-bet+" },
];

export interface TrainerSpot {
  tokens: string[];
  node: PreflopNode;
  kind: SpotKind;
  /** how often the line comes up, fraction of deals */
  freq: number;
}

export function spotKind(tokens: string[]): SpotKind {
  const raises = tokens.filter((t) => /:[ra]/.test(t)).length;
  return raises === 0
    ? "open"
    : raises === 1
      ? "vs-open"
      : raises === 2
        ? "vs-3bet"
        : "vs-4bet";
}

/**
 * Every decision worth drilling: solved (trained), not a rare line, and
 * reached by the acting player with some hands. Unopened BB (a walk) has
 * no decision and isn't a node.
 */
export function trainerSpots(tree: PreflopTree): TrainerSpot[] {
  const out: TrainerSpot[] = [];
  for (const node of tree.data.nodes) {
    if (!node.trained || node.rare) continue;
    const tokens = node.path ? node.path.split(" ") : [];
    const freq = lineFrequency(tree, tokens);
    if (freq <= 0) continue;
    out.push({ tokens, node, kind: spotKind(tokens), freq });
  }
  return out;
}

export interface Deal {
  spot: TrainerSpot;
  /** hand-class index (grid order) */
  cls: number;
  /** e.g. "AhKd", higher rank first */
  combo: string;
}

/** Index of a weighted random pick; weights need not sum to 1. */
function pick(weights: number[], rng: () => number): number {
  const total = weights.reduce((s, w) => s + w, 0);
  let x = rng() * total;
  for (let i = 0; i < weights.length; i++) {
    x -= weights[i];
    if (x < 0) return i;
  }
  return weights.length - 1;
}

const SUITS = ["s", "h", "d", "c"];

/** A random concrete combo of a hand class, e.g. "AsKs" for AKs. */
export function randomCombo(cls: number, rng: () => number): string {
  const c = CLASSES[cls];
  const hi = c.label[0];
  const lo = c.label[1];
  const s1 = SUITS[Math.floor(rng() * 4)];
  if (c.kind === "suited") return `${hi}${s1}${lo}${s1}`;
  const others = SUITS.filter((s) => s !== s1);
  const s2 = others[Math.floor(rng() * 3)];
  return `${hi}${s1}${lo}${s2}`;
}

/**
 * Deal a spot and a hand. `kinds` and `positions` filter the spots (empty
 * = all). Returns null when nothing matches.
 */
export function deal(
  tree: PreflopTree,
  spots: TrainerSpot[],
  rng: () => number = Math.random,
  kinds: SpotKind[] = [],
  positions: string[] = [],
): Deal | null {
  const pool = spots.filter(
    (s) =>
      (!kinds.length || kinds.includes(s.kind)) &&
      (!positions.length || positions.includes(s.node.position)),
  );
  if (!pool.length) return null;
  const spot =
    pool[
      pick(
        pool.map((s) => Math.sqrt(s.freq)),
        rng,
      )
    ];
  const reach = reachAlong(tree, spot.tokens)[spot.node.position];
  const w = CLASSES.map((c, i) => {
    if (reach[i] < IN_RANGE) return 0;
    const top = Math.max(...spot.node.strategy.map((row) => row[i]));
    // A pure answer still comes up, a mixed or close one three times as often.
    return reach[i] * COMBOS_PER_KIND[c.kind] * (0.25 + (1 - top));
  });
  if (w.every((x) => x === 0)) return null;
  const cls = pick(w, rng);
  return { spot, cls, combo: randomCombo(cls, rng) };
}

export type Verdict = "best" | "ok" | "mistake";

export interface Grade {
  verdict: Verdict;
  /** the solution's frequency of the chosen action for this hand */
  freq: number;
  /** every action's frequency for this hand, aligned with node.actions */
  mix: number[];
  /** the most frequent action */
  best: string;
  /** each action's EV for this hand (bb), when the export has EVs */
  evs?: (number | null)[];
  /**
   * bb lost against the solution's own play of this hand (its
   * strategy-weighted EV), never negative; when the export has EVs
   */
  evLoss?: number;
}

/** Below this frequency an action counts as a mistake. */
export const OK_FREQ = 0.15;

/**
 * Grade `action` for hand class `cls` at `node`: best if it is the
 * solution's most frequent action (within 2 points), ok if the solution
 * takes it at least OK_FREQ of the time (a real part of the mix), else a
 * mistake.
 */
/** What grading needs from a decision: works for preflop and postflop nodes. */
export interface GradableNode {
  path: string;
  actions: string[];
  /** strategy[action][hand or class] */
  strategy: number[][];
  /** ev[action][hand or class] (preflop exports only) */
  ev?: (number | null)[][];
}

export function grade(node: GradableNode, cls: number, action: string): Grade {
  const mix = node.strategy.map((row) => row[cls]);
  const k = node.actions.indexOf(action);
  if (k < 0) throw new Error(`no action ${action} at ${node.path}`);
  const top = Math.max(...mix);
  const freq = mix[k];
  const verdict: Verdict =
    freq >= top - 0.02 ? "best" : freq >= OK_FREQ ? "ok" : "mistake";
  const out: Grade = {
    verdict,
    freq,
    mix,
    best: node.actions[mix.indexOf(top)],
  };
  const evs = node.ev?.map((row) => row[cls]);
  const mine = evs?.[k];
  if (evs && mine != null && evs.every((v, i) => v != null || mix[i] < 1e-9)) {
    // The solution's value for the hand: its mix over the actions it takes.
    const sol = evs.reduce<number>((s, v, i) => s + (v ?? 0) * mix[i], 0);
    out.evs = evs;
    out.evLoss = Math.max(0, sol - mine);
  }
  return out;
}

export interface Score {
  hands: number;
  best: number;
  ok: number;
  mistakes: number;
  /** consecutive answers that weren't mistakes */
  streak: number;
  /** total bb lost against the solution, over graded hands with EVs */
  evLost: number;
}

export const EMPTY_SCORE: Score = {
  hands: 0,
  best: 0,
  ok: 0,
  mistakes: 0,
  streak: 0,
  evLost: 0,
};

export function addToScore(s: Score, v: Verdict, evLoss = 0): Score {
  return {
    evLost: s.evLost + evLoss,
    hands: s.hands + 1,
    best: s.best + (v === "best" ? 1 : 0),
    ok: s.ok + (v === "ok" ? 1 : 0),
    mistakes: s.mistakes + (v === "mistake" ? 1 : 0),
    streak: v === "mistake" ? 0 : s.streak + 1,
  };
}
