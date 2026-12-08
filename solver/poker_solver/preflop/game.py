"""Preflop game tree for N-max (default 6-max) with a small, fixed tree.

Action model (ROADMAP.md Phase 3):
- Unopened: each player in turn folds or opens (raise first in). If all fold
  to the big blind, the big blind wins.
- After an open, each player behind folds, calls or 3-bets. A 3-bet closes
  the action for everyone behind, who fold.
- After a flat call, each player behind may fold or squeeze (no overcalls).
  Facing a squeeze, the opener folds or calls; if the opener calls, the
  flat caller folds, otherwise the flat caller folds or calls. So every pot
  that sees a flop is heads-up, matching the heads-up postflop solver.
- Opener vs 3-bet: fold, call or 4-bet. 3-bettor vs 4-bet: fold, call or
  jam. Opener vs jam: fold or call.
- Limps, overcalls, cold 4-bets and 4-bets over a squeeze are not in the
  tree. This is a deliberate simplification that keeps postflop heads-up.
- If an open is already all-in (short-stack configs), the first call ends the
  hand and players behind are treated as folded, since a third all-in would
  need three-way equities.
- When the opener calls a squeeze, the flat caller folds automatically; that
  fold is not written into the path.

Terminals:
- "fold": one player wins the pot uncontested.
- "allin": heads-up all-in, settled by preflop equity.
- "called": heads-up pot that goes to the flop. Its value is the
  equity-realization model: in-position share = e*R_ip / (e*R_ip + (1-e)*R_oop).
  R is one constant per pot type and position, or per hand class when
  `class_realization` names a fit from postflop solves.
"""

from dataclasses import dataclass, field


@dataclass(frozen=True)
class PreflopConfig:
    positions: tuple[str, ...] = ("UTG", "HJ", "CO", "BTN", "SB", "BB")
    # Postflop acting order, first to act first. Later = in position.
    postflop_order: tuple[str, ...] = ("SB", "BB", "UTG", "HJ", "CO", "BTN")
    blinds: tuple[tuple[str, float], ...] = (("SB", 0.5), ("BB", 1.0))
    stack: float = 100.0
    open_size: float = 2.5
    sb_open_size: float = 3.0
    threebet_ip: float = 3.0  # x the open, when the 3-bettor is in position
    threebet_oop: float = 4.0  # x the open, when out of position
    fourbet: float = 2.3  # x the 3-bet
    # Squeeze = the 3-bet size plus one open per flat caller.
    # Equity realization by pot type: (in position, out of position).
    realization: tuple[tuple[str, float, float], ...] = (
        ("srp", 1.08, 0.88),
        ("3bp", 1.04, 0.94),
        ("4bp", 1.0, 1.0),
    )
    # Per-class factors fitted from postflop solves
    # (scripts/fit_realization.py): a path, or several. A fit made by a
    # recent fit_realization.py records whether the opener was in position
    # ("opener_ip"); single-raised pots then use the fit whose role matches
    # (opener in position, e.g. BTN vs BB; or out of position, e.g. SB vs
    # BB), and the constants when none does. 3-bet and 4-bet pots, and fits
    # without a role, use the first fit by position, its shape scaled by the
    # ratio of their constants to the fitted pot type's. None = constants.
    class_realization: str | tuple[str, ...] | None = None

    def blind(self, pos: str) -> float:
        return dict(self.blinds).get(pos, 0.0)

    def realization_for(self, pot_type: str) -> tuple[float, float]:
        for t, ip, oop in self.realization:
            if t == pot_type:
                return ip, oop
        raise KeyError(pot_type)

    def in_position(self, a: str, b: str) -> bool:
        """Is `a` in position on `b` postflop?"""
        return self.postflop_order.index(a) > self.postflop_order.index(b)


HU_PUSH_FOLD = dict(
    positions=("SB", "BB"),
    postflop_order=("BB", "SB"),
    stack=10.0,
    sb_open_size=10.0,  # SB's only raise is all-in
)


@dataclass
class Terminal:
    kind: str  # "fold" | "allin" | "called"
    contrib: tuple[float, ...]
    path: str
    winner: int = -1  # for "fold"
    # The two players modelled with exact card removal between them. For
    # "allin"/"called" these are the two players in the pot (order carries no
    # meaning); for "fold" the winner and the last player to fold.
    pair: tuple[int, int] = (-1, -1)
    pot_type: str = ""

    @property
    def pot(self) -> float:
        return sum(self.contrib)


@dataclass
class Decision:
    player: int
    actions: list[str]
    children: list = field(default_factory=list)
    path: str = ""


def _fmt(x: float) -> str:
    return f"{x:.2f}".rstrip("0").rstrip(".")


def build_tree(cfg: PreflopConfig) -> Decision:
    pos = cfg.positions
    n = len(pos)
    contrib0 = tuple(cfg.blind(p) for p in pos)

    def label(p: str, a: str) -> str:
        return f"{p}:{a}"

    def join(path: str, item: str) -> str:
        return f"{path} {item}".strip()

    def capped(x: float) -> float:
        return min(x, cfg.stack)

    def tag(size: float) -> str:
        return ("a" if size >= cfg.stack else "r") + _fmt(size)

    def unopened(k: int, path: str):
        if k == n - 1:
            # Folded to the big blind.
            return Terminal("fold", contrib0, path, winner=k, pair=(k, k - 1))
        size = capped(cfg.sb_open_size if pos[k] == "SB" else cfg.open_size)
        node = Decision(k, ["f", tag(size)], path=path)
        node.children.append(unopened(k + 1, join(path, label(pos[k], "f"))))
        c = list(contrib0)
        c[k] = size
        node.children.append(respond(k, size, c, k + 1, join(path, label(pos[k], tag(size)))))
        return node

    def respond(opener: int, size: float, contrib: list, k: int, path: str):
        if k >= n:
            return Terminal("fold", tuple(contrib), path, winner=opener, pair=(opener, n - 1))
        y = k
        all_in = size >= cfg.stack
        ip = cfg.in_position(pos[y], pos[opener])
        tb = capped(size * (cfg.threebet_ip if ip else cfg.threebet_oop))
        acts = ["f", "c"] + ([] if all_in else [tag(tb)])
        node = Decision(y, acts, path=path)
        node.children.append(respond(opener, size, contrib, k + 1, join(path, label(pos[y], "f"))))
        c = list(contrib)
        c[y] = size
        cpath = join(path, label(pos[y], "c"))
        if all_in:
            node.children.append(Terminal("allin", tuple(c), cpath, pair=(opener, y), pot_type="srp"))
        else:
            node.children.append(after_call(opener, y, size, c, y + 1, cpath))
        if not all_in:
            c = list(contrib)
            c[y] = tb
            node.children.append(vs_raise(opener, y, tb, c, 3, join(path, label(pos[y], tag(tb)))))
        return node

    def after_call(opener: int, caller: int, size: float, contrib: list, k: int, path: str):
        """Players behind a flat call: fold or squeeze."""
        if k >= n:
            return Terminal("called", tuple(contrib), path, pair=(opener, caller), pot_type="srp")
        z = k
        ip = cfg.in_position(pos[z], pos[opener])
        sq = capped(size * (cfg.threebet_ip if ip else cfg.threebet_oop) + size)
        node = Decision(z, ["f", tag(sq)], path=path)
        node.children.append(after_call(opener, caller, size, contrib, k + 1, join(path, label(pos[z], "f"))))
        c = list(contrib)
        c[z] = sq
        node.children.append(vs_squeeze(opener, caller, z, sq, c, join(path, label(pos[z], tag(sq)))))
        return node

    def vs_squeeze(opener: int, caller: int, sqz: int, size: float, contrib: list, path: str):
        kind = "allin" if size >= cfg.stack else "called"

        def facing(actor: int, path: str, then):
            node = Decision(actor, ["f", "c"], path=path)
            node.children.append(then(join(path, label(pos[actor], "f"))))
            c = list(contrib)
            c[actor] = size
            node.children.append(
                Terminal(kind, tuple(c), join(path, label(pos[actor], "c")), pair=(actor, sqz), pot_type="3bp")
            )
            return node

        def caller_turn(path):
            return facing(caller, path, lambda p: Terminal("fold", tuple(contrib), p, winner=sqz, pair=(sqz, caller)))

        return facing(opener, path, caller_turn)

    def vs_raise(actor: int, raiser: int, size: float, contrib: list, level: int, path: str):
        """`actor` faces a raise to `size` by `raiser`. level 3 = facing a
        3-bet, 4 = facing a 4-bet, 5 = facing a jam."""
        opener, other = (actor, raiser) if level % 2 == 1 else (raiser, actor)
        all_in = size >= cfg.stack
        nxt = capped(size * cfg.fourbet) if level == 3 else cfg.stack
        acts = ["f", "c"] + ([] if all_in else [tag(nxt)])
        node = Decision(actor, acts, path=path)
        node.children.append(
            Terminal(
                "fold", tuple(contrib), join(path, label(pos[actor], "f")), winner=raiser, pair=(raiser, actor)
            )
        )
        c = list(contrib)
        c[actor] = size
        pot_type = {3: "3bp", 4: "4bp", 5: "4bp"}[level]
        node.children.append(
            Terminal(
                "allin" if all_in else "called",
                tuple(c),
                join(path, label(pos[actor], "c")),
                pair=(opener, other),
                pot_type=pot_type,
            )
        )
        if not all_in:
            c = list(contrib)
            c[actor] = nxt
            node.children.append(
                vs_raise(raiser, actor, nxt, c, level + 1, join(path, label(pos[actor], tag(nxt))))
            )
        return node

    return unopened(0, "")


def walk(node):
    yield node
    if isinstance(node, Decision):
        for c in node.children:
            yield from walk(c)
