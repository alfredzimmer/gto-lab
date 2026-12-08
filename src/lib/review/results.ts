/**
 * Results over imported hands: cumulative winnings in bb, split like
 * trackers do into hands that went to showdown and hands won or lost
 * without one.
 */

import type { ParsedHand } from "./pokerstars";

export interface ResultsPoint {
  /** hands played so far */
  n: number;
  total: number;
  showdown: number;
  nonShowdown: number;
}

export interface Results {
  points: ResultsPoint[];
  hands: number;
  /** total bb */
  net: number;
  /** bb per 100 hands */
  bb100: number;
  showdown: number;
  nonShowdown: number;
}

export function results(hands: ParsedHand[]): Results {
  const points: ResultsPoint[] = [
    { n: 0, total: 0, showdown: 0, nonShowdown: 0 },
  ];
  let total = 0;
  let sd = 0;
  let nsd = 0;
  hands.forEach((h, i) => {
    total += h.net;
    if (h.showdown) sd += h.net;
    else nsd += h.net;
    points.push({ n: i + 1, total, showdown: sd, nonShowdown: nsd });
  });
  const r = (x: number) => Math.round(x * 100) / 100;
  return {
    points,
    hands: hands.length,
    net: r(total),
    bb100: hands.length ? r((100 * total) / hands.length) : 0,
    showdown: r(sd),
    nonShowdown: r(nsd),
  };
}
