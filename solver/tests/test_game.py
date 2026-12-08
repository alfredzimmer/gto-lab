"""Game definitions and hashes for library solves (ROADMAP §6)."""

import json
import sys
from pathlib import Path

import numpy as np

from poker_solver.game import game_definition, game_hash, ranges_hash

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
from add_game_block import solved_from, with_game  # noqa: E402

PREFLOP = json.loads((ROOT / "poker_solver/preflop/preflop_6max.json").read_text())
TREE = json.loads((ROOT / "poker_solver/postflop/library_tree.json").read_text())
SPOT = next(s for s in PREFLOP["spots"] if s["id"] == "BTN-r2.5_BB-c")
RANGES = (np.array(SPOT["ranges"]["oop"]), np.array(SPOT["ranges"]["ip"]))


def _game(**kw):
    args = {"spot": SPOT, "preflop_config": PREFLOP["config"], "bet_tree": TREE, "ranges": RANGES}
    return game_definition(**{**args, **kw})


def test_hash_is_stable_and_names_every_part_of_the_game():
    g = _game()
    assert game_hash(g) == game_hash(json.loads(json.dumps(g)))  # survives a JSON round trip
    assert g["format"] == {
        "table_size": 6,
        "stack": 100.0,
        "blinds": {"SB": 0.5, "BB": 1.0},
        "ante": 0.0,
        "straddle": None,
    }
    assert "_comment" not in g["bet_tree"]  # comments don't change the game
    others = [
        _game(rake_rate=0.05, rake_cap=3.0),
        _game(side_game={"kind": "squid"}),
        _game(spot={**SPOT, "stack": 47.5}),
        _game(preflop_config={**PREFLOP["config"], "ante": 0.125}),
        _game(ranges=(RANGES[0], RANGES[1] * 0.5)),
        _game(bet_tree={**TREE, "max_raises": 2}),
    ]
    hashes = {game_hash(g)} | {game_hash(o) for o in others}
    assert len(hashes) == 1 + len(others)


def test_ranges_hash_ignores_precision_beyond_the_files():
    a = np.full(169, 0.123456)
    assert ranges_hash(a, a) == ranges_hash(a + 1e-6, a)
    assert ranges_hash(a, a) != ranges_hash(a + 1e-3, a)


def test_backfill_matches_what_a_fresh_build_writes():
    """Backfilling a library file gives the same game as building it from the
    checked-in preflop ranges, and refuses ranges the file wasn't solved
    from."""
    f = ROOT.parent / "public/data/postflop/BTN-r2.5_BB-c/Kh7d2c.json"
    d = json.loads(f.read_text())
    d.pop("game", None)
    d.pop("game_hash", None)
    d.pop("solver", None)
    assert solved_from(d, RANGES)
    assert not solved_from(d, (RANGES[0], RANGES[1] * 0.9))
    back = with_game(d, PREFLOP)
    fresh = _game(bet_tree=d["bet_tree"])
    assert back["game"] == fresh and back["game_hash"] == game_hash(fresh)
    assert with_game(back, PREFLOP) is back  # idempotent
