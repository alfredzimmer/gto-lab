"""Card strings, the 1326 hole-card combos, and range parsing.

Cards use the same int encoding as `games/hand_eval.py`:
rank = c % 13 (0 = deuce ... 12 = ace), suit = c // 13 in the order c, d, h, s.
"""

import itertools

import numpy as np

RANKS = "23456789TJQKA"
SUITS = "cdhs"

COMBOS: list[tuple[int, int]] = list(itertools.combinations(range(52), 2))
COMBO_INDEX: dict[tuple[int, int], int] = {c: i for i, c in enumerate(COMBOS)}


def parse_card(s: str) -> int:
    rank, suit = s[0].upper(), s[1].lower()
    return SUITS.index(suit) * 13 + RANKS.index(rank)


def card_str(c: int) -> str:
    return RANKS[c % 13] + SUITS[c // 13]


def parse_board(s: str) -> list[int]:
    s = s.replace(" ", "")
    cards = [parse_card(s[i : i + 2]) for i in range(0, len(s), 2)]
    if len(set(cards)) != len(cards):
        raise ValueError(f"duplicate card in board {s!r}")
    return cards


def combo_index(a: int, b: int) -> int:
    return COMBO_INDEX[(a, b) if a < b else (b, a)]


def _class_combos(token: str) -> list[int]:
    """Combo indices for a hand class like 'AA', 'AKs', 'AKo', 'AK' or a
    specific combo like 'AhKh'."""
    if len(token) == 4:
        return [combo_index(parse_card(token[:2]), parse_card(token[2:]))]
    r1, r2 = RANKS.index(token[0].upper()), RANKS.index(token[1].upper())
    kind = token[2].lower() if len(token) == 3 else ""
    out = []
    for s1 in range(4):
        for s2 in range(4):
            a, b = s1 * 13 + r1, s2 * 13 + r2
            if a == b:
                continue
            if r1 == r2 and s1 >= s2:
                continue  # each pocket pair combo once
            if kind == "s" and s1 != s2:
                continue
            if kind == "o" and s1 == s2:
                continue
            out.append(combo_index(a, b))
    return out


def parse_range(text: str) -> np.ndarray:
    """Weights over the 1326 combos from comma-separated tokens, each an
    optional ':weight' suffix (default 1). Example: 'AA, AKs:0.5, AhKh'."""
    w = np.zeros(len(COMBOS))
    for raw in text.split(","):
        raw = raw.strip()
        if not raw:
            continue
        token, _, weight = raw.partition(":")
        for i in _class_combos(token.strip()):
            w[i] = float(weight) if weight else 1.0
    return w
