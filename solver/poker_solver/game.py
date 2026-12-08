"""Canonical game definitions for solved spots, and their hashes.

Today every solve is 6-max 100bb with no ante or rake, so a spot id and a
flop name a solve. Once formats vary (ROADMAP §6: table size, stacks, antes,
rake, side games), a solve is named by the whole game it was solved in. Each
library file carries that definition as `game` and its hash as `game_hash`:

  game = {
    "format":    table size, starting stack, blinds, ante, straddle,
    "rake":      rate, cap (bb), no flop no drop,
    "spot":      the pot: id, oop, ip, pot, effective stack,
    "ranges":    sha256 of both players' 169 hand-class weights (every range
                 here is built from class weights; per-combo weights depend
                 on the board, the game doesn't),
    "bet_tree":  the tree solved,
    "side_game": None (squid, 7-2, ... later: per-player win bonuses),
  }

The flop is not part of the game: one game has many flops, and a solve is
keyed by (game_hash, flop). The solver's version is recorded next to the
game (`solver`), not hashed into it: a refactor that changes no results
shouldn't rename every solve.
"""

import hashlib
import json

import numpy as np


def canonical_json(obj) -> str:
    """Stable JSON: sorted keys, no whitespace, floats as Python prints them."""
    return json.dumps(obj, sort_keys=True, separators=(",", ":"))


def ranges_hash(oop: np.ndarray, ip: np.ndarray) -> str:
    """sha256 of both players' 169 class weights, rounded to 4 decimals (the
    precision library files keep)."""
    oop, ip = np.asarray(oop, float), np.asarray(ip, float)
    if oop.shape != (169,) or ip.shape != (169,):
        raise ValueError("ranges_hash takes 169 class weights per player")
    w = np.round(np.concatenate([oop, ip]), 4)
    w[w == 0] = 0.0  # no negative zeros
    return hashlib.sha256(w.astype("<f8").tobytes()).hexdigest()


def game_definition(
    spot: dict,
    preflop_config: dict,
    bet_tree: dict,
    ranges: tuple[np.ndarray, np.ndarray],
    rake_rate: float = 0.0,
    rake_cap: float | None = None,
    side_game: dict | None = None,
) -> dict:
    """The game a (spot, flop) solve belongs to. `preflop_config` is the
    preflop solution's config (positions, blinds, stack); `ranges` are the
    169 class weights per player."""
    tree = {k: v for k, v in bet_tree.items() if not k.startswith("_")}  # drop comments
    return {
        "format": {
            "table_size": len(preflop_config["positions"]),
            "stack": float(preflop_config["stack"]),
            "blinds": {p: float(b) for p, b in preflop_config["blinds"]},
            "ante": float(preflop_config.get("ante", 0.0)),
            "straddle": preflop_config.get("straddle"),
        },
        "rake": {"rate": float(rake_rate), "cap": rake_cap, "no_flop_no_drop": True},
        "spot": {k: spot[k] for k in ("id", "oop", "ip", "pot", "stack")},
        "ranges": ranges_hash(*ranges),
        "bet_tree": tree,
        "side_game": side_game,
    }


def game_hash(game: dict) -> str:
    """First 16 hex digits of sha256 over the canonical JSON."""
    return hashlib.sha256(canonical_json(game).encode()).hexdigest()[:16]
