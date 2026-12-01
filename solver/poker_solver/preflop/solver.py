"""Preflop CFR over the 169 hand classes, vectorized per class.

Chance model:
- Two players who meet in a heads-up terminal are weighted by the exact
  joint deal probability of their classes, P(i, j) = compat[i, j] /
  (1326 * 1225), so card removal between them is exact.
- Players who have folded are treated as independent of the others (their
  class prior is combos/1326, with no card removal). This is the standard
  approximation for multiway preflop; with 2 players the model is exact.

With 3+ players CFR has no Nash guarantee. We report NashConv (sum over
players of best-response gain against the others' average strategies) as
the convergence measure; 0 would be a Nash equilibrium.

Uses DCFR (same parameters as the postflop solver).
"""

import numpy as np

from poker_solver.preflop.classes import PRIOR, equity_table
from poker_solver.preflop.game import Decision, PreflopConfig, Terminal, build_tree, walk

ALPHA, BETA, GAMMA = 1.5, 0.0, 2.0


def _regret_match(r):
    pos = np.maximum(r, 0.0)
    total = pos.sum(axis=0, keepdims=True)
    return np.where(total > 0, pos / np.where(total > 0, total, 1.0), 1.0 / r.shape[0])


class PreflopSolver:
    def __init__(self, cfg: PreflopConfig | None = None):
        self.cfg = cfg or PreflopConfig()
        self.n = len(self.cfg.positions)
        self.root = build_tree(self.cfg)
        self.decisions = [x for x in walk(self.root) if isinstance(x, Decision)]
        self.regret = {id(d): np.zeros((len(d.actions), 169)) for d in self.decisions}
        self.strat_sum = {id(d): np.zeros((len(d.actions), 169)) for d in self.decisions}
        eq, compat = equity_table()
        self.joint = compat / (1326.0 * 1225.0)  # P(i, j)
        self.eq = eq
        self._payoff = {}  # id(terminal) -> (U_opener, U_other) incl. joint prob
        for t in walk(self.root):
            if isinstance(t, Terminal) and t.kind != "fold":
                self._payoff[id(t)] = self._hu_matrices(t)
        self.iterations = 0

    def _hu_matrices(self, t: Terminal):
        """P(i,j) * utility for each of the two players at a heads-up terminal.
        Row index = that player's class."""
        a, b = t.pair
        e = self.eq  # e[i, j]: a's class i vs b's class j
        if t.kind == "allin":
            share_a = e
        else:
            r_ip, r_oop = self.cfg.realization_for(t.pot_type)
            a_ip = self.cfg.in_position(self.cfg.positions[a], self.cfg.positions[b])
            ra, rb = (r_ip, r_oop) if a_ip else (r_oop, r_ip)
            share_a = e * ra / (e * ra + (1 - e) * rb)
        u_a = share_a * t.pot - t.contrib[a]
        u_b = (1 - share_a) * t.pot - t.contrib[b]
        return self.joint * u_a, (self.joint * u_b).T

    # ---------- values ----------

    def _terminal(self, t: Terminal, p, reach):
        mass = [float(reach[q] @ PRIOR) for q in range(self.n)]
        if t.kind == "fold":
            u = (t.pot if t.winner == p else 0.0) - t.contrib[p]
            return PRIOR * u * np.prod([mass[q] for q in range(self.n) if q != p])
        a, b = t.pair
        if p not in t.pair:
            # Weight the heads-up pair by its exact joint mass, the same
            # probability the two players themselves see, so every player
            # agrees on how often this terminal is reached (zero-sum holds).
            joint_mass = float(reach[a] @ self.joint @ reach[b])
            rest = np.prod([mass[r] for r in range(self.n) if r not in (p, a, b)])
            return PRIOR * (-t.contrib[p]) * joint_mass * rest
        q = b if p == a else a
        m = self._payoff[id(t)][0 if p == a else 1]
        rest = np.prod([mass[r] for r in range(self.n) if r not in (p, q)])
        return rest * (m @ reach[q])

    def _cfr(self, node, p, reach, d):
        if isinstance(node, Terminal):
            return self._terminal(node, p, reach)
        a = node.player
        sigma = _regret_match(self.regret[id(node)])
        if a != p:
            out = np.zeros(169)
            for k, child in enumerate(node.children):
                r = list(reach)
                r[a] = reach[a] * sigma[k]
                out += self._cfr(child, p, r, d)
            return out
        vals = np.empty_like(sigma)
        for k, child in enumerate(node.children):
            r = list(reach)
            r[p] = reach[p] * sigma[k]
            vals[k] = self._cfr(child, p, r, d)
        node_v = (sigma * vals).sum(axis=0)
        reg = self.regret[id(node)]
        reg += vals - node_v
        reg *= np.where(reg > 0, d[0], d[1])
        ss = self.strat_sum[id(node)]
        ss *= d[2]
        ss += reach[p] * sigma
        return node_v

    def run(self, iterations: int, callback=None, every: int = 0):
        for _ in range(iterations):
            self.iterations += 1
            t = self.iterations
            d = (t**ALPHA / (t**ALPHA + 1), t**BETA / (t**BETA + 1), (t / (t + 1)) ** GAMMA)
            for p in range(self.n):
                self._cfr(self.root, p, [np.ones(169) for _ in range(self.n)], d)
            if callback and every and t % every == 0:
                callback(t, self)

    def average_strategy(self, node: Decision) -> np.ndarray:
        return _regret_match(self.strat_sum[id(node)])

    def _value(self, node, p, reach, br):
        if isinstance(node, Terminal):
            return self._terminal(node, p, reach)
        a = node.player
        sigma = self.average_strategy(node)
        vals = []
        for k, child in enumerate(node.children):
            r = list(reach)
            if a != p:
                r[a] = reach[a] * sigma[k]
            vals.append(self._value(child, p, r, br))
        vals = np.array(vals)
        if a != p:
            return vals.sum(axis=0)
        return vals.max(axis=0) if br else (sigma * vals).sum(axis=0)

    def values(self, br: bool = False) -> np.ndarray:
        """Each player's expected value (bb/hand) under the average strategy,
        or when that player alone best-responds."""
        ones = [np.ones(169) for _ in range(self.n)]
        return np.array([self._value(self.root, p, ones, br).sum() for p in range(self.n)])

    def nash_conv(self) -> dict:
        v, b = self.values(False), self.values(True)
        gains = b - v
        return {"total": float(gains.sum()), "per_player": gains, "ev": v}

    # ---------- reporting ----------

    def reach_at(self, path_node) -> list[np.ndarray]:
        """Each player's own reach probability per class at a node (product of
        their average-strategy action probabilities along the path)."""
        target = id(path_node)
        found = []

        def go(node, reach):
            if id(node) == target:
                found.append([r.copy() for r in reach])
                return
            if isinstance(node, Decision):
                sigma = self.average_strategy(node)
                for k, child in enumerate(node.children):
                    r = list(reach)
                    r[node.player] = reach[node.player] * sigma[k]
                    go(child, r)

        go(self.root, [np.ones(169) for _ in range(self.n)])
        if not found:
            raise ValueError("node not in tree")
        return found[0]
