"""Solve one postflop spot with the tabular solver and report convergence.

Usage:
  python scripts/solve_spot.py --board "Kh9d5c2sJh" --pot 10 --stack 45 \
      --oop "22,33,AJs,KQo" --ip "QQ,AKs" --iters 300 --every 50
  python scripts/solve_spot.py --board "Kh9d5c" ... --tree-only   # size only
"""

import argparse
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from poker_solver.postflop.cards import parse_board, parse_range  # noqa: E402
from poker_solver.postflop.solver import PostflopSolver  # noqa: E402
from poker_solver.postflop.tree import BetTree, build_tree, count_nodes  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--board", required=True)
    ap.add_argument("--pot", type=float, required=True)
    ap.add_argument("--stack", type=float, required=True)
    ap.add_argument("--oop", default="", help="range string; required unless --tree-only")
    ap.add_argument("--ip", default="", help="range string; required unless --tree-only")
    ap.add_argument("--iters", type=int, default=300)
    ap.add_argument("--every", type=int, default=50)
    ap.add_argument("--tree", default=None, help="bet tree JSON (default: bet_tree.json)")
    ap.add_argument("--tree-only", action="store_true")
    args = ap.parse_args()

    board = parse_board(args.board)
    bt = BetTree.load(args.tree) if args.tree else BetTree.load()

    if args.tree_only:
        t0 = time.time()
        root = build_tree(board, args.pot, args.stack, bt)
        print(f"tree: {count_nodes(root)}  built in {time.time() - t0:.1f}s")
        return

    if not args.oop or not args.ip:
        ap.error("--oop and --ip ranges are required to solve")
    t0 = time.time()
    solver = PostflopSolver(
        board, (parse_range(args.oop), parse_range(args.ip)), args.pot, args.stack, bt
    )
    print(
        f"hands: OOP {len(solver.hands[0])}, IP {len(solver.hands[1])}; "
        f"tree: {count_nodes(solver.root)}; setup {time.time() - t0:.1f}s"
    )

    start = time.time()

    def report(t, s):
        e = s.exploitability()
        print(
            f"iter {t:5d}  {time.time() - start:7.1f}s  "
            f"exploitability {e['bb']:.4f} bb = {e['pct_pot']:.3f}% pot"
        )

    solver.run(args.iters, callback=report, every=args.every)
    ev0, ev1 = solver.ev()
    print(f"EV: OOP {ev0:+.3f} bb, IP {ev1:+.3f} bb (pot {args.pot})")


if __name__ == "__main__":
    main()
