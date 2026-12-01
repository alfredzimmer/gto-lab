"""Checkpoints: stop a solve, resume it later, get the same result."""

import pytest

from poker_solver.postflop import native
from poker_solver.postflop.cards import parse_range

from test_postflop_native import IP, OOP

pytestmark = pytest.mark.skipif(not native.available(), reason="native solver not built")

RANGES = (parse_range(OOP), parse_range(IP))
TURN = "Kh9h5c2c"  # two-tone: exercises isomorphic river cards too


@pytest.mark.parametrize("compress", [False, True])
def test_resume_matches_an_uninterrupted_run(tmp_path, compress):
    ck = tmp_path / "state.bin"
    straight = native.solve(TURN, RANGES, 10, 45, 40, report_every=20, compress=compress)
    native.solve(TURN, RANGES, 10, 45, 20, report_every=20, compress=compress, save_state=ck)
    resumed = native.solve(TURN, RANGES, 10, 45, 40, report_every=20, compress=compress, resume_state=ck)
    assert resumed["iterations"] == 40
    assert resumed["nodes"] == straight["nodes"]
    assert resumed["ev"] == straight["ev"]


def test_resume_at_budget_still_reports_and_ignores_number_spelling(tmp_path):
    ck = tmp_path / "state.bin"
    first = native.solve(TURN, RANGES, 10, 45, 20, report_every=20, save_state=ck)
    # Same game written with floats; nothing left to run but output.
    again = native.solve(TURN, RANGES, 10.0, 45.0, 20, report_every=20, resume_state=ck)
    assert again["exploitability"][-1]["bb"] == pytest.approx(first["exploitability"][-1]["bb"])
    assert again["nodes"] == first["nodes"]


def test_checkpoint_from_another_game_is_rejected(tmp_path):
    ck = tmp_path / "state.bin"
    native.solve(TURN, RANGES, 10, 45, 5, report_every=5, save_state=ck)
    with pytest.raises(RuntimeError, match="different game"):
        native.solve(TURN, RANGES, 10, 60, 10, report_every=5, resume_state=ck)  # other stack
    with pytest.raises(RuntimeError, match="different game"):
        native.solve(TURN, RANGES, 10, 45, 10, report_every=5, compress=True, resume_state=ck)
