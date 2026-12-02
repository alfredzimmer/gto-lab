"""Tabular postflop solver (Phase 2 of ROADMAP.md).

Checks:
1. Card-removal terminal maths agrees with a brute-force O(H^2) sum.
2. A polarized river toy game converges to its closed-form equilibrium.
3. Exploitability on real river and turn spots falls under the roadmap
   target of 0.5% of the pot.
"""

import numpy as np
import pytest

from poker_solver.postflop.hand_eval import evaluate7
from poker_solver.postflop.cards import COMBOS, parse_board, parse_range
from poker_solver.postflop.solver import PostflopSolver
from poker_solver.postflop.tree import BetTree, Terminal, build_tree, count_nodes

POLAR_TREE = BetTree.from_dict(
    {
        "streets": {"river": {"bets": [1.0], "raises": [], "bet_all_in": False}},
        "max_raises": 0,
    }
)


def _brute_terminal(solver, node, p, r_opp):
    mine, opp = solver.hands[p], solver.hands[1 - p]
    out = np.zeros(len(mine))
    for i in range(len(mine)):
        a = {int(mine.c1[i]), int(mine.c2[i])}
        for j in range(len(opp)):
            if a & {int(opp.c1[j]), int(opp.c2[j])}:
                continue
            if node.kind == "fold":
                u = (
                    solver.pot / 2 + node.inv[1 - p]
                    if node.folder != p
                    else -(solver.pot / 2 + node.inv[p])
                )
            else:
                si = evaluate7([*a, *node.board])
                sj = evaluate7([int(opp.c1[j]), int(opp.c2[j]), *node.board])
                u = (solver.pot / 2 + node.inv[0]) * ((si > sj) - (si < sj))
            out[i] += r_opp[j] * u
    return out


def _terminals(node, acc):
    if isinstance(node, Terminal):
        acc.append(node)
    else:
        for c in getattr(node, "children", []):
            _terminals(c, acc)
    return acc


def test_terminal_values_match_brute_force():
    rng = np.random.default_rng(0)
    board = parse_board("Ah Kd 7c 7s 2h")
    w0 = np.zeros(len(COMBOS))
    w1 = np.zeros(len(COMBOS))
    w0[rng.choice(len(COMBOS), 120, replace=False)] = 1.0
    w1[rng.choice(len(COMBOS), 120, replace=False)] = 1.0
    solver = PostflopSolver(board, (w0, w1), pot=10, stack=50)
    terms = _terminals(solver.root, [])
    kinds = {t.kind for t in terms}
    assert kinds == {"fold", "showdown"}
    for t in terms[:6]:
        for p in (0, 1):
            r_opp = rng.random(len(solver.hands[1 - p]))
            fast = solver._terminal(t, p, r_opp)
            slow = _brute_terminal(solver, t, p, r_opp)
            np.testing.assert_allclose(fast, slow, atol=1e-9)


def test_polarized_river_matches_closed_form():
    """OOP holds nuts (JT = Broadway) or air (43); IP holds a bluff-catcher
    (88). Pot-size bet: OOP bets all value and bluffs b/(P+2b) = 1/3 of its
    betting range, so half the air; IP calls P/(P+b) = 1/2."""
    board = parse_board("As Ks Qd 7h 2c")
    oop = parse_range("JT, 43")
    ip = parse_range("88")
    solver = PostflopSolver(board, (oop, ip), pot=10, stack=10, bet_tree=POLAR_TREE)
    solver.run(2000)

    root = solver.strategy_at("")
    bet = root["actions"].index("a10")
    by_class = {"JT": [], "43": []}
    for ci, probs in root["strategy"].items():
        a, b = COMBOS[ci]
        cls = "JT" if {a % 13, b % 13} == {9, 8} else "43"
        by_class[cls].append(probs[bet])
    assert np.mean(by_class["JT"]) == pytest.approx(1.0, abs=0.01)
    assert np.mean(by_class["43"]) == pytest.approx(0.5, abs=0.02)

    facing = solver.strategy_at("a10")
    call = facing["actions"].index("c")
    assert np.mean([p[call] for p in facing["strategy"].values()]) == pytest.approx(0.5, abs=0.02)

    # Game value: OOP wins 2.5 bb/hand (value bets earn 10, air loses 5).
    ev0, ev1 = solver.ev()
    assert ev0 == pytest.approx(2.5, abs=0.05)
    assert ev0 + ev1 == pytest.approx(0.0, abs=1e-9)
    assert solver.exploitability()["pct_pot"] < 0.2


def test_default_tree_shape():
    bt = BetTree.load()
    assert set(bt.streets) == {"flop", "turn", "river"}
    river = build_tree(parse_board("As Ks Qd 7h 2c"), pot=6, stack=97, bet_tree=bt)
    assert river.actions == ["x", "b4.5", "a97"]
    counts = count_nodes(river)
    assert counts["chance"] == 0 and counts["decision"] > 0


def test_raise_all_in_option():
    """raise_all_in=False drops the all-in raise (default keeps it); with no
    sized raises either, the street has no raises."""
    board = parse_board("As Ks Qd 7h 2c")

    def facing_bet(river: dict) -> list[str]:
        bt = BetTree.from_dict({"streets": {"river": river}, "max_raises": 1})
        root = build_tree(board, pot=10, stack=100, bet_tree=bt)
        return root.children[root.actions.index("b5")].actions

    assert facing_bet({"bets": [0.5], "raises": [3]}) == ["f", "c", "r15", "a100"]
    assert facing_bet({"bets": [0.5], "raises": [3], "raise_all_in": False}) == ["f", "c", "r15"]
    assert facing_bet({"bets": [0.5], "raises": [], "raise_all_in": False}) == ["f", "c"]


RIVER_OOP = "22, 33, 44, 55, 66, 77, 88, 99, TT, JJ, A2s, A3s, A4s, A5s, A9s, ATs, AJs, AQs, KJs, KTs, QJs, QTs, JTs, T9s, 98s, 87s, 76s, 65s, AJo, AQo, KQo, KJo, QJo, JTo"
RIVER_IP = "QQ, KK, AA, 99, 88, 77, 66, AKs, AQs, AJs, ATs, KQs, KJs, QJs, JTs, T9s, 98s, AKo, AQo, AJo, KQo, KJo"


def test_river_spot_converges():
    board = parse_board("Kh 9d 5c 2s Jh")
    solver = PostflopSolver(
        board, (parse_range(RIVER_OOP), parse_range(RIVER_IP)), pot=10, stack=45
    )
    solver.run(300)
    e = solver.exploitability()
    assert e["pct_pot"] < 0.5, e
    ev0, ev1 = solver.ev()
    assert ev0 + ev1 == pytest.approx(0.0, abs=1e-9)


def test_turn_spot_converges():
    board = parse_board("Kh 9d 5c 2s")
    solver = PostflopSolver(
        board, (parse_range(RIVER_OOP), parse_range(RIVER_IP)), pot=10, stack=45
    )
    solver.run(150)
    assert solver.exploitability()["pct_pot"] < 0.5


def test_range_parsing_shorthand_and_errors():
    assert parse_range("22+").sum() == 13 * 6
    assert parse_range("ATs+").sum() == 4 * 4  # ATs AJs AQs AKs
    assert parse_range("KTo+").sum() == 3 * 12  # KTo KJo KQo
    assert parse_range("AK").sum() == 16
    assert parse_range("AhKh, QQ:0.5").sum() == 1 + 6 * 0.5
    for bad in ("AKx", "AAs", "A", "ZZ", "AhK"):
        with pytest.raises(ValueError):
            parse_range(bad)
    for bad in ("Kh9d", "Kh9d5", "Kh9d5c2s7h3c", "KhKh5c"):
        with pytest.raises(ValueError):
            parse_board(bad)


def test_empty_or_fully_blocked_ranges_raise():
    board = parse_board("Kh9d5c2sJh")
    with pytest.raises(ValueError):
        PostflopSolver(board, (parse_range(""), parse_range("AA")), pot=10, stack=45)
    with pytest.raises(ValueError):
        PostflopSolver(board, (parse_range("AsAc"), parse_range("AsKc")), pot=10, stack=45)


def test_paths_include_dealt_cards():
    board = parse_board("Kh 9d 5c 2s")
    solver = PostflopSolver(board, (parse_range("AA, 76s"), parse_range("KQ")), pot=10, stack=45)
    river = solver.root.children[0].children[0].children[parse_board("7h 2c 3d")[0]]
    assert river.path == "x x | 7h"
    assert solver.strategy_at("x x | 7h")["player"] == 0
