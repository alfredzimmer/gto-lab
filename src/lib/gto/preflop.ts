/**
 * 6-max preflop explorer: walks the solved preflop tree exported by
 * `solver/scripts/export_preflop_web.py` (public/data/preflop-6max.json).
 *
 * A line is a list of tokens like "UTG:r2.5", "HJ:f", "BB:c". The decision
 * node reached by a line is keyed by the joined tokens. Ranges are computed
 * here from the strategies: a player's weight on a hand class at a node is
 * the product of their own action probabilities along the line.
 */

import {
  type RangeCell,
  type RangeGrid as RangeGridData,
  handClasses,
} from "./ranges";

export interface PreflopNode {
  path: string;
  position: string;
  actions: string[];
  /** strategy[action][class], classes in 13x13 grid order (A..2) */
  strategy: number[][];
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
}

export interface PreflopTree {
  data: PreflopData;
  nodes: Map<string, PreflopNode>;
  spots: Map<string, PreflopSpot>;
}

export const DATA_URL = "/data/preflop-6max.json";

/** Below this weight a hand class counts as not in the player's range. */
export const IN_RANGE = 0.005;

export function indexTree(data: PreflopData): PreflopTree {
  return {
    data,
    nodes: new Map(data.nodes.map((n) => [n.path, n])),
    spots: new Map(data.spots.map((s) => [s.path, s])),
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
  const last = tokens[tokens.length - 1] ?? "";
  const contrib = contributions(tree, tokens);
  if (
    last.endsWith(":c") &&
    Object.values(contrib).some((v) => v >= tree.data.stack)
  ) {
    return { kind: "allin" };
  }
  // Only a fold can end the hand without a node or spot; never guess a
  // winner after a call.
  if (!last.endsWith(":f")) return { kind: "unknown" };
  // Everyone else folded: the last aggressor (or the big blind) wins.
  let winner = tree.data.positions[tree.data.positions.length - 1];
  for (const t of tokens) {
    const [pos, act] = t.split(":");
    if (act[0] === "r" || act[0] === "a") winner = pos;
  }
  return { kind: "won", winner };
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

const COMBOS = { pair: 6, suited: 4, offsuit: 12 } as const;
const CLASS_COMBOS = handClasses().map((c) => COMBOS[c.kind]);

/** Fraction of all deals in which `pos` plays along `tokens` (own actions only). */
function massOf(reach: number[]): number {
  let m = 0;
  for (let c = 0; c < 169; c++) m += reach[c] * CLASS_COMBOS[c];
  return m / 1326;
}

/**
 * How often the opponents of the player to act take this line. When it is
 * ~0 the solver never visited the node, so its strategy is the untrained
 * uniform mix and must not be shown as solved play.
 */
export function opponentsReach(
  tree: PreflopTree,
  tokens: string[],
  actor: string,
): number {
  const reach = reachAlong(tree, tokens);
  let p = 1;
  for (const pos of tree.data.positions)
    if (pos !== actor) p *= massOf(reach[pos]);
  return p;
}

/** Below this, a line counts as never played. */
export const UNREACHED = 1e-6;

/** How often the whole line happens (all players' actions), as a fraction of deals. */
export function lineFrequency(tree: PreflopTree, tokens: string[]): number {
  const reach = reachAlong(tree, tokens);
  return tree.data.positions.reduce((p, pos) => p * massOf(reach[pos]), 1);
}

/** Chips the player to act must add to call (0 before anyone opens). */
export function toCallAt(
  tree: PreflopTree,
  tokens: string[],
  node: PreflopNode,
): number {
  if (!isOpened(tokens)) return 0;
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
): RangeGridData & { rangePct: number } {
  const reach = reachAlong(tree, tokens)[node.position];
  const aggregate = new Array(node.actions.length).fill(0);
  let weight = 0;
  const cells: RangeCell[] = handClasses().map((cls, i) => {
    const combos = COMBOS[cls.kind];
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

/** Whether anyone has raised yet (before that there is nothing to call). */
export function isOpened(tokens: string[]): boolean {
  return tokens.some((t) => /:[ra]/.test(t));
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

/** Same as the solver's labels: up to 2 decimals, trailing zeros dropped. */
export function fmt(x: number): string {
  return x.toFixed(2).replace(/\.?0+$/, "");
}
