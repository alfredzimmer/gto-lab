"""Preflop CFR over the 169 hand classes, vectorized per class.

Chance model:
- Every terminal names a pair of players (the two in the pot, or the winner
  and the last folder). That pair is weighted by the exact joint deal
  probability of their classes, P(i, j) = compat[i, j] / (1326 * 1225), so
  card removal between them is exact.
- All other players are treated as independent of the pair and of each
  other (class prior combos/1326, no card removal). Their own blockers are
  ignored: folding aces under the gun does not make aces less likely for
  the button. This is the usual approximation for multiway preflop; with
  2 players every terminal's pair is both players and the model is exact.

With 3+ players CFR has no Nash guarantee. We report NashConv (sum over
players of best-response gain against the others' average strategies) as
the convergence measure; 0 would be a Nash equilibrium.

Uses DCFR with the postflop solver's schedule (shared `dcfr_discount`).
"""

import json
from pathlib import Path

import numpy as np

from poker_solver.postflop.solver import dcfr_discount
from poker_solver.postflop.solver import regret_match as _regret_match
from poker_solver.preflop.classes import PRIOR, equity_table
from poker_solver.preflop.game import Decision, PreflopConfig, Terminal, build_tree, walk


def load_class_realization(name: str) -> dict:
    """A fit from scripts/fit_realization.py: {"pot_type", "ip": R[169],
    "oop": R[169], "opener_ip": bool or None, "pair": (opener, caller) or
    None}. `pair` comes from a single-raised spot id like "UTG-r2.5_BB-c".
    Classes the fit has no data for take that side's range-weighted mean."""
    path = Path(name)
    if not path.exists():  # a file in this package
        path = Path(__file__).parent / name
    fit = json.loads(path.read_text())
    out = {"pot_type": fit["pot_type"], "opener_ip": fit.get("opener_ip"), "pair": _pair_of(fit.get("spot", ""))}
    for side in ("ip", "oop"):
        r = np.array([np.nan if x is None else x for x in fit["R"][side]], dtype=float)
        r[~np.isfinite(r)] = fit["mean"][side]
        out[side] = r
    return out


def _pair_of(spot_id: str) -> tuple[str, str] | None:
    """(opener, caller) of a single-raised spot id ("UTG-r2.5_BB-c")."""
    parts = spot_id.split("_")
    if len(parts) != 2 or "-r" not in parts[0] or not parts[1].endswith("-c"):
        return None
    return parts[0].split("-r")[0], parts[1][:-2]


class PreflopSolver:
    def __init__(self, cfg: PreflopConfig | None = None):
        self.cfg = cfg or PreflopConfig()
        self.n = len(self.cfg.positions)
        self.root = build_tree(self.cfg)
        self.decisions = [x for x in walk(self.root) if isinstance(x, Decision)]
        self.regret = {id(d): np.zeros((len(d.actions), 169)) for d in self.decisions}
        self.strat_sum = {id(d): np.zeros((len(d.actions), 169)) for d in self.decisions}
        names = self.cfg.class_realization
        if isinstance(names, str):
            names = (names,)
        self.fitted = [load_class_realization(n) for n in names or ()]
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
            a_ip = self.cfg.in_position(self.cfg.positions[a], self.cfg.positions[b])
            # A single-raised pot's pair is (opener, caller).
            srp = t.pot_type == "srp"
            pair = (self.cfg.positions[a], self.cfg.positions[b]) if srp else None
            r_ip, r_oop = self.realization(t.pot_type, opener_ip=a_ip if srp else None, pair=pair)
            ra, rb = (r_ip, r_oop) if a_ip else (r_oop, r_ip)
            # Rows are a's class, columns b's.
            ra = np.broadcast_to(ra, (169,))[:, None]
            rb = np.broadcast_to(rb, (169,))[None, :]
            share_a = e * ra / (e * ra + (1 - e) * rb)
        u_a = share_a * t.pot - t.contrib[a]
        u_b = (1 - share_a) * t.pot - t.contrib[b]
        return self.joint * u_a, (self.joint * u_b).T

    def realization(self, pot_type: str, opener_ip: bool | None = None, pair: tuple[str, str] | None = None):
        """(R in position, R out of position) for a called pot: constants,
        or per-class arrays from a fit. `opener_ip` (single-raised pots):
        whether the opener is in position, to pick the fit made for that
        role; `pair` (opener, caller) prefers a fit made for exactly that
        pot. With fits but none for the role, the constants."""
        r_ip, r_oop = self.cfg.realization_for(pot_type)
        fits = self.fitted
        if opener_ip is not None:
            # A fit for this exact pot, then for this role, then fits
            # without a role.
            exact = [f for f in fits if pair is not None and f["pair"] == pair]
            role = [f for f in fits if f["opener_ip"] == opener_ip and f not in exact]
            fits = exact + role + [f for f in fits if f["opener_ip"] is None]
        if not fits:
            return r_ip, r_oop
        fit = fits[0]
        base_ip, base_oop = self.cfg.realization_for(fit["pot_type"])
        return fit["ip"] * (r_ip / base_ip), fit["oop"] * (r_oop / base_oop)

    # ---------- values ----------

    def _terminal(self, t: Terminal, p, reach, unit: bool = False):
        """p's counterfactual value per class at terminal t. `unit`: every
        payoff is 1, which gives the counterfactual reach (see
        action_values)."""
        mass = [float(reach[q] @ PRIOR) for q in range(self.n)]
        a, b = t.pair
        if t.kind == "fold":
            u = 1.0 if unit else (t.pot if t.winner == p else 0.0) - t.contrib[p]
            if p in t.pair:
                q = b if p == a else a
                rest = np.prod([mass[r] for r in range(self.n) if r not in (p, q)])
                return u * rest * (self.joint @ reach[q])
            joint_mass = float(reach[a] @ self.joint @ reach[b])
            rest = np.prod([mass[r] for r in range(self.n) if r not in (p, a, b)])
            return PRIOR * u * joint_mass * rest
        if p not in t.pair:
            # Weight the heads-up pair by its exact joint mass, the same
            # probability the two players themselves see, so every player
            # agrees on how often this terminal is reached (zero-sum holds).
            joint_mass = float(reach[a] @ self.joint @ reach[b])
            rest = np.prod([mass[r] for r in range(self.n) if r not in (p, a, b)])
            return PRIOR * (1.0 if unit else -t.contrib[p]) * joint_mass * rest
        q = b if p == a else a
        if unit:
            m = self.joint if p == a else self.joint.T
        else:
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
        reg *= np.where(reg > 0, d[0], d[1])
        reg += vals - node_v
        ss = self.strat_sum[id(node)]
        ss *= d[2]
        ss += reach[p] * sigma
        return node_v

    def run(self, iterations: int, callback=None, every: int = 0):
        for _ in range(iterations):
            self.iterations += 1
            t = self.iterations
            d = dcfr_discount(t)
            for p in range(self.n):
                self._cfr(self.root, p, [np.ones(169) for _ in range(self.n)], d)
            if callback and every and t % every == 0:
                callback(t, self)

    def average_strategy(self, node: Decision) -> np.ndarray:
        return _regret_match(self.strat_sum[id(node)])

    def _value(self, node, p, reach, br, unit: bool = False):
        if isinstance(node, Terminal):
            return self._terminal(node, p, reach, unit)
        a = node.player
        sigma = self.average_strategy(node)
        vals = []
        for k, child in enumerate(node.children):
            r = list(reach)
            if a != p:
                r[a] = reach[a] * sigma[k]
            vals.append(self._value(child, p, r, br, unit))
        vals = np.array(vals)
        if a != p:
            return vals.sum(axis=0)
        return vals.max(axis=0) if br else (sigma * vals).sum(axis=0)

    def values(self, br: bool = False) -> np.ndarray:
        """Each player's expected value (bb/hand) under the average strategy,
        or when that player alone best-responds."""
        ones = [np.ones(169) for _ in range(self.n)]
        return np.array([self._value(self.root, p, ones, br).sum() for p in range(self.n)])

    def action_values(self, node: Decision, reach: list[np.ndarray]) -> np.ndarray:
        """EV (bb, net for the hand, blinds included) of each action at
        `node` per class of the acting player: opponents play the average
        strategy afterwards, and the actor plays its best response. A class
        that never takes an action has no average strategy after it (it is
        uniform there), so following it would score, e.g., a folded hand's
        open as if it then 4-bet a third of the time; for classes that do
        take the action, the best response and the average strategy agree.
        `reach`: every player's own reach at the node (see reaches).
        Counterfactual values divided by the class's counterfactual reach;
        nan where the class never meets this node (e.g. opponents' ranges
        block it entirely)."""
        p = node.player
        cf = np.array([self._value(child, p, reach, True) for child in node.children])
        norm = self._value(node, p, reach, False, unit=True)
        with np.errstate(invalid="ignore", divide="ignore"):
            return np.where(norm > 1e-15, cf / norm, np.nan)

    def nash_conv(self) -> dict:
        v, b = self.values(False), self.values(True)
        gains = b - v
        return {"total": float(gains.sum()), "per_player": gains, "ev": v}

    # ---------- reporting ----------

    def reaches(self) -> dict[int, list[np.ndarray]]:
        """For every node (keyed by id), each player's own reach probability
        per class: the product of their average-strategy action
        probabilities along the path. One top-down pass."""
        out: dict[int, list[np.ndarray]] = {}

        def go(node, reach):
            out[id(node)] = reach
            if isinstance(node, Decision):
                sigma = self.average_strategy(node)
                for k, child in enumerate(node.children):
                    r = list(reach)
                    r[node.player] = reach[node.player] * sigma[k]
                    go(child, r)

        go(self.root, [np.ones(169) for _ in range(self.n)])
        return out
