"""Bet-tree config and the public game tree of a postflop subgame.

A subgame starts at the beginning of a street (flop, turn or river) with a
known board, a pot already built by earlier action (assumed split equally
between the players) and an effective stack behind. Player 0 is out of
position (acts first on every street), player 1 is in position.

The public tree holds no private cards: every node is shared by all hands,
and the solver keeps per-hand vectors at each node. Chance nodes deal one
card per child, so the board is known at every node below them.

Amounts are in big blinds. `inv` is what each player has put in during the
subgame (not counting the starting pot).
"""

import json
from dataclasses import dataclass, field
from pathlib import Path

from poker_solver.postflop.cards import card_str

STREET_NAMES = {3: "flop", 4: "turn", 5: "river"}
DEFAULT_TREE = Path(__file__).with_name("bet_tree.json")
EPS = 1e-9


@dataclass(frozen=True)
class StreetSizes:
    bets: tuple[float, ...]
    raises: tuple[float, ...]
    bet_all_in: bool
    # Offer all-in as a raise alongside the sized raises (a sized raise that
    # reaches the stack is all-in either way). With no sized raises and this
    # False, the street has no raises at all.
    raise_all_in: bool = True


@dataclass(frozen=True)
class BetTree:
    streets: dict  # street name -> StreetSizes
    max_raises: int

    @classmethod
    def load(cls, path: str | Path = DEFAULT_TREE) -> "BetTree":
        return cls.from_dict(json.loads(Path(path).read_text()))

    @classmethod
    def from_dict(cls, d: dict) -> "BetTree":
        streets = {
            name: StreetSizes(
                tuple(s["bets"]),
                tuple(s["raises"]),
                bool(s.get("bet_all_in", False)),
                bool(s.get("raise_all_in", True)),
            )
            for name, s in d["streets"].items()
        }
        return cls(streets, int(d["max_raises"]))


@dataclass
class Terminal:
    kind: str  # "fold" or "showdown"
    inv: tuple[float, float]
    board: tuple[int, ...]
    folder: int = -1


@dataclass
class Chance:
    board: tuple[int, ...]
    children: dict = field(default_factory=dict)  # card -> node


@dataclass
class Decision:
    player: int
    board: tuple[int, ...]
    actions: list[str]
    children: list
    path: str  # action history, e.g. "x b2 c | 7h x" (dealt cards included)


@dataclass
class _State:
    board: tuple[int, ...]
    inv: list[float]
    street_inv: list[float]
    to_act: int
    n_bets: int
    checked: bool
    path: str


def build_tree(board: list[int], pot: float, stack: float, bet_tree: BetTree):
    """Build the full public tree for a subgame starting on `board`."""
    s = _State(tuple(board), [0.0, 0.0], [0.0, 0.0], 0, 0, False, "")
    return _decision(s, pot, stack, bet_tree)


def _fmt(x: float) -> str:
    return f"{x:.2f}".rstrip("0").rstrip(".")


def _actions(s: _State, pot: float, stack: float, bt: BetTree):
    """Legal (label, amount_added) pairs for the player to act."""
    p, o = s.to_act, 1 - s.to_act
    sizes = bt.streets[STREET_NAMES[len(s.board)]]
    remaining = stack - s.inv[p]
    facing = s.street_inv[o] - s.street_inv[p]
    out: list[tuple[str, float]] = []
    amounts: list[float] = []

    def add_aggressive(add: float):
        add = min(add, remaining)
        if add <= facing + EPS or any(abs(add - a) < 1e-6 for a in amounts):
            return
        amounts.append(add)
        to = s.street_inv[p] + add
        label = "a" + _fmt(to) if add >= remaining - EPS else ("b" if facing <= EPS else "r") + _fmt(to)
        out.append((label, add))

    if facing <= EPS:
        out.append(("x", 0.0))
        cur_pot = pot + s.inv[0] + s.inv[1]
        for f in sizes.bets:
            add_aggressive(max(f * cur_pot, 1.0))
        if sizes.bet_all_in:
            add_aggressive(remaining)
    else:
        out.append(("f", 0.0))
        out.append(("c", min(facing, remaining)))
        # Stacks are equal, so an all-in opponent leaves remaining == facing.
        if remaining > facing + EPS and s.n_bets <= bt.max_raises:
            for m in sizes.raises:
                add_aggressive(m * s.street_inv[o] - s.street_inv[p])
            if sizes.raise_all_in:
                add_aggressive(remaining)
    return out


def _decision(s: _State, pot: float, stack: float, bt: BetTree):
    acts = _actions(s, pot, stack, bt)
    node = Decision(s.to_act, s.board, [a for a, _ in acts], [], s.path)
    for label, add in acts:
        node.children.append(_apply(s, label, add, pot, stack, bt))
    return node


def _apply(s: _State, label: str, add: float, pot: float, stack: float, bt: BetTree):
    p, o = s.to_act, 1 - s.to_act
    inv, street_inv = list(s.inv), list(s.street_inv)
    path = (s.path + " " + label).strip()

    if label == "f":
        return Terminal("fold", (inv[0], inv[1]), s.board, folder=p)

    inv[p] += add
    street_inv[p] += add

    street_over = (label == "x" and s.checked) or label == "c"
    if not street_over:
        aggressive = label not in ("x",)
        return _decision(
            _State(
                s.board,
                inv,
                street_inv,
                o,
                s.n_bets + (1 if aggressive else 0),
                s.checked or label == "x",
                path,
            ),
            pot,
            stack,
            bt,
        )
    return _next_street(s.board, inv, pot, stack, bt, path + " |")


def _next_street(board, inv, pot, stack, bt, path):
    if len(board) == 5:
        return Terminal("showdown", (inv[0], inv[1]), board)
    all_in = max(inv) >= stack - EPS
    node = Chance(board)
    for card in range(52):
        if card in board:
            continue
        nb = board + (card,)
        cpath = f"{path} {card_str(card)}"
        if all_in:
            node.children[card] = _next_street(nb, inv, pot, stack, bt, cpath + " |")
        else:
            node.children[card] = _decision(
                _State(nb, list(inv), [0.0, 0.0], 0, 0, False, cpath), pot, stack, bt
            )
    return node


def count_nodes(node) -> dict:
    counts = {"decision": 0, "chance": 0, "terminal": 0}

    def walk(n):
        if isinstance(n, Terminal):
            counts["terminal"] += 1
        elif isinstance(n, Chance):
            counts["chance"] += 1
            for c in n.children.values():
                walk(c)
        else:
            counts["decision"] += 1
            for c in n.children:
                walk(c)

    walk(node)
    return counts
