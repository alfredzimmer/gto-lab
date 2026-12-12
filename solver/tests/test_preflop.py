"""Preflop solver (Phase 3 of ROADMAP.md)."""

import numpy as np
import pytest

from poker_solver.preflop.classes import (
    CLASS_OF_COMBO,
    COMBO_COUNT,
    NAMES,
    equity_table,
    to_combos,
)
from poker_solver.preflop.game import HU_PUSH_FOLD, PreflopConfig, Terminal, build_tree, walk
from poker_solver.preflop.solver import PreflopSolver

IDX = {n: i for i, n in enumerate(NAMES)}


def test_classes():
    assert len(NAMES) == 169 and len(set(NAMES)) == 169
    assert COMBO_COUNT.sum() == 1326
    assert COMBO_COUNT[IDX["AA"]] == 6
    assert COMBO_COUNT[IDX["AKs"]] == 4
    assert COMBO_COUNT[IDX["AKo"]] == 12
    assert COMBO_COUNT[IDX["72o"]] == 12
    w = np.zeros(169)
    w[IDX["AKs"]] = 1
    assert to_combos(w).sum() == 4
    assert NAMES[CLASS_OF_COMBO[0]] == "32s"  # combo 0 is (2c, 3c)
    assert NAMES[CLASS_OF_COMBO[12]] == "22"  # combo 12 is (2c, 2d)


def test_equity_table_sanity():
    eq, compat = equity_table()
    np.testing.assert_allclose(eq + eq.T, 1.0, atol=1e-4)
    assert eq[IDX["AA"], IDX["KK"]] == pytest.approx(0.82, abs=0.01)
    assert eq[IDX["AKo"], IDX["QQ"]] == pytest.approx(0.43, abs=0.015)
    assert eq[IDX["AKs"], IDX["22"]] == pytest.approx(0.50, abs=0.015)
    assert eq[IDX["72o"], IDX["AA"]] == pytest.approx(0.12, abs=0.015)
    assert compat[IDX["AA"], IDX["AA"]] == 6
    assert compat[IDX["AKs"], IDX["AKs"]] == 12
    assert compat[IDX["AA"], IDX["KK"]] == 36
    # Each combo is compatible with exactly 1225 others.
    np.testing.assert_allclose(compat.sum(axis=1), COMBO_COUNT * 1225)


def test_tree_shape_6max():
    root = build_tree(PreflopConfig())
    terms = [t for t in walk(root) if isinstance(t, Terminal)]
    # every pot that continues is heads-up
    for t in terms:
        if t.kind != "fold":
            assert len(set(t.pair)) == 2
    called = {(t.pair, t.pot_type) for t in terms if t.kind == "called"}
    assert len({p for p, k in called if k == "srp"}) == 15  # every opener/caller pair
    assert ((3, 5), "srp") in called  # BTN open, BB call
    # squeezes create 3-bet pots between the squeezer and opener or caller
    assert any(t.path.endswith("CO:c") and t.pot_type == "3bp" for t in terms if t.kind == "called")
    # all-in only when someone actually has 100bb in
    for t in terms:
        if t.kind == "allin":
            assert max(t.contrib) == pytest.approx(100.0)


def test_hu_push_fold_converges_to_equilibrium():
    """2-player push/fold at 10bb: every terminal's exact-removal pair is
    both players, so the model is exact and NashConv must go to ~0."""
    s = PreflopSolver(PreflopConfig(**HU_PUSH_FOLD))
    s.run(1500)
    nc = s.nash_conv()
    assert nc["total"] < 0.005, nc
    assert sum(nc["ev"]) == pytest.approx(0.0, abs=1e-9)

    push = s.average_strategy(s.root)[1]
    call_node = s.root.children[1]
    call = s.average_strategy(call_node)[1]
    assert push[IDX["AA"]] > 0.99 and push[IDX["A2o"]] > 0.99
    assert call[IDX["AA"]] > 0.99 and call[IDX["72o"]] < 0.01
    # Known 10bb Nash: SB shoves roughly 55-60%, BB calls roughly 35-40%.
    from poker_solver.preflop.classes import PRIOR

    assert 0.5 < push @ PRIOR < 0.66
    assert 0.3 < call @ PRIOR < 0.45


@pytest.fixture(scope="module")
def six_max():
    s = PreflopSolver()
    s.run(400)
    return s


def test_six_max_sanity(six_max):
    s = six_max
    from poker_solver.preflop.classes import PRIOR

    def opening(pos):
        node = s.root
        while s.cfg.positions[node.player] != pos:
            node = node.children[0]
        return s.average_strategy(node)[1]

    freqs = [opening(p) @ PRIOR for p in ("UTG", "HJ", "CO", "BTN", "SB")]
    utg = opening("UTG")
    assert utg[IDX["AA"]] > 0.95 and utg[IDX["72o"]] < 0.05
    # Ranges widen with position, and UTG stays in a realistic 6-max band.
    assert all(a < b for a, b in zip(freqs, freqs[1:])), freqs
    assert 0.10 < freqs[0] < 0.22, freqs
    nc = s.nash_conv()
    assert nc["total"] < 0.05, nc
    assert nc["ev"].sum() == pytest.approx(0.0, abs=1e-9)  # zero-sum


def test_exported_spot_feeds_postflop_solver():
    """The checked-in preflop solution exports heads-up spots whose ranges
    plug straight into the postflop solver."""
    import json
    from pathlib import Path

    from poker_solver.postflop.cards import parse_board
    from poker_solver.postflop.solver import PostflopSolver
    from poker_solver.preflop.classes import to_combos

    data = json.loads(
        (Path(__file__).parents[1] / "poker_solver/preflop/preflop_6max.json").read_text()
    )
    spots = {s["id"]: s for s in data["spots"]}
    assert len(spots) == len(data["spots"])  # ids are unique
    # every called terminal is exported; rare ones are flagged, not dropped
    assert any(s["rare"] for s in data["spots"]) and not spots["BTN-r2.5_BB-c"]["rare"]
    spot = spots["BTN-r2.5_BB-c"]
    assert (spot["ip"], spot["oop"]) == ("BTN", "BB")
    assert spot["pot"] == pytest.approx(5.5) and spot["stack"] == pytest.approx(97.5)
    oop, ip = np.array(spot["ranges"]["oop"]), np.array(spot["ranges"]["ip"])
    assert oop[IDX["AA"]] < 0.5  # BB 3-bets aces most of the time instead of flatting
    assert ip[IDX["72o"]] < 0.05 and ip[IDX["A5s"]] > 0.9

    solver = PostflopSolver(
        parse_board("Kh9d5c2sJh"), (to_combos(oop), to_combos(ip)), spot["pot"], spot["stack"]
    )
    solver.run(200)
    assert solver.exploitability()["pct_pot"] < 0.5


def test_web_export_is_in_sync():
    """public/data/preflop-6max.json must be the export of the checked-in
    solution (re-run scripts/export_preflop_web.py after a re-solve)."""
    import importlib.util
    import json
    from pathlib import Path

    root = Path(__file__).parents[1]
    spec = importlib.util.spec_from_file_location("export_web", root / "scripts/export_preflop_web.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    expected = mod.web_payload(json.loads((root / "poker_solver/preflop/preflop_6max.json").read_text()))
    actual = json.loads((root.parent / "public/data/preflop-6max.json").read_text())
    assert actual == expected


def test_class_realization_reduces_to_constants(tmp_path):
    """A fit whose factors equal the constants gives the same payoffs; a
    class with no data takes its side's mean; other pot types are scaled."""
    import json

    r_oop = [0.88] * 169
    r_oop[IDX["72o"]] = None  # no data: falls back to the mean
    fit = {"pot_type": "srp", "R": {"ip": [1.08] * 169, "oop": r_oop}, "mean": {"ip": 1.08, "oop": 0.88}}
    (tmp_path / "fit.json").write_text(json.dumps(fit))
    cfg = PreflopConfig(**{**HU_PUSH_FOLD, "stack": 20.0})
    plain = PreflopSolver(cfg)
    fitted = PreflopSolver(PreflopConfig(**{**HU_PUSH_FOLD, "stack": 20.0, "class_realization": str(tmp_path / "fit.json")}))
    # Same tree, built in the same order: compare terminal by terminal.
    assert len(plain._payoff) == len(fitted._payoff) > 0
    for (u, v), (x, y) in zip(plain._payoff.values(), fitted._payoff.values()):
        np.testing.assert_allclose(x, u, rtol=1e-12)
        np.testing.assert_allclose(y, v, rtol=1e-12)
    ip, oop = fitted.realization("3bp")
    np.testing.assert_allclose(ip, 1.04)
    np.testing.assert_allclose(oop, 0.94)


def test_class_realization_picks_the_fit_for_the_openers_role(tmp_path):
    """Single-raised pots use the fit made for their opener's role (in or out
    of position), else the constants; other pot types use the first fit."""
    import json

    def fit(name, opener_ip, r_ip, r_oop):
        d = {"pot_type": "srp", "opener_ip": opener_ip, "R": {"ip": [r_ip] * 169, "oop": [r_oop] * 169}, "mean": {"ip": r_ip, "oop": r_oop}}
        (tmp_path / name).write_text(json.dumps(d))
        return str(tmp_path / name)

    btn = fit("btn.json", True, 1.2, 0.8)
    sb = fit("sb.json", False, 1.1, 0.9)
    legacy = fit("legacy.json", None, 1.3, 0.7)
    cfg = {**HU_PUSH_FOLD, "stack": 20.0}

    def check(solver, opener_ip, want):
        ip, oop = solver.realization("srp", opener_ip=opener_ip)
        np.testing.assert_allclose(np.broadcast_to(ip, (169,)), want[0])
        np.testing.assert_allclose(np.broadcast_to(oop, (169,)), want[1])

    both = PreflopSolver(PreflopConfig(**cfg, class_realization=(btn, sb)))
    check(both, True, (1.2, 0.8))
    check(both, False, (1.1, 0.9))
    np.testing.assert_allclose(both.realization("3bp")[0], 1.2 * 1.04 / 1.08)

    only_btn = PreflopSolver(PreflopConfig(**cfg, class_realization=btn))
    check(only_btn, False, (1.08, 0.88))  # no fit for the role: constants

    # A fit for the role beats one without a role, whatever the order.
    mixed = PreflopSolver(PreflopConfig(**cfg, class_realization=(legacy, sb)))
    check(mixed, False, (1.1, 0.9))
    check(mixed, True, (1.3, 0.7))


def test_class_realization_prefers_the_fit_for_the_exact_pot(tmp_path):
    """A fit whose spot names the pot's opener and caller beats a fit that
    only matches the opener's role; other pots of that role keep the role
    fit."""
    import json

    def fit(name, spot, r_ip, r_oop):
        d = {"spot": spot, "pot_type": "srp", "opener_ip": True, "R": {"ip": [r_ip] * 169, "oop": [r_oop] * 169}, "mean": {"ip": r_ip, "oop": r_oop}}
        (tmp_path / name).write_text(json.dumps(d))
        return str(tmp_path / name)

    btn = fit("btn.json", "BTN-r2.5_BB-c", 1.2, 0.8)
    utg = fit("utg.json", "UTG-r2.5_BB-c", 1.05, 0.95)
    s = PreflopSolver(PreflopConfig(**{**HU_PUSH_FOLD, "stack": 20.0}, class_realization=(btn, utg)))
    ip, oop = s.realization("srp", opener_ip=True, pair=("UTG", "BB"))
    np.testing.assert_allclose((ip[0], oop[0]), (1.05, 0.95))
    ip, oop = s.realization("srp", opener_ip=True, pair=("CO", "BB"))
    np.testing.assert_allclose((ip[0], oop[0]), (1.2, 0.8))
    ip, oop = s.realization("srp", opener_ip=True)
    np.testing.assert_allclose((ip[0], oop[0]), (1.2, 0.8))


def test_action_values_are_bb_evs_consistent_with_the_game_value():
    """Per-class action EVs at the root, averaged by the strategy and the
    class prior, give the first player's EV; folding first in is worth
    exactly minus the blind posted (0 for UTG)."""
    from poker_solver.preflop.classes import PRIOR

    s = PreflopSolver(PreflopConfig(**{**HU_PUSH_FOLD, "stack": 20.0}))
    s.run(300)
    root = s.root
    reach = s.reaches()[id(root)]
    ev = s.action_values(root, reach)
    sigma = s.average_strategy(root)
    p = root.player
    k_fold = root.actions.index("f")
    blind = s.cfg.blind(s.cfg.positions[p])
    np.testing.assert_allclose(ev[k_fold], -blind, atol=1e-9)
    want = s.values()[p]
    got = float(((sigma * ev).sum(axis=0) * PRIOR).sum() / PRIOR.sum())
    np.testing.assert_allclose(got, want, rtol=1e-6, atol=1e-9)


def test_action_values_score_untaken_actions_by_best_play_after(six_max):
    """A class that never takes an action has a uniform (meaningless)
    average strategy after it. Its EV must assume it plays well there: at
    a converged first-in decision, folded hands' opens score near zero at
    the margin instead of ~-0.3 bb from 4-betting junk a third of the time,
    and no action beats the class's own mix by more than solver noise."""
    s = six_max
    node = s.root
    while s.cfg.positions[node.player] != "BTN":
        node = node.children[0]
    ev = s.action_values(node, s.reaches()[id(node)])
    sigma = s.average_strategy(node)
    mix = (sigma * ev).sum(axis=0)
    assert (ev.max(axis=0) - mix).max() < 0.05
    folded = sigma[0] > 0.99
    # The best folded hand's open is close to break-even (fold = 0).
    assert ev[1][folded].max() > -0.05
