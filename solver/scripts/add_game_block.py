"""Add `game` / `game_hash` / `solver` to library files solved before they
were recorded (see poker_solver/game.py).

Usage:
  python scripts/add_game_block.py [public/data/postflop]

The game is rebuilt from each file's spot and bet tree, the checked-in
preflop config, and the spot's class ranges from the checked-in preflop
solution, after checking that those ranges give exactly the per-combo
weights the file solved (a file that doesn't match is reported and left
alone). The solver version is unknown for these files (`source: null`).
Files that already have a game block are left alone.
"""

import json
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from poker_solver.game import game_definition, game_hash  # noqa: E402
from poker_solver.postflop.cards import combo_index, parse_card  # noqa: E402
from poker_solver.preflop.classes import to_combos  # noqa: E402

PREFLOP = ROOT / "poker_solver/preflop/preflop_6max.json"
OUT = ROOT.parent / "public/data/postflop"


def solved_from(d: dict, class_ranges: tuple) -> bool:
    """Do these class ranges give the per-combo weights the file solved?"""
    for p in (0, 1):
        w = np.round(to_combos(np.array(class_ranges[p])), 4)
        got = [w[combo_index(parse_card(h[:2]), parse_card(h[2:]))] for h in d["hands"][p]]
        if not np.allclose(got, d["weights"][p], atol=1e-4):
            return False
    return True


def with_game(d: dict, preflop: dict) -> dict:
    """`d` with game, game_hash and solver first (unchanged if present).
    Raises ValueError if the preflop solution's ranges don't match the file."""
    if "game" in d:
        return d
    spot = next(s for s in preflop["spots"] if s["id"] == d["spot"]["id"])
    ranges = (spot["ranges"]["oop"], spot["ranges"]["ip"])
    if not solved_from(d, ranges):
        raise ValueError(f"{d['spot']['id']} {d['flop']}: solved from other ranges than the checked-in preflop")
    game = game_definition(d["spot"], preflop["config"], d["bet_tree"], ranges)
    solver = {"name": "postflop-rs", "version": "0.1.0", "source": None}
    return {"game": game, "game_hash": game_hash(game), "solver": solver, **d}


def main():
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else OUT
    preflop = json.loads(PREFLOP.read_text())
    n, bad = 0, []
    for f in sorted(out.glob("*/*.json")):
        d = json.loads(f.read_text())
        try:
            new = with_game(d, preflop)
        except ValueError as e:
            bad.append(str(e))
            continue
        if new is d:
            continue
        f.write_text(json.dumps(new, separators=(",", ":")))
        n += 1
    print(f"added game blocks to {n} files")
    for b in bad:
        print("  skipped:", b)
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
