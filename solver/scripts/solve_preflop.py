"""Solve 6-max preflop and export per-position strategies and postflop spots.

Usage:
  python scripts/solve_preflop.py --iters 2000 --out poker_solver/preflop/preflop_6max.json

Output:
- `nodes`: every decision (path, position, actions, strategy[action][169],
  ev[action][169] in bb).
- `spots`: every heads-up pot that reaches the flop, with each player's range
  (169 class weights = probability of the class reaching that pot), the pot
  and effective stack. These feed the postflop spot library (Phase 4):
  `poker_solver.preflop.classes.to_combos` turns a range into 1326 weights.
"""

import argparse
import json
import sys
import time
from dataclasses import asdict
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from poker_solver.preflop.classes import NAMES, PRIOR  # noqa: E402
from poker_solver.preflop.game import PreflopConfig, Terminal, walk  # noqa: E402
from poker_solver.preflop.solver import PreflopSolver  # noqa: E402


# Below this probability mass a line counts as never played. Shared by the
# per-node "reached" flag and the per-spot "rare" flag.
REACHED = 1e-4


def _r(x):
    return [round(float(v), 5) for v in x]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--iters", type=int, default=2000)
    ap.add_argument("--every", type=int, default=250)
    ap.add_argument("--out", default=None)
    ap.add_argument(
        "--realization",
        nargs="+",
        default=None,
        help="per-class realization fits from scripts/fit_realization.py (paths; one per opener role); default: the constants",
    )
    args = ap.parse_args()

    s = PreflopSolver(PreflopConfig(class_realization=tuple(args.realization) if args.realization else None))
    start = time.time()

    def report(t, solver):
        nc = solver.nash_conv()
        print(f"iter {t:5d}  {time.time() - start:6.1f}s  NashConv {nc['total']:.6f} bb")

    s.run(args.iters, callback=report, every=args.every)
    nc = s.nash_conv()
    pos = s.cfg.positions

    reaches = s.reaches()
    nodes = []
    for d in s.decisions:
        sigma = s.average_strategy(d)
        r = reaches[id(d)]
        w = r[d.player] * PRIOR  # this player's range at the node
        least = min(float(r[q] @ PRIOR) for q in range(len(pos)))
        trained = not bool(np.allclose(sigma, 1.0 / len(d.actions), atol=1e-9))
        ev = s.action_values(d, r) if trained else None
        nodes.append(
            {
                "path": d.path,
                "position": pos[d.player],
                "actions": d.actions,
                # Untrained: no opponent ever reaches the node, so regrets stay
                # 0 and the "strategy" is the exact uniform placeholder.
                "trained": trained,
                # Rare: some player takes this line with < REACHED of their
                # hands (same rule as the spots' "rare" flag); trained but
                # on very little mass, so noisier.
                "rare": least < REACHED,
                # how often each action is taken by the range that gets here
                "frequency": _r(sigma @ w / max(float(w.sum()), 1e-12)),
                "strategy": [_r(row) for row in sigma],
                # ev[action][class]: bb net for the hand if the player takes
                # that action, everyone following the strategy afterwards
                # (null where the class can't be here; untrained nodes: null).
                # Only for classes the player brings here (own reach >= 0.5%,
                # the web's IN_RANGE): elsewhere the strategy is a placeholder.
                "ev": None
                if ev is None
                else [
                    [None if not np.isfinite(v) or r[d.player][c] < 0.005 else round(float(v), 4) for c, v in enumerate(row)]
                    for row in ev
                ],
            }
        )

    folds = [
        {"path": t.path, "winner": pos[t.winner]}
        for t in walk(s.root)
        if isinstance(t, Terminal) and t.kind == "fold"
    ]

    spots = []
    for t in walk(s.root):
        if not isinstance(t, Terminal) or t.kind != "called":
            continue
        a, b = t.pair
        oop, ip = (a, b) if s.cfg.in_position(pos[b], pos[a]) else (b, a)
        reach = reaches[id(t)]
        # Kept even when (almost) never played, flagged so consumers can tell
        # "rare" apart from "not a terminal"; the spot library skips these.
        rare = min(float(reach[oop] @ PRIOR), float(reach[ip] @ PRIOR)) < REACHED
        spots.append(
            {
                # Stable id = the betting line without folds, e.g.
                # "BTN-r2.5_BB-c" or "UTG-r2.5_CO-c_BTN-r10_UTG-c" (squeeze).
                "id": "_".join(
                    tok.replace(":", "-") for tok in t.path.split() if not tok.endswith(":f")
                ),
                "matchup": f"{pos[ip]} vs {pos[oop]} ({t.pot_type})",
                "path": t.path,
                "pot_type": t.pot_type,
                "rare": rare,
                "oop": pos[oop],
                "ip": pos[ip],
                "pot": round(t.pot, 4),
                "stack": round(s.cfg.stack - t.contrib[a], 4),
                "ranges": {"oop": _r(reach[oop]), "ip": _r(reach[ip])},
            }
        )

    out = {
        "config": asdict(s.cfg),
        "classes": NAMES,
        "iterations": s.iterations,
        "nash_conv_bb": nc["total"],
        "ev_bb": dict(zip(pos, _r(nc["ev"]))),
        "nodes": nodes,
        "spots": spots,
        "folds": folds,
    }
    print(f"NashConv {nc['total']:.6f} bb; {len(nodes)} decisions; {len(spots)} postflop spots")
    for p, v in zip(pos, nc["ev"]):
        print(f"  EV {p:3s} {v:+.3f} bb/hand")
    if args.out:
        Path(args.out).write_text(json.dumps(out))
        print(f"wrote {args.out}")


if __name__ == "__main__":
    main()
