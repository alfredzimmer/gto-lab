/**
 * 6-max preflop explorer: walks the solved preflop tree exported by
 * `solver/scripts/export_preflop_web.py` (public/data/preflop-6max.json).
 *
 * A line is a list of tokens like "UTG:r2.5", "HJ:f", "BB:c". The decision
 * node reached by a line is keyed by the joined tokens. Ranges are computed
 * here from the strategies: a player's weight on a hand class at a node is
 * the product of their own action probabilities along the line.
 */

import { fmt } from "./format";

import {
  COMBOS_PER_KIND,
  type RangeCell,
  type RangeGrid as RangeGridData,
  handClasses,
} from "./ranges";

const CLASSES = handClasses();
const CLASS_COMBOS = CLASSES.map((c) => COMBOS_PER_KIND[c.kind]);

export interface PreflopNode {
  path: string;
  position: string;
  actions: string[];
  /**
   * false when no opponent ever reaches the node: the solver never updated
   * it and `strategy` is the uniform placeholder, not solved play
   */
  trained: boolean;
  /** some player takes this line with < 0.01% of hands (noisier strategy) */
  rare: boolean;
  /** strategy[action][class], classes in 13x13 grid order (A..2) */
  strategy: number[][];
  /**
   * ev[action][class]: bb net for the hand if the player takes that action,
   * everyone following the strategy afterwards (null where the class can't
   * be here). Absent in older exports and on untrained nodes.
   */
  ev?: (number | null)[][];
}

export interface PreflopSpot {
  id: string;
  path: string;
  matchup: string;
  pot_type: string;
  /** line is (almost) never played in the solution; ranges are near empty */
  rare: boolean;
  ip: string;
  oop: string;
  pot: number;
  stack: number;
}

export interface PreflopData {
  positions: string[];
  blinds: Record<string, number>;
  stack: number;
  classes: string[];
  iterations: number;
  nashConvBB: number;
  nodes: PreflopNode[];
  spots: PreflopSpot[];
  /** every line that ends with everyone else folding, and who wins it */
  folds: { path: string; winner: string }[];
}

export interface PreflopTree {
  data: PreflopData;
  nodes: Map<string, PreflopNode>;
  spots: Map<string, PreflopSpot>;
  folds: Map<string, string>;
}

export const DATA_URL = "/data/preflop-6max.json";

/** Below this weight a hand class counts as not in the player's range. */
export const IN_RANGE = 0.005;

export function indexTree(data: PreflopData): PreflopTree {
  // Strategy column i is read as grid class i everywhere; refuse data whose
  // class order differs instead of showing every hand's neighbour.
  const labels = CLASSES.map((c) => c.label);
  if (
    data.classes.length !== 169 ||
    data.classes.some((c, i) => c !== labels[i])
  ) {
    throw new Error("preflop data: hand-class order does not match the grid");
  }
  return {
    data,
    nodes: new Map(data.nodes.map((n) => [n.path, n])),
    spots: new Map(data.spots.map((s) => [s.path, s])),
    folds: new Map(data.folds.map((f) => [f.path, f.winner])),
  };
}

export async function loadPreflopTree(): Promise<PreflopTree> {
  const res = await fetch(DATA_URL);
  if (!res.ok) throw new Error(`preflop data: HTTP ${res.status}`);
  return indexTree((await res.json()) as PreflopData);
}

export function pathOf(tokens: string[]): string {
  return tokens.join(" ");
}

export type PreflopState =
  | { kind: "decision"; node: PreflopNode }
  | { kind: "flop"; spot: PreflopSpot }
  | { kind: "allin" }
  | { kind: "won"; winner: string }
  /** a line the exported tree doesn't cover (should not happen) */
  | { kind: "unknown" };

/** Chips each position has put in after `tokens` (blinds included). */
export function contributions(
  tree: PreflopTree,
  tokens: string[],
): Record<string, number> {
  const c: Record<string, number> = {};
  for (const p of tree.data.positions) c[p] = tree.data.blinds[p] ?? 0;
  for (const t of tokens) {
    const [pos, act] = t.split(":");
    if (act === "c") c[pos] = Math.max(...Object.values(c));
    else if (act[0] === "r" || act[0] === "a") c[pos] = Number(act.slice(1));
  }
  return c;
}

export function stateAt(tree: PreflopTree, tokens: string[]): PreflopState {
  const path = pathOf(tokens);
  const node = tree.nodes.get(path);
  if (node) return { kind: "decision", node };
  const spot = tree.spots.get(path);
  if (spot) return { kind: "flop", spot };
  const winner = tree.folds.get(path);
  if (winner) return { kind: "won", winner };
  const last = tokens[tokens.length - 1] ?? "";
  const contrib = contributions(tree, tokens);
  if (
    last.endsWith(":c") &&
    Object.values(contrib).some((v) => v >= tree.data.stack)
  ) {
    return { kind: "allin" };
  }
  // Never guess an outcome the export doesn't list.
  return { kind: "unknown" };
}

/** Each position's per-class weight (own action probabilities) along `tokens`. */
export function reachAlong(
  tree: PreflopTree,
  tokens: string[],
): Record<string, number[]> {
  const reach: Record<string, number[]> = {};
  for (const p of tree.data.positions) reach[p] = new Array(169).fill(1);
  for (let i = 0; i < tokens.length; i++) {
    const node = tree.nodes.get(pathOf(tokens.slice(0, i)));
    if (!node) break;
    const k = node.actions.indexOf(tokens[i].split(":")[1]);
    if (k < 0) break;
    const r = reach[node.position];
    for (let c = 0; c < 169; c++) r[c] *= node.strategy[k][c];
  }
  return reach;
}

/** Fraction of all deals in which `pos` plays along `tokens` (own actions only). */
function massOf(reach: number[]): number {
  let m = 0;
  for (let c = 0; c < 169; c++) m += reach[c] * CLASS_COMBOS[c];
  return m / 1326;
}

/** How often the whole line happens (all players' actions), as a fraction of deals. */
export function lineFrequency(
  tree: PreflopTree,
  tokens: string[],
  reach = reachAlong(tree, tokens),
): number {
  return tree.data.positions.reduce((p, pos) => p * massOf(reach[pos]), 1);
}

/** Chips the player to act must add to match the biggest bet so far. */
export function toCallAt(
  tree: PreflopTree,
  tokens: string[],
  node: PreflopNode,
): number {
  const contrib = contributions(tree, tokens);
  return Math.max(...Object.values(contrib)) - (contrib[node.position] ?? 0);
}

/**
 * Range grid for the player to act: per-class action mix, with classes the
 * player never brings to this node left empty. The aggregate is weighted by
 * how often each class reaches the node times its combo count.
 */
export function preflopGrid(
  tree: PreflopTree,
  tokens: string[],
  node: PreflopNode,
  allReach = reachAlong(tree, tokens),
): RangeGridData & { rangePct: number } {
  const reach = allReach[node.position];
  const aggregate = new Array(node.actions.length).fill(0);
  let weight = 0;
  const cells: RangeCell[] = CLASSES.map((cls, i) => {
    const combos = CLASS_COMBOS[i];
    const inRange = reach[i] >= IN_RANGE;
    const probs = inRange
      ? node.actions.map((_, k) => node.strategy[k][i])
      : null;
    if (probs) {
      const w = reach[i] * combos;
      weight += w;
      probs.forEach((p, k) => {
        aggregate[k] += p * w;
      });
    }
    return { ...cls, combos, probs, comboList: [] };
  });
  return {
    cells,
    actions: node.actions,
    aggregate: aggregate.map((v) => (weight > 0 ? v / weight : 0)),
    actingSeat: tree.data.positions.indexOf(node.position),
    rangePct: (100 * weight) / 1326,
  };
}

/** What a raise at this point in the line is called. */
function raiseKind(tokens: string[]): string {
  const raises = tokens.filter((t) => /:[ra]/.test(t)).length;
  const called = tokens.some((t) => t.endsWith(":c"));
  if (raises === 0) return "open";
  if (raises === 1) return called ? "squeeze" : "3-bet";
  if (raises === 2) return "4-bet";
  return "5-bet";
}

/** Human-readable line without folds, e.g. "BTN opens 2.5 · BB 3-bets 10 · BTN calls". */
export function describeLine(tokens: string[]): string {
  const parts: string[] = [];
  tokens.forEach((t, i) => {
    const [pos, act] = t.split(":");
    if (act === "f") return;
    if (act === "c") parts.push(`${pos} calls`);
    else if (act[0] === "a") parts.push(`${pos} all-in`);
    else {
      const kind = raiseKind(tokens.slice(0, i));
      parts.push(
        `${pos} ${kind === "open" ? "opens" : `${kind}s`} ${fmt(Number(act.slice(1)))}`,
      );
    }
  });
  return parts.length ? parts.join(" · ") : "Unopened";
}

export function actionLabels(
  tree: PreflopTree,
  tokens: string[],
  node: PreflopNode,
): Record<string, string> {
  const toCall = toCallAt(tree, tokens, node);
  const kind = raiseKind(tokens);
  const out: Record<string, string> = {};
  for (const a of node.actions) {
    if (a === "f") out[a] = "Fold";
    else if (a === "c")
      out[a] = toCall > 0 ? `Call ${fmt(toCall)} BB` : "Check";
    else if (a[0] === "a") out[a] = `All-in (${fmt(Number(a.slice(1)))} BB)`;
    else out[a] = `Raise to ${fmt(Number(a.slice(1)))} BB (${kind})`;
  }
  return out;
}

/** Short legend names (no amounts) for the grid. */
export function actionNames(
  tokens: string[],
  node: PreflopNode,
): Record<string, string> {
  const kind = raiseKind(tokens);
  const out: Record<string, string> = {};
  for (const a of node.actions) {
    if (a === "f") out[a] = "Fold";
    else if (a === "c") out[a] = "Call";
    else if (a[0] === "a") out[a] = "All-in";
    else out[a] = kind[0].toUpperCase() + kind.slice(1);
  }
  return out;
}

export function actionColors(node: PreflopNode): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of node.actions) {
    out[a] =
      a === "f"
        ? "var(--gto-fold)"
        : a === "c"
          ? "var(--gto-call)"
          : a[0] === "a"
            ? "var(--gto-allin)"
            : "var(--gto-raise-pot)";
  }
  return out;
}

export { fmt };

/**
 * The longest prefix of `tokens` that the solved tree has, each token an
 * action of the decision before it (e.g. from a `?line=` link). Anything
 * after the first unknown token is dropped.
 */
export function validLine(tree: PreflopTree, tokens: string[]): string[] {
  const out: string[] = [];
  for (const t of tokens) {
    const node = tree.nodes.get(pathOf(out));
    const [pos, act] = t.split(":");
    if (!node || node.position !== pos || !node.actions.includes(act)) break;
    out.push(t);
  }
  return out;
}

/** A study page link that opens at this preflop line. */
export function studyLink(tokens: string[]): string {
  return `/study?line=${encodeURIComponent(tokens.join(" "))}`;
}
