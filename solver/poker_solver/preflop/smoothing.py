"""Smooth per-class realization factors toward a model of hand shape.

A fitted factor per class (scripts/fit_realization.py) is a ratio of sums
over ~100 flops, and some classes carry little equity mass, so neighbours
like 22 and 33 can differ by 0.4 from noise alone. Classes a player never
reaches the flop with (BB's 3-bets and folds) have no factor at all.

`smooth` fits a weighted least-squares model of R on hand shape (pair rank,
suitedness, high and low rank, gap), estimates how much classes truly vary
around it (tau^2, method of moments), and shrinks each class toward the
model by its own noise:

  R_smooth = pred + tau^2 / (tau^2 + se^2) * (R - pred)

A well-measured class keeps its factor; a noisy one moves toward hands of
the same shape; a class with no data takes the model's prediction, clipped
to the range of measured factors.
"""

import numpy as np

from .classes import NAMES

RANKS = "23456789TJQKA"


def features(name: str) -> np.ndarray:
    """Design row for a class name like "AA", "76s", "K6o"."""
    hi, lo = RANKS.index(name[0]), RANKS.index(name[1])
    pair = name[0] == name[1]
    suited = name.endswith("s")
    x = [1.0, float(pair)]
    # Pairs: their own slope in rank (linear: a player may only reach the
    # flop with small pairs, and a curve would extrapolate wildly to AA).
    x += [hi / 12 * pair]
    # Non-pairs: high card (one-hot, 3..A), low card (quadratic), gap
    # (one-hot 0..3, 4+), suitedness and how it scales with connectedness.
    np_ = 0.0 if pair else 1.0
    x += [np_ * (hi == k) for k in range(2, 13)]
    lr = lo / 12
    x += [np_ * lr, np_ * lr * lr]
    gap = hi - lo - 1
    x += [np_ * (min(gap, 4) == g) for g in range(1, 5)]
    x += [np_ * suited, np_ * suited * (gap == 0), np_ * suited * (gap == 1), np_ * suited * (gap == 2)]
    return np.array(x)


X = np.array([features(n) for n in NAMES])


def smooth(R: np.ndarray, se: np.ndarray, mass: np.ndarray | None = None):
    """Shrunk factors, the model's prediction, and tau.

    R and se are per class (nan where there is no data). `mass` optionally
    weights classes in the regression (e.g. range weight x equity mass), on
    top of the 1 / (se^2 + tau^2) noise weights.
    """
    ok = np.isfinite(R) & np.isfinite(se) & (se > 0)
    if ok.sum() < X.shape[1] // 2:
        raise ValueError(f"only {ok.sum()} classes with data")
    m = np.ones(len(R)) if mass is None else np.asarray(mass, dtype=float)
    tau2 = np.var(R[ok])
    for _ in range(50):
        w = np.where(ok, 1 / (se**2 + tau2), 0.0) * np.where(ok, np.maximum(m, 1e-9), 0.0)
        Xw = X[ok] * w[ok, None]
        # A small ridge keeps rank-deficient shapes (e.g. no suited data) stable.
        beta = np.linalg.solve(X[ok].T @ Xw + 1e-6 * np.eye(X.shape[1]), Xw.T @ R[ok])
        pred = X @ beta
        resid = R[ok] - pred[ok]
        dof = max(ok.sum() - X.shape[1], 1)
        new = max(float((resid**2).sum() / dof - np.mean(se[ok] ** 2)), 1e-4)
        if abs(new - tau2) < 1e-7:
            tau2 = new
            break
        tau2 = new
    # Classes without data are extrapolations; keep them within what was
    # measured.
    pred = np.where(ok, pred, np.clip(pred, R[ok].min(), R[ok].max()))
    k = np.where(ok, tau2 / (tau2 + np.where(ok, se, 1.0) ** 2), 0.0)
    out = pred + k * np.where(ok, R - pred, 0.0)
    return out, pred, float(np.sqrt(tau2))
