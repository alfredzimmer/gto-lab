"""Python front end for the native solver in `solver/postflop-rs`.

Build it once with `cargo build --release` in that directory. The native
solver runs the same algorithm as `PostflopSolver` (see
tests/test_postflop_native.py for the parity check) and is what makes
flop-sized trees practical.
"""

import json
import subprocess
import tempfile
from pathlib import Path

import numpy as np

from poker_solver.postflop.tree import DEFAULT_TREE

CRATE = Path(__file__).resolve().parents[2] / "postflop-rs"
BINARY = CRATE / "target" / "release" / "postflop-rs"


def available() -> bool:
    return BINARY.exists()


def _check_fresh():
    """Refuse to run a binary older than its sources (forgot to rebuild)."""
    built = BINARY.stat().st_mtime
    sources = [CRATE / "Cargo.toml", *(CRATE / "src").rglob("*.rs")]
    stale = [str(f.relative_to(CRATE)) for f in sources if f.stat().st_mtime > built]
    if stale:
        raise RuntimeError(
            f"native solver is older than {', '.join(stale)}; run: cd {CRATE} && cargo build --release"
        )


def solve(
    board: str,
    ranges: tuple[np.ndarray | str, np.ndarray | str],
    pot: float,
    stack: float,
    iterations: int,
    bet_tree: dict | None = None,
    report_every: int = 25,
    target_pct_pot: float | None = None,
    verbose: bool = False,
    compress: bool = False,
    isomorphism: bool = True,
    locks: list[dict] | None = None,
    node_details: bool = False,
    rake_rate: float = 0.0,
    rake_cap: float | None = None,
    save_state: str | Path | None = None,
    resume_state: str | Path | None = None,
    probe: tuple[int, np.ndarray | str] | None = None,
    probes: list[tuple[int, np.ndarray | str]] | None = None,
) -> dict:
    """Solve a spot natively. Returns the parsed output JSON: exploitability
    trace, EVs, hand lists and starting-street strategies.

    `compress` stores regrets and strategy sums as 16-bit integers: half the
    memory, slightly noisier early iterations, same convergence.
    `isomorphism` solves each class of suit-isomorphic dealt cards once.
    `locks`: [{"path": "x b5", "strategy": [[1326 weights] per action]}]
    fixes a player's strategy at a starting-street node (combos whose
    weights are all zero stay free).
    `node_details` adds per-hand EV and equity for both players at every
    starting-street node. `rake_rate`/`rake_cap`: rake on the called pot
    (cap None = uncapped).
    `save_state` writes a checkpoint (regrets and strategy sums) when the
    run ends; `resume_state` continues from one of the same game, counting
    iterations on from where it stopped.
    `probe` = (player, range): also score each hand of `range` for that
    player at the root, best-responding to the opponent's solved strategy
    (output["probe"]: player, hands, ev, equity). Hands outside the solved
    range get what they'd win if added at a tiny weight; costs one
    best-response pass, and the solve itself is unchanged. `probes`: more of
    them, at most one per player (output["probes"], in order)."""
    if not available():
        raise FileNotFoundError(f"build the native solver first: cd {CRATE} && cargo build --release")
    _check_fresh()
    spec = {
        "board": board,
        "pot": pot,
        "stack": stack,
        # A range string is parsed by the native solver (same syntax as
        # cards.parse_range, plus dash forms like QQ-99).
        "oop": ranges[0] if isinstance(ranges[0], str) else [float(x) for x in ranges[0]],
        "ip": ranges[1] if isinstance(ranges[1], str) else [float(x) for x in ranges[1]],
        "bet_tree": bet_tree if bet_tree is not None else json.loads(DEFAULT_TREE.read_text()),
        "iterations": iterations,
        "report_every": report_every,
        "target_pct_pot": target_pct_pot,
        "compress": compress,
        "isomorphism": isomorphism,
        "locks": locks or [],
        "node_details": node_details,
        "rake_rate": rake_rate,
        "rake_cap": rake_cap,
    }
    def _probe(player, rng):
        return {"player": player, "range": rng if isinstance(rng, str) else [float(x) for x in rng]}

    if probe is not None:
        spec["probe"] = _probe(*probe)
    if probes:
        spec["probes"] = [_probe(*pr) for pr in probes]
    with tempfile.TemporaryDirectory() as d:
        spec_path, out_path = Path(d) / "spec.json", Path(d) / "out.json"
        spec_path.write_text(json.dumps(spec))
        cmd = [str(BINARY), str(spec_path), str(out_path)]
        if resume_state is not None:
            cmd += ["--resume", str(resume_state)]
        if save_state is not None:
            cmd += ["--save", str(save_state)]
        proc = subprocess.run(cmd, stderr=subprocess.PIPE, text=True)
        if verbose:
            print(proc.stderr, end="")
        if proc.returncode != 0:
            raise RuntimeError(f"postflop-rs failed: {proc.stderr.strip()}")
        return json.loads(out_path.read_text())
