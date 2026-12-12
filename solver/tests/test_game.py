"""Game definitions and hashes for library solves (ROADMAP §6)."""

import json
import sys
from pathlib import Path

import numpy as np

from poker_solver.game import game_definition, game_hash, ranges_hash

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
from add_game_block import solved_from, with_game  # noqa: E402

from poker_solver.postflop.cards import parse_card  # noqa: E402
from poker_solver.preflop.classes import _class_of  # noqa: E402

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


def _class_ranges(d: dict) -> tuple[np.ndarray, np.ndarray]:
    """The 169 class weights a library file was solved from, read back from
    its per-combo weights (every combo of a class has the class's weight)."""
    out = []
    for p in (0, 1):
        w = np.zeros(169)
        for h, x in zip(d["hands"][p], d["weights"][p]):
            w[_class_of(parse_card(h[:2]), parse_card(h[2:]))] = x
        out.append(w)
    return out[0], out[1]


def test_backfill_matches_what_a_fresh_build_writes():
    """Backfilling a library file gives the same game as building it from the
    ranges it was solved from (its stored hash), and refuses ranges the file
    wasn't solved from. The library is solved from the checked-in preflop
    solution, so its ranges are used (the file's weights are rounded to 4
    decimals, too coarse to rebuild the hash from)."""
    f = ROOT.parent / "public/data/postflop/BTN-r2.5_BB-c/Kc7d2h.json"
    d = json.loads(f.read_text())
    stored = d.pop("game_hash")
    d.pop("game", None)
    d.pop("solver", None)
    src = next(s for s in PREFLOP["spots"] if s["id"] == d["spot"]["id"])
    ranges = (np.array(src["ranges"]["oop"]), np.array(src["ranges"]["ip"]))
    assert np.allclose(ranges, _class_ranges(d), atol=1e-4)
    assert solved_from(d, ranges)
    assert not solved_from(d, (ranges[0], ranges[1] * 0.9))
    spot = next(s for s in PREFLOP["spots"] if s["id"] == d["spot"]["id"])
    spot = {**spot, "ranges": {"oop": list(ranges[0]), "ip": list(ranges[1])}}
    preflop = {**PREFLOP, "spots": [spot]}
    back = with_game(d, preflop)
    fresh = game_definition(d["spot"], PREFLOP["config"], d["bet_tree"], ranges)
    assert back["game"] == fresh and back["game_hash"] == game_hash(fresh) == stored
    assert with_game(back, preflop) is back  # idempotent
