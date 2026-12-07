"""Per-hand EV and equity at every starting-street node."""

import numpy as np
import pytest

from poker_solver.postflop import native
from poker_solver.postflop.cards import COMBOS, parse_range

from test_postflop_locking import RANGES, RIVER, _node, _rows, _solve
from test_postflop_native import IP, OOP

pytestmark = pytest.mark.skipif(not native.available(), reason="native solver not built")


def _details(locks=None, board=RIVER, iters=300):
    return native.solve(board, RANGES, 10, 45, iters, report_every=50, locks=locks, node_details=True)


def test_root_hand_evs_average_to_the_game_value():
    out = _details()
    root = _node(out, "")
    w = [np.array([RANGES[p][c] for c in out["hands"][p]]) for p in (0, 1)]
    for p in (0, 1):
        o = 1 - p
        # opponent weight compatible with each hand (card removal)
        compat = np.array([
            sum(w[o][j] for j, d in enumerate(out["hands"][o]) if not set(COMBOS[c]) & set(COMBOS[d]))
            for c in out["hands"][p]
        ])
        ev = np.array(root["ev"][p], dtype=float)
        avg = (w[p] * compat * ev).sum() / (w[p] * compat).sum()
        assert avg == pytest.approx(out["ev"][p], abs=1e-3)


def test_river_equity_is_showdown_share():
    out = _details(iters=50)
    eq = np.array(_node(out, "")["equity"][0], dtype=float)
    assert np.nanmin(eq) >= 0 and np.nanmax(eq) <= 1
    assert np.nanmax(eq) > 0.95  # someone holds (near) the nuts


def test_values_at_a_locked_fold_node():
    free = _solve(iters=20)
    bet = next(a for a in _node(free, "")["actions"] if a.startswith("b"))
    out = _details(locks=[{"path": bet, "strategy": _rows(_node(free, bet)["actions"], "f")}])
    node = _node(out, bet)
    # IP folds everything: OOP wins half the pot, IP loses it, hand by hand.
    assert np.allclose([x for x in node["ev"][0] if x is not None], 5.0, atol=1e-4)
    assert np.allclose([x for x in node["ev"][1] if x is not None], -5.0, atol=1e-4)


def test_hands_that_never_get_there_have_no_ev():
    free = _solve(iters=20)
    root = _node(free, "")
    bet = next(a for a in root["actions"] if a.startswith("b"))
    # Lock half of OOP's hands to check: they never reach the bet node.
    strat = np.zeros((len(root["actions"]), 1326))
    checkers = free["hands"][0][::2]
    strat[root["actions"].index("x"), checkers] = 1.0
    out = _details(locks=[{"path": "", "strategy": strat.tolist()}], iters=50)
    ev = _node(out, bet)["ev"][0]
    assert all(ev[i] is None for i in range(0, len(ev), 2))
    assert any(x is not None for x in ev[1::2])


def test_details_off_by_default():
    out = _solve(iters=5)
    assert "ev" not in out["nodes"][0] and "equity" not in out["nodes"][0]


def test_probe_scores_hands_outside_the_range():
    # Probe the in-position player with every combo: those in its range get
    # their best-response value (never below the equilibrium EV), the rest a
    # finite EV and equity of their own. The solve itself is unchanged.
    out = native.solve(RIVER, RANGES, 10, 45, 100, report_every=50, node_details=True, probe=(1, np.ones(1326)))
    plain = _details(iters=100)
    assert out["nodes"][0]["ev"] == plain["nodes"][0]["ev"]
    pr = out["probe"]
    assert pr["player"] == 1 and len(pr["hands"]) > len(out["hands"][1])
    probe_ev = dict(zip(pr["hands"], pr["ev"]))
    for c, ev in zip(out["hands"][1], out["nodes"][0]["ev"][1]):
        assert probe_ev[c] >= ev - 1e-4
    outside = [i for i, c in enumerate(pr["hands"]) if c not in set(out["hands"][1])]
    assert all(np.isfinite(pr["ev"][i]) and 0 <= pr["equity"][i] <= 1 for i in outside)


def test_probes_score_both_players():
    # One probe per player in `probes` gives each player's results, the same
    # as probing that player alone; two probes for one player are refused.
    both = native.solve(RIVER, RANGES, 10, 45, 100, report_every=50, probes=[(0, np.ones(1326)), (1, np.ones(1326))])
    assert "probe" not in both and [p["player"] for p in both["probes"]] == [0, 1]
    for p in (0, 1):
        alone = native.solve(RIVER, RANGES, 10, 45, 100, report_every=50, probe=(p, np.ones(1326)))["probe"]
        assert both["probes"][p]["hands"] == alone["hands"]
        np.testing.assert_allclose(both["probes"][p]["ev"], alone["ev"], atol=1e-5)
    with pytest.raises(RuntimeError, match="two probes"):
        native.solve(RIVER, RANGES, 10, 45, 10, probe=(1, np.ones(1326)), probes=[(1, np.ones(1326))])
