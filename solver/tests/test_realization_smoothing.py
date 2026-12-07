"""Shrinking per-class realization factors toward a hand-shape model."""

import numpy as np

from poker_solver.preflop.classes import NAMES
from poker_solver.preflop.smoothing import X, smooth


def _truth(seed=0):
    # Factors that follow the model's shape exactly, plus a little real
    # per-class variation.
    rng = np.random.default_rng(seed)
    beta = rng.normal(0, 0.1, X.shape[1])
    beta[0] = 1.0
    return X @ beta + rng.normal(0, 0.02, len(NAMES))


def test_noisy_classes_move_toward_the_model_and_precise_ones_stay():
    truth = _truth()
    rng = np.random.default_rng(1)
    se = np.where(np.arange(len(NAMES)) % 2 == 0, 0.01, 0.3)
    R = truth + rng.normal(0, 1, len(NAMES)) * se
    out, pred, tau = smooth(R, se)
    precise, noisy = se == 0.01, se == 0.3
    # Precise classes barely move; noisy ones end far closer to the truth.
    assert np.abs(out - R)[precise].mean() < 0.01
    assert np.abs(out - truth)[noisy].mean() < 0.5 * np.abs(R - truth)[noisy].mean()
    assert 0.005 < tau < 0.1


def test_classes_without_data_take_the_clipped_prediction():
    truth = _truth(2)
    se = np.full(len(NAMES), 0.02)
    R = truth.copy()
    missing = [NAMES.index(h) for h in ("AA", "KK", "72o", "32o")]
    R[missing] = np.nan
    se[missing] = np.nan
    out, pred, _ = smooth(R, se)
    assert np.isfinite(out).all()
    np.testing.assert_allclose(out[missing], pred[missing])
    assert (out[missing] >= np.nanmin(R)).all() and (out[missing] <= np.nanmax(R)).all()
