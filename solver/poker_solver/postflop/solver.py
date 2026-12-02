"""Range-vs-range postflop solver: Discounted CFR with exact best response.

Every public node stores per-hand vectors, so one traversal updates every
hand in both ranges at once (no sampling). This is the standard design of
postflop study solvers.

Utilities are in big blinds relative to the start of the hand, assuming the
starting pot was split equally: winning gives `pot/2 + opponent's inv`,
losing costs `pot/2 + own inv`. The game is zero-sum.

Card removal (an opponent hand can't share a card with yours) is handled
exactly in O(H) per terminal with inclusion-exclusion over the two hole
cards, rather than an H x H compatibility matrix.

Chance nodes weight each dealt card by 1/(N - 4), where N is the number of
unseen cards before the deal. For any compatible pair of hands, exactly
N - 4 cards can come, so this is the exact deal probability. (A flat 1/N
would scale post-chance values by a different factor than pre-chance fold
values and bias the solution.)
"""

from dataclasses import dataclass

import numpy as np

from poker_solver.postflop.hand_eval import evaluate7
from poker_solver.postflop.cards import COMBOS
from poker_solver.postflop.tree import BetTree, Chance, Decision, Terminal, build_tree

# DCFR (Brown & Sandholm 2019) with the schedule b-inary/postflop-solver
# uses: alpha 1.5, beta 0.5, gamma 3 with the strategy sum restarted at
# powers of 4. On a turn spot this reaches a given exploitability ~10-15%
# sooner than the paper's (1.5, 0, 2).
ALPHA, BETA, GAMMA = 1.5, 0.5, 3.0


def dcfr_discount(t: int) -> tuple[float, float, float]:
    """Discount factors applied at iteration t (1-based) to the accumulated
    values *before* this iteration's update:
    (positive regrets, negative regrets, strategy sum)."""
    prev = t - 1
    pos = prev**ALPHA / (prev**ALPHA + 1)
    k = 1
    while k * 4 <= t:
        k *= 4
    tg = t - k  # restart averaging at t = 1, 4, 16, 64, ...
    return pos, BETA, (tg / (tg + 1)) ** GAMMA


def regret_match(r: np.ndarray) -> np.ndarray:
    """Positive part normalized per hand (column); uniform where all <= 0."""
    pos = np.maximum(r, 0.0)
    total = pos.sum(axis=0, keepdims=True)
    return np.where(total > 0, pos / np.where(total > 0, total, 1.0), 1.0 / r.shape[0])


def _strength(cards) -> int:
    """evaluate7's orderable tuple packed into one int (base-16 digits)."""
    t = evaluate7(list(cards))
    v = t[0]
    for r in t[1:]:
        v = v * 16 + r + 1
    for _ in range(6 - len(t)):
        v *= 16
    return v


@dataclass
class Hands:
    """One player's hands after removing board conflicts."""

    combo: np.ndarray  # index into COMBOS
    c1: np.ndarray
    c2: np.ndarray
    weight: np.ndarray
    has_card: np.ndarray  # (52, H) bool

    @classmethod
    def from_weights(cls, weights: np.ndarray, board) -> "Hands":
        board = set(board)
        idx = [
            i
            for i, (a, b) in enumerate(COMBOS)
            if weights[i] > 0 and a not in board and b not in board
        ]
        combo = np.array(idx, dtype=np.int64)
        c1 = np.array([COMBOS[i][0] for i in idx], dtype=np.int64)
        c2 = np.array([COMBOS[i][1] for i in idx], dtype=np.int64)
        has = np.zeros((52, len(idx)), dtype=bool)
        has[c1, np.arange(len(idx))] = True
        has[c2, np.arange(len(idx))] = True
        return cls(combo, c1, c2, weights[combo].astype(np.float64), has)

    def __len__(self):
        return len(self.combo)


class _Showdown:
    """Per-board, per-traverser precomputation for showdown evaluation."""

    __slots__ = ("order", "lo", "hi", "c1s", "c2s")

    def __init__(self, mine: Hands, opp: Hands, s_mine, s_opp):
        self.order = np.argsort(s_opp, kind="stable")
        sorted_s = s_opp[self.order]
        self.lo = np.searchsorted(sorted_s, s_mine, "left")
        self.hi = np.searchsorted(sorted_s, s_mine, "right")
        self.c1s = opp.c1[self.order]
        self.c2s = opp.c2[self.order]


class PostflopSolver:
    def __init__(
        self,
        board: list[int],
        ranges: tuple[np.ndarray, np.ndarray],
        pot: float,
        stack: float,
        bet_tree: BetTree | None = None,
    ):
        self.board = tuple(board)
        self.pot = pot
        self.stack = stack
        self.bet_tree = bet_tree if bet_tree is not None else BetTree.load()
        self.hands = (
            Hands.from_weights(ranges[0], board),
            Hands.from_weights(ranges[1], board),
        )
        # same[p][i] = index in the opponent's list of the identical combo, or -1.
        self.same = []
        for p in (0, 1):
            pos = {c: j for j, c in enumerate(self.hands[1 - p].combo)}
            self.same.append(
                np.array([pos.get(c, -1) for c in self.hands[p].combo], dtype=np.int64)
            )
        self._norm = (
            self._normalizer() if len(self.hands[0]) and len(self.hands[1]) else 0.0
        )
        if self._norm <= 0:
            raise ValueError(
                "ranges are empty or every pair of hands shares a card; nothing to solve"
            )
        self.root = build_tree(list(board), pot, stack, self.bet_tree)
        self.regret: dict[int, np.ndarray] = {}
        self.strat_sum: dict[int, np.ndarray] = {}
        self._init_storage(self.root)
        self._showdown: dict = {}
        self.iterations = 0

    # ---------- setup ----------

    def _init_storage(self, node):
        if isinstance(node, Decision):
            shape = (len(node.actions), len(self.hands[node.player]))
            self.regret[id(node)] = np.zeros(shape)
            self.strat_sum[id(node)] = np.zeros(shape)
            for c in node.children:
                self._init_storage(c)
        elif isinstance(node, Chance):
            for c in node.children.values():
                self._init_storage(c)

    def _showdown_info(self, board, p) -> _Showdown:
        key = (board, p)
        info = self._showdown.get(key)
        if info is None:
            strengths = []
            for h in self.hands:
                s = np.zeros(len(h), dtype=np.int64)
                bset = set(board)
                for i in range(len(h)):
                    a, b = int(h.c1[i]), int(h.c2[i])
                    if a not in bset and b not in bset:
                        s[i] = _strength((a, b, *board))
                strengths.append(s)
            for q in (0, 1):
                self._showdown[(board, q)] = _Showdown(
                    self.hands[q], self.hands[1 - q], strengths[q], strengths[1 - q]
                )
            info = self._showdown[key]
        return info

    # ---------- terminal values ----------

    def _compat_sum(self, p, r_opp):
        """For each of p's hands, total opponent reach over non-conflicting hands."""
        opp = self.hands[1 - p]
        mine = self.hands[p]
        per_card = np.bincount(opp.c1, r_opp, 52) + np.bincount(opp.c2, r_opp, 52)
        out = r_opp.sum() - per_card[mine.c1] - per_card[mine.c2]
        same = self.same[p]
        has_same = same >= 0
        out[has_same] += r_opp[same[has_same]]
        return out

    def _terminal(self, node: Terminal, p, r_opp):
        o = 1 - p
        if node.kind == "fold":
            payoff = (
                self.pot / 2 + node.inv[o] if node.folder == o else -(self.pot / 2 + node.inv[p])
            )
            return payoff * self._compat_sum(p, r_opp)

        sd = self._showdown_info(node.board, p)
        mine = self.hands[p]
        r_sorted = r_opp[sd.order]
        cum = np.concatenate(([0.0], np.cumsum(r_sorted)))
        total = cum[-1]
        m = np.zeros((52, len(r_sorted)))
        idx = np.arange(len(r_sorted))
        m[sd.c1s, idx] = r_sorted
        m[sd.c2s, idx] += r_sorted
        card_cum = np.zeros((52, len(r_sorted) + 1))
        np.cumsum(m, axis=1, out=card_cum[:, 1:])
        card_tot = card_cum[:, -1]
        lo, hi = sd.lo, sd.hi
        lower = cum[lo] - card_cum[mine.c1, lo] - card_cum[mine.c2, lo]
        higher = (
            (total - cum[hi])
            - (card_tot[mine.c1] - card_cum[mine.c1, hi])
            - (card_tot[mine.c2] - card_cum[mine.c2, hi])
        )
        win = self.pot / 2 + node.inv[0]  # inv[0] == inv[1] at showdown
        return win * (lower - higher)

    # ---------- CFR ----------

    _regret_match = staticmethod(regret_match)

    def _chance_weight(self, node: Chance):
        return 1.0 / (52 - len(node.board) - 4)

    def _chance(self, node: Chance, p, reach, recurse):
        """Sum child values over dealt cards, removing hands that hold the card."""
        out = np.zeros(len(self.hands[p]))
        for card, child in node.children.items():
            r = [np.where(self.hands[q].has_card[card], 0.0, reach[q]) for q in (0, 1)]
            v = recurse(child, r)
            v[self.hands[p].has_card[card]] = 0.0
            out += v
        return out * self._chance_weight(node)

    def _cfr(self, node, p, reach, d):
        if isinstance(node, Terminal):
            return self._terminal(node, p, reach[1 - p])

        if isinstance(node, Chance):
            return self._chance(node, p, reach, lambda c, r: self._cfr(c, p, r, d))

        key = id(node)
        sigma = self._regret_match(self.regret[key])
        a = node.player
        if a == p:
            vals = np.empty_like(sigma)
            for k, child in enumerate(node.children):
                r = list(reach)
                r[p] = reach[p] * sigma[k]
                vals[k] = self._cfr(child, p, r, d)
            node_v = (sigma * vals).sum(axis=0)
            # DCFR: discount the accumulated values, then add this iteration's.
            pos_w, neg_w, strat_w = d
            reg = self.regret[key]
            reg *= np.where(reg > 0, pos_w, neg_w)
            reg += vals - node_v
            ss = self.strat_sum[key]
            ss *= strat_w
            ss += reach[p] * sigma
            return node_v

        out = np.zeros(len(self.hands[p]))
        for k, child in enumerate(node.children):
            r = list(reach)
            r[a] = reach[a] * sigma[k]
            out += self._cfr(child, p, r, d)
        return out

    def run(self, iterations: int, callback=None, every: int = 0):
        for _ in range(iterations):
            self.iterations += 1
            t = self.iterations
            d = dcfr_discount(t)
            for p in (0, 1):
                reach = [self.hands[0].weight.copy(), self.hands[1].weight.copy()]
                self._cfr(self.root, p, reach, d)
            if callback and every and t % every == 0:
                callback(t, self)

    # ---------- strategies and evaluation ----------

    def average_strategy(self, node) -> np.ndarray:
        # strat_sum is non-negative, so regret matching just normalizes it.
        return self._regret_match(self.strat_sum[id(node)])

    def _value(self, node, p, reach, best_response: bool):
        """Counterfactual values for p's hands. Opponent plays the average
        strategy; p plays it too, or best-responds when `best_response`."""
        if isinstance(node, Terminal):
            return self._terminal(node, p, reach[1 - p])
        if isinstance(node, Chance):
            return self._chance(
                node, p, reach, lambda c, r: self._value(c, p, r, best_response)
            )

        sigma = self.average_strategy(node)
        a = node.player
        vals = []
        for k, child in enumerate(node.children):
            r = list(reach)
            if a != p:
                r[a] = reach[a] * sigma[k]
            vals.append(self._value(child, p, r, best_response))
        vals = np.array(vals)
        if a != p:
            return vals.sum(axis=0)
        if best_response:
            return vals.max(axis=0)
        return (sigma * vals).sum(axis=0)

    def _normalizer(self):
        return float(self.hands[0].weight @ self._compat_sum(0, self.hands[1].weight))

    def _expected(self, p, best_response):
        reach = [self.hands[0].weight.copy(), self.hands[1].weight.copy()]
        v = self._value(self.root, p, reach, best_response)
        return float(self.hands[p].weight @ v) / self._norm

    def ev(self) -> tuple[float, float]:
        """Each player's expected value (bb) when both play the average strategy."""
        return self._expected(0, False), self._expected(1, False)

    def exploitability(self) -> dict:
        """Average best-response gain over the two players, in bb and % of pot.
        0 means an exact Nash equilibrium."""
        br0, br1 = self._expected(0, True), self._expected(1, True)
        e = (br0 + br1) / 2
        return {"br": (br0, br1), "bb": e, "pct_pot": 100 * e / self.pot}

    def strategy_at(self, path: str = "") -> dict:
        """Average strategy at the decision node reached by `path` (labels
        separated by spaces; '|' ends a street; a dealt card is given as its
        string, e.g. 'x x | 7h'). Returns {combo_index: {action: prob}}."""
        from poker_solver.postflop.cards import parse_card

        node = self.root
        for tok in path.split():
            if tok == "|":
                continue
            if isinstance(node, Terminal):
                raise ValueError(f"path {path!r} runs past a terminal node")
            if isinstance(node, Chance):
                node = node.children[parse_card(tok)]
            else:
                node = node.children[node.actions.index(tok)]
        if isinstance(node, Chance):
            raise ValueError("path stops at a chance node; add the dealt card")
        sigma = self.average_strategy(node)
        h = self.hands[node.player]
        return {
            "player": node.player,
            "actions": list(node.actions),
            "strategy": {int(h.combo[i]): sigma[:, i] for i in range(len(h))},
        }
