/**
 * Exact range EVs once nothing is left to decide but calling an all-in.
 *
 * When a player faces an all-in (or the all-in has been called), the rest
 * is a runout: every hand's EV follows from its equity and the call
 * frequencies. This fills EVs where the solve has none: after the all-in
 * is called (no decision node), and in files solved without node EVs.
 *
 * EVs use the same convention as rangeStats: the expected share of the
 * current pot, in bb (fold = 0; the pot counts the chips already in).
 */

import { COMBO_STRINGS } from "./streets";

/** The two cards of each of the 1326 combos, as 0..51 indices. */
const COMBO_CARDS: [number, number][] = (() => {
  const out: [number, number][] = [];
  for (let a = 0; a < 52; a++)
    for (let b = a + 1; b < 52; b++) out.push([a, b]);
  return out;
})();
if (COMBO_CARDS.length !== COMBO_STRINGS.length)
  throw new Error("combo order mismatch");

export interface AllInStats {
  /** expected share of the current pot, bb */
  ev: number;
  /** ev / (equity x pot) */
  eqr: number;
}

/** Weighted average of `v` over `w` (entries with w = 0 or NaN v skipped). */
function avg(w: number[], v: number[]): number {
  let s = 0;
  let t = 0;
  for (let c = 0; c < w.length; c++) {
    if (!(w[c] > 0) || !Number.isFinite(v[c])) continue;
    s += w[c] * v[c];
    t += w[c];
  }
  return t > 0 ? s / t : Number.NaN;
}

function stats(
  w: number[],
  ev: number[],
  eq: number[],
  pot: number,
): AllInStats | undefined {
  const e = avg(w, ev);
  const q = avg(w, eq);
  if (!Number.isFinite(e) || !Number.isFinite(q)) return undefined;
  return { ev: e, eqr: q > 0 ? e / (q * pot) : Number.NaN };
}

/**
 * The all-in has been called: each hand owns its equity of the pot.
 * `weights[p][combo]` is the reach, `equity[p][combo]` the equity vs the
 * other range (NaN = not in range).
 */
export function calledAllInStats(
  pot: number,
  weights: [number[], number[]],
  equity: [number[], number[]],
): [AllInStats | undefined, AllInStats | undefined] {
  return [0, 1].map((p) =>
    stats(
      weights[p],
      equity[p].map((q) => q * pot),
      equity[p],
      pot,
    ),
  ) as [AllInStats | undefined, AllInStats | undefined];
}

/**
 * `caller` faces an all-in: pot `pot` (all chips in so far), `toCall` more
 * to call. `callProb[combo]` is the caller's call frequency, `equity[p]` each
 * player's equity vs the other's whole range here, and `shoverVsCalls` the
 * shover's equity vs the caller's calling range (NaN where it meets none).
 *
 * Caller's hand h: callProb(h) x (equity(h) x final pot - toCall).
 * Shover's hand g: P(fold | g) x pot + P(call | g) x equityVsCalls(g) x
 * final pot, with P(call | g) over the caller's combos g doesn't block.
 */
export function facingAllInStats(spec: {
  pot: number;
  toCall: number;
  caller: 0 | 1;
  weights: [number[], number[]];
  callProb: number[];
  equity: [number[], number[]];
  shoverVsCalls: number[];
}): [AllInStats | undefined, AllInStats | undefined] {
  const { pot, toCall, caller, weights, callProb, equity } = spec;
  const shover = (1 - caller) as 0 | 1;
  const final = pot + toCall;
  const wc = weights[caller];
  const ws = weights[shover];

  const callerEv = wc.map((_, c) =>
    wc[c] > 0 ? callProb[c] * (equity[caller][c] * final - toCall) : 0,
  );

  // Caller's live combos, for card removal.
  const live: number[] = [];
  for (let c = 0; c < wc.length; c++) if (wc[c] > 0) live.push(c);
  const shoverEv = ws.map((_, g) => {
    if (!(ws[g] > 0)) return 0;
    const [a, b] = COMBO_CARDS[g];
    let all = 0;
    let calls = 0;
    for (const c of live) {
      const [x, y] = COMBO_CARDS[c];
      if (x === a || x === b || y === a || y === b) continue;
      all += wc[c];
      calls += wc[c] * callProb[c];
    }
    if (all <= 0) return Number.NaN;
    const pc = calls / all;
    const vsCalls = pc > 0 ? spec.shoverVsCalls[g] * final : 0;
    return (1 - pc) * pot + pc * vsCalls;
  });

  const out: [AllInStats | undefined, AllInStats | undefined] = [
    undefined,
    undefined,
  ];
  out[caller] = stats(wc, callerEv, equity[caller], pot);
  out[shover] = stats(ws, shoverEv, equity[shover], pot);
  return out;
}
