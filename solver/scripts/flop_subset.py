"""Canonical flops and a representative flop subset for the library.

Usage:
  python scripts/flop_subset.py --k 95 \
      --out ../public/data/postflop/flops.json

- Canonical form: two flops that differ only by relabelling suits have the
  same strategy. The canonical spelling is the suit relabelling whose cards,
  sorted by rank (high first) then suit (c<d<h<s), give the smallest
  (rank desc, suit) sequence. src/lib/gto/flops.ts implements the identical
  rule. There are 1,755 canonical flops; each carries its raw frequency
  (how many of the 22,100 flops map to it).
- Texture features (for "nearest solved board"): the three ranks, paired /
  trips, suit pattern (rainbow / two-tone / monotone) and connectedness.
- Subset: greedy weighted k-medoids over those features. It picks k flops
  minimizing the frequency-weighted distance from every flop to its nearest
  pick. This is our own subset, not a commercial solver's list.

The output lists every canonical flop with its weight and features, plus
the chosen subset in pick order (most representative first).
"""

import argparse
import itertools
import json
from pathlib import Path

import sys

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from poker_solver.postflop.cards import RANKS, SUITS  # noqa: E402  (one card encoding)


def canonical(cards: list[tuple[int, int]]) -> tuple[tuple[int, int], ...]:
    """cards: (rank 0..12, suit 0..3). Smallest (−rank, suit) sorted form over
    all 24 suit relabellings."""
    best = None
    for perm in itertools.permutations(range(4)):
        form = tuple(sorted(((r, perm[s]) for r, s in cards), key=lambda c: (-c[0], c[1])))
        key = tuple((-r, s) for r, s in form)
        if best is None or key < best[0]:
            best = (key, form)
    return best[1]


def spell(form) -> str:
    return "".join(RANKS[r] + SUITS[s] for r, s in form)


def features(form) -> np.ndarray:
    ranks = sorted((r for r, _ in form), reverse=True)
    suits = [s for _, s in form]
    distinct = len(set(ranks))
    n_suits = len(set(suits))
    hi, mid, lo = ranks
    # Connectedness: smallest span of the distinct ranks, with ace also low.
    rs = set(ranks)
    spans = [max(rs) - min(rs)]
    if 12 in rs:
        alt = {(-1 if r == 12 else r) for r in rs}
        spans.append(max(alt) - min(alt))
    span = min(spans) if distinct == 3 else 12
    return np.array(
        [
            hi / 12.0,
            mid / 12.0,
            lo / 12.0,
            1.0 if distinct == 2 else 0.0,  # paired
            1.0 if distinct == 1 else 0.0,  # trips
            {3: 0.0, 2: 0.5, 1: 1.0}[n_suits],  # rainbow / two-tone / monotone
            max(0.0, 1.0 - span / 8.0),  # connected (0 = far apart)
        ]
    )


# Feature weights: suit pattern and pairing change strategy most.
FEATURE_W = np.array([1.5, 1.0, 0.7, 2.0, 3.0, 1.5, 1.0])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--k", type=int, default=95)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    counts: dict = {}
    for a, b, c in itertools.combinations(range(52), 3):
        form = canonical([(x % 13, x // 13) for x in (a, b, c)])
        counts[form] = counts.get(form, 0) + 1
    forms = sorted(counts, key=spell)
    weights = np.array([counts[f] for f in forms], float)
    X = np.array([features(f) for f in forms]) * FEATURE_W
    assert len(forms) == 1755 and weights.sum() == 22100

    # Greedy weighted k-medoids.
    D = np.sqrt(((X[:, None, :] - X[None, :, :]) ** 2).sum(-1))
    nearest = np.full(len(forms), np.inf)
    picks: list[int] = []
    for _ in range(args.k):
        cost = (np.minimum(nearest[None, :], D) * weights[None, :]).sum(1)
        cost[picks] = np.inf
        j = int(np.argmin(cost))
        picks.append(j)
        nearest = np.minimum(nearest, D[j])
    mean_dist = float((nearest * weights).sum() / weights.sum())

    out = {
        "rule": "canonical = suit relabelling minimizing sorted (rank desc, suit c<d<h<s)",
        "feature_weights": FEATURE_W.tolist(),
        "flops": [
            {"flop": spell(f), "weight": int(counts[f]), "features": [round(v, 4) for v in features(f)]}
            for f in forms
        ],
        "subset": [spell(forms[j]) for j in picks],
        "subset_mean_distance": round(mean_dist, 4),
    }
    Path(args.out).write_text(json.dumps(out, separators=(",", ":")))
    print(f"{len(forms)} canonical flops; subset of {args.k}, mean weighted distance {mean_dist:.3f}")
    print("first 12:", out["subset"][:12])


if __name__ == "__main__":
    main()
