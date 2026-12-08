/**
 * Postflop study data: flop solutions from the native solver, written by
 * `solver/scripts/build_postflop_library.py` to public/data/postflop/.
 *
 * A file holds every flop decision of one spot on one flop. Player 0 is out
 * of position (acts first), player 1 in position. A line is a list of action
 * tokens ("x", "b1.82", "r5.45", "a97.5", "c", "f"); bet/raise amounts are
 * the actor's total chips in on this street.
 */

import { fmt } from "./format";
import { IN_RANGE } from "./preflop";
import { handClasses } from "./ranges";

export interface PostflopIndexEntry {
  spot: string;
  flop: string;
  matchup: string;
  pct_pot: number;
}

export interface PostflopNode {
  path: string;
  player: number;
  actions: string[];
  /** strategy[action][hand], hands as in `hands[player]` */
  strategy: number[][];
  /**
   * Browser-solved streets only: ev[player][hand] in the solver's zero-sum
   * convention (relative to owning half the street's starting pot plus
   * what you've put in this street), and equity[player][hand] 0..1 vs the
   * opponent's range here. null where the hand can't be here.
   */
  ev?: (number | null)[][];
  equity?: (number | null)[][];
}

export interface PostflopSolution {
  /**
   * The game this solve belongs to (solver/poker_solver/game.py): format,
   * rake, pot, a hash of the class ranges, bet tree, side game. Library
   * files carry it; a solve is keyed by (game_hash, flop).
   */
  game?: Record<string, unknown>;
  game_hash?: string;
  /** which solver code produced it (source null: before it was recorded) */
  solver?: { name: string; version: string | null; source: string | null };
  spot: {
    id: string;
    matchup: string;
    pot_type: string;
    oop: string;
    ip: string;
    pot: number;
    stack: number;
  };
  flop: string;
  bet_tree: BetTree;
  iterations: number;
  exploitability_pct_pot: number;
  ev: number[];
  /** per player, "3c4c"-style combos in the starting range */
  hands: string[][];
  /** per player, starting range weight of each hand */
  weights: number[][];
  nodes: PostflopNode[];
}

export interface BetTree {
  streets: Record<
    string,
    {
      bets: number[];
      raises: number[];
      bet_all_in?: boolean;
      /** all-in as a raise next to the sized raises (default true) */
      raise_all_in?: boolean;
    }
  >;
  max_raises: number;
}

/**
 * e.g. "flop 33% / 75%, turn 66%, river 75%; 1 raise per street (3× or all-in)",
 * or, when streets raise differently,
 * "flop 33% / 75% (raise 3×), turn 66% (no raises), river 75% (no raises)".
 */
export function describeBetTree(bt: BetTree): string {
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  const names = ["flop", "turn", "river"].filter((st) => bt.streets[st]);
  const raiseText = (st: string) => {
    const s = bt.streets[st];
    const opts = [
      ...s.raises.map((m) => `${m}×`),
      ...(s.raise_all_in !== false ? ["all-in"] : []),
    ];
    return opts.length ? opts.join(" or ") : null;
  };
  const sizes = (st: string) => {
    const s = bt.streets[st];
    return `${st} ${[...s.bets.map(pct), ...(s.bet_all_in ? ["all-in"] : [])].join(" / ")}`;
  };
  const raises = names.map(raiseText);
  const n = bt.max_raises;
  const per = `${n} raise${n === 1 ? "" : "s"} per street`;
  if (raises.every((r) => r === raises[0]))
    return `${names.map(sizes).join(", ")}; ${raises[0] ? `${per} (${raises[0]})` : "no raises"}`;
  return names
    .map(
      (st, i) =>
        `${sizes(st)} (${raises[i] ? `raise ${raises[i]}` : "no raises"})`,
    )
    .join(", ");
}

export interface IndexedSolution {
  sol: PostflopSolution;
  nodes: Map<string, PostflopNode>;
}

const BASE = "/data/postflop";

/** The solved-flop index. A missing index (404) means "nothing solved yet";
 * any other failure throws so the page can show a real error. */
export async function loadIndex(): Promise<PostflopIndexEntry[]> {
  const res = await fetch(`${BASE}/index.json`);
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`flop index: HTTP ${res.status}`);
  return (await res.json()) as PostflopIndexEntry[];
}

export async function loadSolution(
  spot: string,
  flop: string,
): Promise<IndexedSolution> {
  const res = await fetch(`${BASE}/${encodeURIComponent(spot)}/${flop}.json`);
  if (!res.ok) throw new Error(`postflop data: HTTP ${res.status}`);
  return indexSolution((await res.json()) as PostflopSolution);
}

export function indexSolution(sol: PostflopSolution): IndexedSolution {
  return { sol, nodes: new Map(sol.nodes.map((n) => [n.path, n])) };
}

export const pathOf = (tokens: string[]) => tokens.join(" ");

export type PostflopState =
  | { kind: "decision"; node: PostflopNode }
  | { kind: "fold"; winner: number }
  | { kind: "street-over"; allIn: boolean };

/** Each player's chips in on this street after `tokens`. */
export function streetContrib(
  s: IndexedSolution,
  tokens: string[],
): [number, number] {
  const c: [number, number] = [0, 0];
  tokens.forEach((t, i) => {
    const node = s.nodes.get(pathOf(tokens.slice(0, i)));
    if (!node) return;
    const p = node.player;
    if (t === "c") c[p] = Math.max(c[0], c[1]);
    else if ("bra".includes(t[0])) c[p] = Number(t.slice(1));
  });
  return c;
}

export function stateAt(s: IndexedSolution, tokens: string[]): PostflopState {
  const node = s.nodes.get(pathOf(tokens));
  if (node) return { kind: "decision", node };
  const last = tokens[tokens.length - 1];
  const prev = s.nodes.get(pathOf(tokens.slice(0, -1)));
  if (last === "f" && prev) return { kind: "fold", winner: 1 - prev.player };
  const c = streetContrib(s, tokens);
  return {
    kind: "street-over",
    allIn: Math.max(...c) >= s.sol.spot.stack - 1e-9,
  };
}

/** Per-hand range weight of each player after `tokens`. */
export function reachAlong(
  s: IndexedSolution,
  tokens: string[],
): [number[], number[]] {
  const reach: [number[], number[]] = [
    [...s.sol.weights[0]],
    [...s.sol.weights[1]],
  ];
  for (let i = 0; i < tokens.length; i++) {
    const node = s.nodes.get(pathOf(tokens.slice(0, i)));
    if (!node) break;
    const k = node.actions.indexOf(tokens[i]);
    if (k < 0) break;
    const r = reach[node.player];
    const row = node.strategy[k];
    for (let h = 0; h < r.length; h++) r[h] *= row[h];
  }
  return reach;
}

export interface ActionInfo {
  token: string;
  /** button text, e.g. "Bet 1.82 (33%)" */
  label: string;
  /** legend text, e.g. "Bet 33%" */
  name: string;
  color: string;
}

/** Labels, legend names and colors for the actions at `node`. */
export function actionInfo(
  s: IndexedSolution,
  tokens: string[],
  node: PostflopNode,
): ActionInfo[] {
  const c = streetContrib(s, tokens);
  const pot = s.sol.spot.pot + c[0] + c[1];
  const facing = Math.max(...c) - c[node.player];
  return node.actions.map((a) => {
    if (a === "f")
      return {
        token: a,
        label: "Fold",
        name: "Fold",
        color: "var(--gto-fold)",
      };
    if (a === "x")
      return {
        token: a,
        label: "Check",
        name: "Check",
        color: "var(--gto-call)",
      };
    if (a === "c")
      return {
        token: a,
        label: `Call ${fmt(facing)}`,
        name: "Call",
        color: "var(--gto-call)",
      };
    const to = Number(a.slice(1));
    if (a[0] === "a")
      return {
        token: a,
        label: `All-in ${fmt(to)}`,
        name: "All-in",
        color: "var(--gto-allin)",
      };
    if (a[0] === "r")
      return {
        token: a,
        label: `Raise ${fmt(to)}`,
        name: "Raise",
        color: "var(--gto-raise-over)",
      };
    const pct = Math.round((100 * (to - c[node.player])) / pot);
    return {
      token: a,
      label: `Bet ${fmt(to)} (${pct}%)`,
      name: `Bet ${pct}%`,
      color: pct < 50 ? "var(--gto-raise-half)" : "var(--gto-raise-pot)",
    };
  });
}

const RANKS = "AKQJT98765432";
const SUITS = "cdhs";
const CLASS_LABELS = handClasses().map((c) => c.label);
const CLASS_INDEX = new Map(CLASS_LABELS.map((l, i) => [l, i]));

/** "3c4c" -> "4c3c" (higher rank first, the order players read hands in). */
export function displayCombo(h: string): string {
  return RANKS.indexOf(h[0]) <= RANKS.indexOf(h[2])
    ? h
    : h.slice(2) + h.slice(0, 2);
}

export function classOf(h: string): string {
  const d = displayCombo(h);
  if (d[0] === d[2]) return d[0] + d[2];
  return d[0] + d[2] + (d[1] === d[3] ? "s" : "o");
}

/** Combos of each class not blocked by the board. */
function availableCombos(board: string[]): number[] {
  const dead = new Set(board);
  const out = new Array(169).fill(0);
  for (let i = 0; i < 13; i++)
    for (let j = 0; j < 13; j++)
      for (let s1 = 0; s1 < 4; s1++)
        for (let s2 = 0; s2 < 4; s2++) {
          const a = RANKS[i] + SUITS[s1];
          const b = RANKS[j] + SUITS[s2];
          if (a === b || dead.has(a) || dead.has(b)) continue;
          if (i === j ? s1 >= s2 : i > j) continue; // each unordered combo once
          out[CLASS_INDEX.get(classOf(a + b)) ?? 0]++;
        }
  return out;
}

/** "Kh7d2c" (or a 4- or 5-card board) -> ["Kh", "7d", "2c", ...]. */
export function boardCards(board: string): string[] {
  const out: string[] = [];
  for (let i = 0; i + 1 < board.length; i += 2) out.push(board.slice(i, i + 2));
  return out;
}

export interface PostflopGrid {
  cells: {
    label: string;
    weight: number;
    probs: number[] | null;
    combos: {
      cards: string;
      probs: number[];
      weight: number;
      /** pot share in bb (see postflopGrid), when the node has details */
      ev?: number;
      equity?: number;
    }[];
    /** reach-weighted class averages, when the node has details */
    ev?: number;
    equity?: number;
  }[];
  aggregate: number[];
  /** weighted combos in the acting range */
  totalCombos: number;
}

/** Strategy grid for the player to act: classes aggregate their combos by range weight. */
export function postflopGrid(
  s: IndexedSolution,
  node: PostflopNode,
  reach: [number[], number[]],
  /**
   * Added to the solver's EVs to show them as the acting player's expected
   * share of the pot: half the street's starting pot plus what they've put
   * in this street (see streetContrib).
   */
  evOffset = 0,
): PostflopGrid {
  const hands = s.sol.hands[node.player];
  const r = reach[node.player];
  const na = node.actions.length;
  const avail = availableCombos(boardCards(s.sol.flop));
  const sums = CLASS_LABELS.map(() => ({
    w: 0,
    p: new Array(na).fill(0),
    combos: [] as PostflopGrid["cells"][number]["combos"],
    evW: 0,
    ev: 0,
    eq: 0,
  }));
  const evs = node.ev?.[node.player];
  const eqs = node.equity?.[node.player];
  const aggregate = new Array(na).fill(0);
  let total = 0;
  hands.forEach((h, idx) => {
    const ci = CLASS_INDEX.get(classOf(h));
    if (ci === undefined) return;
    const w = r[idx];
    const probs = node.strategy.map((row) => row[idx]);
    const cell = sums[ci];
    const ev = evs?.[idx];
    const eq = eqs?.[idx];
    const detail =
      ev != null && eq != null ? { ev: ev + evOffset, equity: eq } : {};
    cell.combos.push({ cards: displayCombo(h), probs, weight: w, ...detail });
    if (w <= 0) return;
    if (detail.ev !== undefined) {
      cell.evW += w;
      cell.ev += w * detail.ev;
      cell.eq += w * detail.equity;
    }
    cell.w += w;
    total += w;
    probs.forEach((p, k) => {
      cell.p[k] += p * w;
      aggregate[k] += p * w;
    });
  });
  return {
    cells: sums.map((c, i) => ({
      label: CLASS_LABELS[i],
      weight: avail[i] > 0 ? c.w / avail[i] : 0,
      // Same rule as preflop: in range when the class's share is >= 0.5%.
      probs:
        avail[i] > 0 && c.w / avail[i] >= IN_RANGE
          ? c.p.map((v) => v / c.w)
          : null,
      combos: c.combos.sort((a, b) => b.weight - a.weight),
      ...(c.evW > 0 ? { ev: c.ev / c.evW, equity: c.eq / c.evW } : {}),
    })),
    aggregate: aggregate.map((v) => (total > 0 ? v / total : 0)),
    totalCombos: total,
  };
}

export { fmt };

export interface RangeStats {
  /** weighted combos in the range here */
  combos: number;
  /** expected share of the current pot in bb (browser-solved streets) */
  ev?: number;
  /** average equity vs the opponent's range here, 0..1 (same) */
  equity?: number;
  /** equity realization: ev / (equity x pot) (same) */
  eqr?: number;
}

/**
 * Each player's range summary at a point of the line, as solvers show it:
 * combos, EV as the expected share of the current pot, equity, and equity
 * realization. EV and equity need the node's per-hand details, which only
 * browser-solved streets have; `node` is the decision node there (null at
 * the end of a street).
 */
export function rangeStats(
  s: IndexedSolution,
  tokens: string[],
  node: PostflopNode | null,
  reach: [number[], number[]],
): [RangeStats, RangeStats] {
  const c = streetContrib(s, tokens);
  const pot = s.sol.spot.pot + c[0] + c[1];
  return ([0, 1] as const).map((p) => {
    let combos = 0;
    let w = 0;
    let ev = 0;
    let eq = 0;
    const evs = node?.ev?.[p];
    const eqs = node?.equity?.[p];
    reach[p].forEach((r, i) => {
      if (r <= 0) return;
      combos += r;
      const v = evs?.[i];
      const e = eqs?.[i];
      if (v == null || e == null) return;
      w += r;
      ev += r * v;
      eq += r * e;
    });
    if (w <= 0) return { combos };
    // The solver's EVs are relative to owning half the street's starting
    // pot plus what you've put in this street (see postflopGrid).
    const share = ev / w + s.sol.spot.pot / 2 + c[p];
    const equity = eq / w;
    return {
      combos,
      ev: share,
      equity,
      eqr: equity > 0 ? share / (equity * pot) : undefined,
    };
  }) as [RangeStats, RangeStats];
}
