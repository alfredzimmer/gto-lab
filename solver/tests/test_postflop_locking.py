"""Node locking: fix one player's strategy at a node, solve the rest."""

import numpy as np
import pytest

from poker_solver.postflop import native
from poker_solver.postflop.cards import parse_range

from test_postflop_native import IP, OOP

pytestmark = pytest.mark.skipif(not native.available(), reason="native solver not built")

RIVER = "Kh9d5c2sJh"
RANGES = (parse_range(OOP), parse_range(IP))


def _solve(locks=None, iters=300):
    return native.solve(RIVER, RANGES, 10, 45, iters, report_every=50, locks=locks)


def _node(out, path):
    return next(n for n in out["nodes"] if n["path"] == path)


def _rows(actions, pick):
    """A full lock: every combo plays action `pick`."""
    return [[1.0 if a == pick else 0.0] * 1326 for a in actions]


def test_locked_node_reports_the_locked_strategy():
    free = _solve(iters=20)
    root = _node(free, "")
    out = _solve(locks=[{"path": "", "strategy": _rows(root["actions"], "x")}], iters=50)
    s = np.array(_node(out, "")["strategy"])
    assert np.allclose(s[root["actions"].index("x")], 1.0)


def test_solver_exploits_a_locked_overfolder():
    # IP folds every hand to OOP's bet: OOP should bet (nearly) everything.
    free = _solve(iters=20)
    root = _node(free, "")
    bet = next(a for a in root["actions"] if a.startswith("b"))
    facing = _node(free, bet)
    out = _solve(locks=[{"path": bet, "strategy": _rows(facing["actions"], "f")}])
    s = np.array(_node(out, "")["strategy"])
    # A few strong hands may still check to trap; nearly everything bets.
    assert s[root["actions"].index("x")].mean() < 0.05
    # Every bet takes the pot: OOP's value is half the pot (zero-sum split).
    assert out["ev"][0] == pytest.approx(5.0, abs=0.05)
    assert free["ev"][0] < 0
    # The best response respects the lock, so the locked game converges.
    assert out["exploitability"][-1]["pct_pot"] < 0.5


def test_locking_to_the_equilibrium_keeps_the_value():
    free = _solve(iters=400)
    root = _node(free, "")
    strat = np.zeros((len(root["actions"]), 1326))
    for k, row in enumerate(root["strategy"]):
        strat[k, free["hands"][0]] = row
    out = _solve(locks=[{"path": "", "strategy": strat.tolist()}], iters=400)
    assert out["ev"][0] == pytest.approx(free["ev"][0], abs=0.05)


def test_partial_lock_leaves_other_hands_free():
    free = _solve(iters=20)
    root = _node(free, "")
    strat = np.zeros((len(root["actions"]), 1326))
    c0 = free["hands"][0][0]  # lock a single combo to check
    strat[root["actions"].index("x"), c0] = 1.0
    out = _solve(locks=[{"path": "", "strategy": strat.tolist()}], iters=50)
    s = np.array(_node(out, "")["strategy"])
    assert s[root["actions"].index("x"), 0] == pytest.approx(1.0)
    assert not np.allclose(s[root["actions"].index("x")], 1.0)


def test_duplicate_lock_paths_are_rejected():
    rows = [[0.0] * 1326 for _ in range(3)]
    with pytest.raises(RuntimeError, match="two locks"):
        _solve(locks=[{"path": "", "strategy": rows}, {"path": "", "strategy": rows}], iters=1)


def test_bad_lock_is_rejected():
    with pytest.raises(RuntimeError, match="not a decision node"):
        _solve(locks=[{"path": "zz", "strategy": [[0.0] * 1326]}], iters=1)
    with pytest.raises(RuntimeError, match="rows"):
        _solve(locks=[{"path": "", "strategy": [[1.0] * 1326]}], iters=1)
