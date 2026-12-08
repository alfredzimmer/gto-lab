/**
 * Grade an imported hand's preflop decisions against the solved 6-max
 * strategy: walk the hand's preflop line through the solved tree and, at
 * each of the hero's decisions, grade the action for the hero's hand class
 * (trainer.ts `grade`, with EV loss where the export has EVs).
 *
 * Real lines rarely use the solved sizes, so a raise maps to the nearest
 * solved raise (all-ins to the all-in when there is one) and is marked
 * approximate when it is more than 15% off. A line the tree doesn't have
 * (a limp, a raise where the tree only folds or calls, a different number
 * of players) stops the review there, with the reason.
 */

import type { PreflopNode, PreflopTree } from "../gto/preflop";
import { type Grade, grade } from "../gto/trainer";
import type { ParsedHand } from "./pokerstars";

export interface ReviewedDecision {
  node: PreflopNode;
  /** the line before this decision, in tree tokens */
  tokens: string[];
  /** what the hero did, as written in the hand */
  played: string;
  /** the solved action it was graded as */
  action: string;
  /** the solved size differs by more than 15% */
  approx: boolean;
  grade: Grade;
}

export interface PreflopReview {
  decisions: ReviewedDecision[];
  /** why the review stopped before the line ended, if it did */
  stopped: string | null;
  /** the hand's stacks are far from the solved 100bb */
  offStack: boolean;
}

/** Hand-class label from two cards, e.g. "AhKd" -> "AKo", "9s8s" -> "98s". */
export function classLabel(cards: string): string {
  const ranks = "AKQJT98765432";
  const [a, b] = [cards.slice(0, 2), cards.slice(2, 4)].sort(
    (x, y) => ranks.indexOf(x[0]) - ranks.indexOf(y[0]),
  );
  if (a[0] === b[0]) return a[0] + b[0];
  return a[0] + b[0] + (a[1] === b[1] ? "s" : "o");
}

/** The solved action a played action maps to, or null if there is none. */
function mapAction(
  node: PreflopNode,
  played: string,
): { action: string; approx: boolean } | null {
  if (played === "f" || played === "c")
    return node.actions.includes(played)
      ? { action: played, approx: false }
      : null;
  const size = Number(played.slice(1));
  const raises = node.actions.filter((a) => a[0] === "r" || a[0] === "a");
  if (!raises.length) return null;
  // An all-in maps to the tree's all-in when it has one.
  const allin = raises.find((a) => a[0] === "a");
  if (played[0] === "a" && allin) return { action: allin, approx: false };
  let best = raises[0];
  for (const r of raises)
    if (
      Math.abs(Number(r.slice(1)) - size) <
      Math.abs(Number(best.slice(1)) - size)
    )
      best = r;
  const solved = Number(best.slice(1));
  return { action: best, approx: Math.abs(solved - size) / size > 0.15 };
}

export function reviewPreflop(
  tree: PreflopTree,
  hand: ParsedHand,
): PreflopReview {
  const out: PreflopReview = {
    decisions: [],
    stopped: null,
    offStack: hand.effStack < 75 || hand.effStack > 150,
  };
  if (hand.players !== tree.data.positions.length) {
    out.stopped = `${hand.players} players dealt in; the solution is ${tree.data.positions.length}-handed`;
    return out;
  }
  const cls = tree.data.classes.indexOf(classLabel(hand.heroCards));
  const tokens: string[] = [];
  for (const tok of hand.preflop) {
    const node = tree.nodes.get(tokens.join(" "));
    if (!node) break; // the line reached the flop or a terminal
    const [pos, played] = tok.split(":");
    if (pos !== node.position) {
      out.stopped = `the hand has ${pos} acting where the solution has ${node.position}`;
      break;
    }
    const m = mapAction(node, played);
    if (!m) {
      out.stopped = `${pos} ${played === "c" ? "limps or calls" : "raises"} where the solution only has ${node.actions.join(" / ")}`;
      break;
    }
    if (pos === hand.heroPos && node.trained)
      out.decisions.push({
        node,
        tokens: [...tokens],
        played,
        action: m.action,
        approx: m.approx,
        grade: grade(node, cls, m.action),
      });
    tokens.push(`${pos}:${m.action}`);
  }
  return out;
}

/** Totals over reviewed hands: decisions graded, mistakes, bb lost. */
export function reviewTotals(reviews: PreflopReview[]) {
  let decisions = 0;
  let mistakes = 0;
  let evLost = 0;
  for (const r of reviews)
    for (const d of r.decisions) {
      decisions++;
      if (d.grade.verdict === "mistake") mistakes++;
      evLost += d.grade.evLoss ?? 0;
    }
  return { decisions, mistakes, evLost };
}
