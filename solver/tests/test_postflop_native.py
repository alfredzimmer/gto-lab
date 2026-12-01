"""Parity: the native solver (solver/postflop-rs) runs the same algorithm as
the numpy reference, so after the same number of iterations both must give
the same strategies, EVs and exploitability up to f32 rounding.

Only the first few iterations are compared on trees with chance nodes:
regret matching amplifies f32-vs-f64 rounding near zero regret, so the two
runs drift apart on near-indifferent hands later while both still converge.
Convergence of the native solver is checked separately.

Skipped when the binary hasn't been built (`cargo build --release`).
"""

import json

import numpy as np
import pytest

from poker_solver.postflop import native
from poker_solver.postflop.cards import parse_board, parse_range
from poker_solver.postflop.solver import PostflopSolver
from poker_solver.postflop.tree import DEFAULT_TREE

pytestmark = pytest.mark.skipif(not native.available(), reason="native solver not built")

OOP = "22+, A2s+, KTs+, QTs+, JTs, T9s, 98s, 87s, 76s, 65s, ATo+, KJo+, QJo"
IP = "66+, ATs+, KJs+, QJs, JTs, T9s, 98s, AJo+, KQo"


def _compare(board_str, pot, stack, iters, tree=None):
    board = parse_board(board_str)
    ranges = (parse_range(OOP), parse_range(IP))
    tree_dict = tree or json.loads(DEFAULT_TREE.read_text())
    from poker_solver.postflop.tree import BetTree

    py = PostflopSolver(board, ranges, pot, stack, BetTree.from_dict(tree_dict))
    py.run(iters)
    rs = native.solve(board_str, ranges, pot, stack, iters, tree_dict, report_every=iters)

    for p in (0, 1):
        assert rs["hands"][p] == [int(c) for c in py.hands[p].combo]

    def walk(node, out):
        from poker_solver.postflop.tree import Decision

        if isinstance(node, Decision):
            out[node.path] = (node.actions, py.average_strategy(node))
            for c in node.children:
                walk(c, out)
        return out

    py_nodes = walk(py.root, {})
    assert len(rs["nodes"]) == len(py_nodes)
    for n in rs["nodes"]:
        actions, sigma = py_nodes[n["path"]]
        assert n["actions"] == actions
        np.testing.assert_allclose(np.array(n["strategy"]), sigma, atol=2e-3)

    np.testing.assert_allclose(rs["ev"], py.ev(), atol=2e-3)
    assert rs["exploitability"][-1]["bb"] == pytest.approx(py.exploitability()["bb"], abs=2e-3)


def test_native_matches_reference_on_river():
    _compare("Kh9d5c2sJh", pot=10, stack=45, iters=200)


def test_native_matches_reference_on_turn():
    _compare("Kh9d5c2s", pot=10, stack=45, iters=3)


def test_native_matches_reference_on_all_in_runout_flop():
    # Stack <= pot/3-bet sizes make many lines go all-in on the flop, which
    # exercises chained turn+river chance nodes with no betting.
    tree = {
        "streets": {
            "flop": {"bets": [1.0], "raises": [], "bet_all_in": True},
            "turn": {"bets": [1.0], "raises": [], "bet_all_in": False},
            "river": {"bets": [1.0], "raises": [], "bet_all_in": False},
        },
        "max_raises": 0,
    }
    board = parse_board("Kh9d5c")
    ranges = (parse_range("AA, KK, 55, AKs, QJs"), parse_range("QQ, JJ, AQs, KQs"))
    from poker_solver.postflop.tree import BetTree

    py = PostflopSolver(board, ranges, 10, 5, BetTree.from_dict(tree))
    py.run(3)
    rs = native.solve("Kh9d5c", ranges, 10, 5, 3, tree, report_every=3)
    np.testing.assert_allclose(rs["ev"], py.ev(), atol=2e-3)
    assert rs["exploitability"][-1]["bb"] == pytest.approx(py.exploitability()["bb"], abs=2e-3)


def test_suit_isomorphism_matches_solving_every_card():
    # Hearts and clubs on board: diamonds and spades are interchangeable, so
    # one river card of each such pair is solved and reused for the other.
    ranges = (parse_range(OOP), parse_range(IP))
    on = native.solve("Kh9h5c2c", ranges, 10, 45, 40, report_every=40)
    off = native.solve("Kh9h5c2c", ranges, 10, 45, 40, report_every=40, isomorphism=False)
    assert on["tree"]["decision"] < off["tree"]["decision"]  # fewer rivers solved
    assert [n["path"] for n in on["nodes"]] == [n["path"] for n in off["nodes"]]
    for a, b in zip(on["nodes"], off["nodes"]):
        np.testing.assert_allclose(a["strategy"], b["strategy"], atol=1e-4)
    np.testing.assert_allclose(on["ev"], off["ev"], atol=1e-5)


def test_native_compressed_storage_converges():
    ranges = (parse_range(OOP), parse_range(IP))
    rs = native.solve(
        "Kh9d5c2s", ranges, 10, 45, 300, report_every=50, target_pct_pot=0.3, compress=True
    )
    assert rs["exploitability"][-1]["pct_pot"] <= 0.3
    assert sum(rs["ev"]) == pytest.approx(0.0, abs=1e-3)


def test_native_turn_converges():
    ranges = (parse_range(OOP), parse_range(IP))
    rs = native.solve("Kh9d5c2s", ranges, 10, 45, 300, report_every=50, target_pct_pot=0.2)
    assert rs["exploitability"][-1]["pct_pot"] <= 0.2
    assert sum(rs["ev"]) == pytest.approx(0.0, abs=1e-3)


def test_native_rejects_bad_input():
    ranges = (parse_range(OOP), parse_range(IP))
    with pytest.raises(RuntimeError, match="at least 1"):
        native.solve("Kh9d5c2sJh", ranges, 10, 45, 0)
    with pytest.raises(RuntimeError, match="turn"):
        tree = json.loads(DEFAULT_TREE.read_text())
        del tree["streets"]["turn"]
        native.solve("Kh9d5c2s", ranges, 10, 45, 5, tree)


def test_native_is_deterministic():
    ranges = (parse_range(OOP), parse_range(IP))
    a = native.solve("Kh9d5c2s", ranges, 10, 45, 20, report_every=20)
    b = native.solve("Kh9d5c2s", ranges, 10, 45, 20, report_every=20)
    assert a["nodes"] == b["nodes"] and a["ev"] == b["ev"]


def test_native_parses_range_strings_like_python():
    text = (OOP + ", AhKh:0.5", IP + ", QQ:0.25")
    arrays = (parse_range(text[0]), parse_range(text[1]))
    a = native.solve("Kh9d5c2sJh", arrays, 10, 45, 20, report_every=20)
    b = native.solve("Kh9d5c2sJh", text, 10, 45, 20, report_every=20)
    assert a["hands"] == b["hands"] and a["ev"] == b["ev"]
    with pytest.raises(RuntimeError, match="bad range token"):
        native.solve("Kh9d5c2sJh", ("AKx", IP), 10, 45, 1)
