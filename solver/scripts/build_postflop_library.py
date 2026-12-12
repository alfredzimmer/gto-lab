"""Solve postflop spots on a set of flops and write them for the web app.

Usage:
  python scripts/build_postflop_library.py --spots BTN-r2.5_BB-c \
      --flops Kh7d2c Ah9s4d --iters 150

For each (spot, flop) it runs the native solver on the spot's preflop ranges
and writes public/data/postflop/<spot>/<flop>.json with every flop decision:
per-hand strategies (3 decimals) with both players' per-hand EVs and
equities at each decision, each player's starting weights, the
measured exploitability, and the game it was solved in (`game`, `game_hash`:
see poker_solver/game.py) with the solver version. Files are written as each solve finishes, and an
index.json lists everything available. Existing files are skipped unless
--force.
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

from poker_solver.game import game_definition, game_hash  # noqa: E402
from poker_solver.postflop import native  # noqa: E402
from poker_solver.postflop.cards import COMBOS, card_str, parse_board  # noqa: E402
from poker_solver.preflop.classes import to_combos  # noqa: E402

sys.path.insert(0, str(ROOT / "scripts"))
from flop_subset import canonical, spell  # noqa: E402


def canon_name(flop: str) -> str:
    """Canonical spelling (suit relabelling), shared with src/lib/gto/flops.ts."""
    return spell(canonical([(c % 13, c // 13) for c in parse_board(flop)]))

PREFLOP = ROOT / "poker_solver/preflop/preflop_6max.json"
LIBRARY_TREE = ROOT / "poker_solver/postflop/library_tree.json"
OUT = ROOT.parent / "public/data/postflop"


def _r(x, nd=3):
    return [round(float(v), nd) for v in x]


def _rn(x, nd=3):
    """As _r, keeping nulls (hands that can't be at a node)."""
    return [None if v is None else round(float(v), nd) for v in x]


def _entry(d: dict) -> dict:
    return {
        "spot": d["spot"]["id"],
        "flop": d["flop"],
        "matchup": d["spot"]["matchup"],
        "pct_pot": d["exploitability_pct_pot"],
        **({"game_hash": d["game_hash"]} if "game_hash" in d else {}),
    }


def write_index(new: dict | None = None):
    """Rebuild index.json. Reuses the existing index for files it already
    lists (no re-parsing of every solution); only files it doesn't know are
    read. `new` is the solution just written, added without re-reading."""
    path = OUT / "index.json"
    known = {}
    if path.exists():
        known = {(e["spot"], e["flop"]): e for e in json.loads(path.read_text())}
    if new is not None:
        known[(new["spot"]["id"], new["flop"])] = _entry(new)
    entries = []
    for f in sorted(OUT.glob("*/*.json")):
        key = (f.parent.name, f.stem)
        entries.append(known.get(key) or _entry(json.loads(f.read_text())))
    path.write_text(json.dumps(entries, separators=(",", ":")))


def solver_info() -> dict:
    """The native solver's crate version and a hash of its sources: which
    code produced a solve (kept next to the game, not hashed into it)."""
    crate = native.CRATE
    version = next(
        (ln.split('"')[1] for ln in (crate / "Cargo.toml").read_text().splitlines() if ln.startswith("version")),
        None,
    )
    h = hashlib.sha256()
    for f in sorted((crate / "src").rglob("*.rs")):
        h.update(f.read_bytes())
    return {"name": "postflop-rs", "version": version, "source": h.hexdigest()[:12]}


def solve(spot: dict, flop: str, iters: int, tree: dict, preflop_config: dict, compress: bool = False) -> dict:
    ranges = (
        to_combos(np.array(spot["ranges"]["oop"])),
        to_combos(np.array(spot["ranges"]["ip"])),
    )
    t0 = time.time()
    res = native.solve(
        flop, ranges, spot["pot"], spot["stack"], iters, tree,
        report_every=max(iters // 6, 1), verbose=True, compress=compress,
        node_details=True,
    )
    last = res["exploitability"][-1]
    hands = [[f"{card_str(COMBOS[c][0])}{card_str(COMBOS[c][1])}" for c in hs] for hs in res["hands"]]
    weights = [_r([ranges[p][c] for c in res["hands"][p]], 4) for p in (0, 1)]
    game = game_definition(spot, preflop_config, tree, (spot["ranges"]["oop"], spot["ranges"]["ip"]))
    return {
        "game": game,
        "game_hash": game_hash(game),
        "solver": solver_info(),
        "spot": {k: spot[k] for k in ("id", "matchup", "pot_type", "oop", "ip", "pot", "stack")},
        "flop": flop,
        "bet_tree": tree,
        "iterations": res["iterations"],
        "seconds": round(time.time() - t0, 1),
        "exploitability_pct_pot": round(last["pct_pot"], 3),
        "ev": _r(res["ev"]),
        "hands": hands,  # per player, two cards in deck order, e.g. "3c4c"
        "weights": weights,  # starting range weight per hand
        "nodes": [
            {
                "path": n["path"],
                "player": n["player"],
                "actions": n["actions"],
                "strategy": [_r(row) for row in n["strategy"]],
                # per-hand EV (bb, the solver's zero-sum convention) and
                # equity per player, as browser solves give them
                "ev": [_rn(row, 2) for row in n["ev"]],
                "equity": [_rn(row, 3) for row in n["equity"]],
            }
            for n in res["nodes"]
        ],
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--spots", nargs="+", required=True)
    ap.add_argument("--flops", nargs="+", help="flops to solve")
    ap.add_argument(
        "--subset",
        type=int,
        help="solve the first N flops of the representative subset in public/data/postflop/flops.json",
    )
    ap.add_argument("--iters", type=int, default=150)
    ap.add_argument("--force", action="store_true")
    ap.add_argument(
        "--shard",
        default="0/1",
        help="i/N: solve only every N-th flop starting at i, so N machines can split one batch",
    )
    ap.add_argument("--tree", default=str(LIBRARY_TREE), help="bet tree JSON")
    ap.add_argument(
        "--compress", action="store_true", help="16-bit solver storage: half the memory, for larger trees"
    )
    args = ap.parse_args()

    if not args.flops and not args.subset:
        ap.error("give --flops or --subset")
    flops = list(args.flops or [])
    if args.subset:
        flops += json.loads((OUT / "flops.json").read_text())["subset"][: args.subset]
    try:
        shard_i, shard_n = (int(x) for x in args.shard.split("/"))
    except ValueError:
        ap.error("--shard must look like i/N, e.g. 0/4")
    if not 0 <= shard_i < shard_n:
        ap.error("--shard must be i/N with 0 <= i < N")
    # De-duplicate by suit class *before* sharding, so two isomorphic flops
    # can't land on different machines and be solved twice.
    unique = list(dict.fromkeys(canon_name(f) for f in flops))
    flops = unique[shard_i::shard_n]
    preflop = json.loads(PREFLOP.read_text())
    spots = {s["id"]: s for s in preflop["spots"]}
    tree = json.loads(Path(args.tree).read_text())
    write_index()  # also repairs a missing or stale index when nothing new is solved
    for sid in args.spots:
        spot = spots[sid]
        # Suit-isomorphic flops share a strategy: skip classes already solved,
        # whatever spelling their file uses.
        existing = {canon_name(f.stem): f for f in (OUT / sid).glob("*.json")}
        for flop in flops:
            canon = canon_name(flop)
            if canon in existing and not args.force:
                print(f"skip {sid} {canon} (class already solved)")
                continue
            # --force overwrites the class's existing file (whatever its
            # spelling) instead of adding a second file for the same class.
            dst = existing.get(canon, OUT / sid / f"{canon}.json")
            existing[canon] = dst
            print(f"== {sid} on {canon}", flush=True)
            data = solve(spot, canon, args.iters, tree, preflop["config"], compress=args.compress)
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_text(json.dumps(data, separators=(",", ":")))
            write_index(data)
            print(
                f"wrote {dst.relative_to(ROOT.parent)}: {data['exploitability_pct_pot']}% pot "
                f"in {data['seconds']}s, {dst.stat().st_size // 1024} KB",
                flush=True,
            )


if __name__ == "__main__":
    main()
