"""Fit per-hand-class equity realization factors from postflop solves.

Usage:
  python scripts/fit_realization.py --spot BTN-r2.5_BB-c --limit 20

The preflop model values a called pot as e*R_a / (e*R_a + (1-e)*R_b), with
one R per position today (game.py). This script measures R per hand class:
for each flop in the spot's library, it solves the spot natively with
per-hand EVs and equities, and for every hand class takes

  R = sum over flops and combos of (realized pot share)
      / sum over flops and combos of (equity vs the opponent's range)

where realized pot share = (EV + pot/2) / pot (the solver's EVs are zero-sum
around owning half the pot). Each flop counts with the frequency of the
flops nearest to it in texture (the same features and distance that picked
the library subset), so the 101 flops stand for all 1,755 flop classes.

Hands the preflop solution folds (e.g. BTN's 76s today) have no EV in a solve
of the real ranges. The solver scores them with a probe: after solving the
real ranges, each in-position hand outside the range best-responds to the
out-of-position player's solved strategy, i.e. what it would win if added to
the range at a tiny weight. That is the limit of the older approach, a
floor weight on every class (--floor, still available), which had CFR play
those hands in the solve: ~1176 in-position combos instead of ~430, about
twice the time per flop.

Each flop's root EVs are cached under solver/runs/realization/<spot>/, so an
interrupted run resumes and refitting needs no new solves.
"""

import argparse
import hashlib
import json
import sys
import time
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "scripts"))

from flop_subset import FEATURE_W, canonical, features, spell  # noqa: E402
from poker_solver.postflop import native  # noqa: E402
from poker_solver.postflop.cards import parse_board  # noqa: E402
from poker_solver.preflop.classes import CLASS_OF_COMBO, NAMES, to_combos  # noqa: E402

PREFLOP = ROOT / "poker_solver/preflop/preflop_6max.json"
LIBRARY_TREE = ROOT / "poker_solver/postflop/library_tree.json"
FLOPS = ROOT.parent / "public/data/postflop"
OUT = ROOT / "poker_solver/preflop/realization_fit.json"
CACHE = ROOT / "runs/realization"

# Classes the roadmap's check names: connectors BTN should open, offsuit
# hands it opens instead.
WATCH = ["76s", "65s", "54s", "87s", "97s", "K6o", "A2o", "A5o", "A9o", "KTs", "AKo", "22"]


def form_of(flop: str):
    return canonical([(c % 13, c // 13) for c in parse_board(flop)])


def flop_weights(solved: list[str]) -> dict[str, float]:
    """Share of all 22,100 flops whose nearest solved flop (by texture) is each one."""
    catalog = json.loads((FLOPS / "flops.json").read_text())["flops"]
    X = np.array([f["features"] for f in catalog]) * FEATURE_W
    S = np.array([features(form_of(f)) for f in solved]) * FEATURE_W
    w = np.array([f["weight"] for f in catalog], float)
    nearest = np.argmin(((X[:, None, :] - S[None, :, :]) ** 2).sum(-1), axis=1)
    share = np.bincount(nearest, weights=w, minlength=len(solved)) / w.sum()
    return dict(zip(solved, share.tolist()))


def solve_root(spot: dict, flop: str, ranges, iters: int, target: float, tree: dict, compress: bool, probe=None) -> dict:
    """Root per-hand EVs and equities. `probe`: in-position weights whose
    hands outside the solved range are scored by best response and appended
    to the in-position lists."""
    t0 = time.time()
    res = native.solve(
        flop, ranges, spot["pot"], spot["stack"], iters, tree,
        report_every=25, target_pct_pot=target, node_details=True, compress=compress,
        probe=None if probe is None else (1, probe),
    )
    root = res["nodes"][0]
    assert root["path"] == "", root["path"]
    hands, ev, eq = res["hands"], root["ev"], root["equity"]
    if probe is not None:
        pr = res["probe"]
        played = set(hands[1])
        extra = [i for i, c in enumerate(pr["hands"]) if c not in played]
        hands = [hands[0], hands[1] + [pr["hands"][i] for i in extra]]
        ev = [ev[0], ev[1] + [pr["ev"][i] for i in extra]]
        eq = [eq[0], eq[1] + [pr["equity"][i] for i in extra]]
    return {
        "flop": flop,
        "iterations": res["iterations"],
        "pct_pot": res["exploitability"][-1]["pct_pot"],
        "seconds": round(time.time() - t0, 1),
        "hands": hands,
        "ev": ev,
        "equity": eq,
    }


def fit(spot: dict, solves: list[dict], weights: dict[str, float]):
    """R[p][class], plus the summed equity mass per class (0 = no data)."""
    pot = spot["pot"]
    share = np.zeros((2, 169))
    eq = np.zeros((2, 169))
    for s in solves:
        W = weights[s["flop"]]
        for p in (0, 1):
            hands = np.array(s["hands"][p])
            ev = np.array(s["ev"][p], dtype=float)
            e = np.array(s["equity"][p], dtype=float)
            ok = np.isfinite(ev) & np.isfinite(e)
            cls = CLASS_OF_COMBO[hands[ok]]
            np.add.at(share[p], cls, W * (ev[ok] + pot / 2) / pot)
            np.add.at(eq[p], cls, W * e[ok])
    with np.errstate(invalid="ignore", divide="ignore"):
        R = np.where(eq > 0, share / eq, np.nan)
    return R, eq


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--spot", default="BTN-r2.5_BB-c")
    ap.add_argument("--limit", type=int, help="only the first N library flops in the subset's pick order")
    ap.add_argument("--iters", type=int, default=300, help="iteration cap per solve")
    # 1%% pot moves per-flop factors by ~0.01 (max ~0.03) vs 0.5%%, far below
    # their flop-to-flop spread (sd 0.2-0.6), for ~half the iterations.
    ap.add_argument("--target", type=float, default=1.0, help="stop at this exploitability, %% pot")
    ap.add_argument("--floor", type=float, default=0.0, help="floor weight on every in-position class, solved in (0: probe instead)")
    # 16-bit storage: the floored tree needs ~14 GB in f32 and pages on a
    # 24 GB machine; 16-bit halves that and runs rainbow flops ~2x faster.
    ap.add_argument("--f32", action="store_true", help="f32 regrets and strategy sums instead of 16-bit")
    ap.add_argument("--out", default=str(OUT))
    ap.add_argument("--preflop", default=str(PREFLOP), help="preflop solution whose ranges to solve (refit iterations)")
    args = ap.parse_args()

    spot = {s["id"]: s for s in json.loads(Path(args.preflop).read_text())["spots"]}[args.spot]
    tree = json.loads(LIBRARY_TREE.read_text())
    solved = sorted(f.stem for f in (FLOPS / args.spot).glob("*.json"))
    if not solved:
        sys.exit(f"no library flops for {args.spot}")
    order = solved
    if args.limit:
        # The subset's pick order spreads its first picks across textures
        # (greedy k-medoids), so a prefix of it is a fair small sample.
        picks = json.loads((FLOPS / "flops.json").read_text())["subset"]
        canon = {spell(form_of(f)): f for f in solved}
        order = [canon[f] for f in picks if f in canon][: args.limit]
    # Every flop class counts toward its nearest flop in `order`.
    weights = flop_weights(order)

    oop = np.array(spot["ranges"]["oop"])
    ip = np.maximum(np.array(spot["ranges"]["ip"]), args.floor)
    ranges = (to_combos(oop), to_combos(ip))
    # Without a floor, every class gets a root EV from the probe.
    probe = None if args.floor > 0 else to_combos(np.ones(169))
    # The cache key covers everything that changes a solve's result.
    # The ranges are hashed so a refit on a new preflop solution re-solves.
    rhash = hashlib.sha1(np.concatenate(ranges).astype(np.float32).tobytes()).hexdigest()[:8]
    method = f"floor{args.floor}" if args.floor > 0 else "probe"
    key = f"{method}_t{args.target}_i{args.iters}_r{rhash}" + ("" if args.f32 else "_c16")
    cache = CACHE / args.spot / key
    cache.mkdir(parents=True, exist_ok=True)

    solves = []
    for i, flop in enumerate(order):
        path = cache / f"{flop}.json"
        if path.exists():
            solves.append(json.loads(path.read_text()))
            continue
        print(f"[{i + 1}/{len(order)}] {flop} (stands for {100 * weights[flop]:.1f}% of flops)", flush=True)
        s = solve_root(spot, flop, ranges, args.iters, args.target, tree, compress=not args.f32, probe=probe)
        path.write_text(json.dumps(s, separators=(",", ":")))
        print(f"  {s['iterations']} it, {s['pct_pot']:.2f}% pot, {s['seconds']} s", flush=True)
        solves.append(s)

    R, eq = fit(spot, solves, weights)
    pre_w = [oop, np.array(spot["ranges"]["ip"])]
    names = [spot["oop"], spot["ip"]]
    out = {
        "spot": args.spot,
        "pot_type": spot["pot_type"],
        "positions": {"oop": spot["oop"], "ip": spot["ip"]},
        "flops": len(solves),
        "floor": args.floor,
        "method": method,
        "target_pct_pot": args.target,
        "classes": NAMES,
        # Range-weighted mean R per side: comparable to game.py's constants.
        "mean": {},
        "R": {},
    }
    for p, side in enumerate(("oop", "ip")):
        r = R[p]
        ok = np.isfinite(r)
        m = float(np.average(r[ok], weights=(pre_w[p] * eq[p])[ok])) if ok.any() else float("nan")
        out["mean"][side] = round(m, 4)
        out["R"][side] = [None if not np.isfinite(x) else round(float(x), 4) for x in r]
        print(f"{names[p]} ({side}): range-weighted mean R {m:.3f}")
        print("  " + "  ".join(f"{c} {r[NAMES.index(c)]:.2f}" for c in WATCH if np.isfinite(r[NAMES.index(c)])))
    Path(args.out).write_text(json.dumps(out, indent=1))
    print(f"wrote {args.out}")


if __name__ == "__main__":
    main()
