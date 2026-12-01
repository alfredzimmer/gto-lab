"""Accuracy against an independent solver.

Game values (OOP's EV, chips, pot 100, stack 1800) for bet-only trees,
computed with b-inary/postflop-solver (exploitability <= 0.1% pot) on the
same ranges and trees. Only the numbers are recorded here; that solver is
not part of this repo. Both solvers converge to the same equilibrium value,
and a strategy profile with exploitability e (mean of the two best-response
gains) has values within 2e of it, so ours must land within 2e(ours) +
2e(reference) of the reference value.

Skipped when the native solver hasn't been built.
"""

import pytest

from poker_solver.postflop import native
from poker_solver.postflop.cards import parse_range

from test_postflop_native import IP, OOP

pytestmark = pytest.mark.skipif(not native.available(), reason="native solver not built")


def _st(bets, all_in=False):
    return {"bets": bets, "raises": [], "bet_all_in": all_in}


# name: (board, streets, reference OOP EV)
REFERENCE = {
    "river_rainbow": ("Kh7d2c9s4h", {"river": _st([0.5, 1.0], True)}, -12.9462),
    "turn_rainbow": ("Kh7d2c9s", {"turn": _st([0.5, 1.0]), "river": _st([0.5], True)}, -16.3744),
    "turn_twotone": ("Kh9h5c2c", {"turn": _st([0.5, 1.0]), "river": _st([0.5], True)}, -9.1208),
    "flop_monotone": ("9s7s2s", {"flop": _st([0.5]), "turn": _st([0.5]), "river": _st([0.5], True)}, -9.3395),
}


# 5% rake capped at 6 chips, on the called pot (folds included): the game
# is no longer zero-sum, so both players' values are checked.
REFERENCE_RAKED = {
    "river_rainbow": ("Kh7d2c9s4h", {"river": _st([0.5, 1.0], True)}, (-15.0729, 9.6934)),
    "turn_twotone": ("Kh9h5c2c", {"turn": _st([0.5, 1.0]), "river": _st([0.5], True)}, (-11.4359, 5.9410)),
}


@pytest.mark.parametrize("name", list(REFERENCE_RAKED))
def test_raked_game_values_match_reference_solver(name):
    board, streets, ref = REFERENCE_RAKED[name]
    rs = native.solve(
        board,
        (parse_range(OOP), parse_range(IP)),
        100,
        1800,
        1000,
        {"streets": streets, "max_raises": 0},
        report_every=25,
        target_pct_pot=0.1,
        rake_rate=0.05,
        rake_cap=6.0,
    )
    expl = rs["exploitability"][-1]["bb"]
    for p in (0, 1):
        assert rs["ev"][p] == pytest.approx(ref[p], abs=2 * expl + 2 * 0.1 + 0.01)
    assert sum(rs["ev"]) < -4  # the rake leaves the game


def test_rake_without_a_cap_is_uncapped():
    board, streets, _ = REFERENCE_RAKED["river_rainbow"]
    args = (board, (parse_range(OOP), parse_range(IP)), 100, 1800, 200, {"streets": streets, "max_raises": 0})
    capped = native.solve(*args, report_every=200, rake_rate=0.05, rake_cap=6.0)
    uncapped = native.solve(*args, report_every=200, rake_rate=0.05)
    # Uncapped takes more rake from the bigger pots.
    assert sum(uncapped["ev"]) < sum(capped["ev"]) < 0


@pytest.mark.parametrize("name", list(REFERENCE))
@pytest.mark.parametrize("compress", [False, True])
def test_game_value_matches_reference_solver(name, compress):
    board, streets, ref = REFERENCE[name]
    rs = native.solve(
        board,
        (parse_range(OOP), parse_range(IP)),
        100,
        1800,
        1000,
        {"streets": streets, "max_raises": 0},
        report_every=25,
        target_pct_pot=0.1,
        compress=compress,
    )
    expl = rs["exploitability"][-1]["bb"]
    assert rs["exploitability"][-1]["pct_pot"] <= 0.1
    # Reference exploitability <= 0.1 chips (0.1% of a 100 pot); 0.01 for rounding.
    assert rs["ev"][0] == pytest.approx(ref, abs=2 * expl + 2 * 0.1 + 0.01)
