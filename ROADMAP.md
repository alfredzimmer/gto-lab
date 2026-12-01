# Roadmap

_Last updated 2026-11-30. Measured numbers and how they were produced:
[`solver/VERIFICATION.md`](solver/VERIFICATION.md)._

## Direction

The site serves one Deep CFR network over all of heads-up 100bb NLHE. On the
v4 run, multi-seed LBR showed that more training stopped lowering
exploitability (0.7–1.6 bb/hand); the limit is the network's approximation
error. The shipped v5 model can only be checked with LBR, which is a lower
bound with no exact figure. It also gives users only two positions to study.

The new design is the one commercial study tools use:

1. **Preflop:** solve ranges for every 6-max position.
2. **Postflop:** solve each spot (position pair × pot type × flop) as its own
   game with **exact tabular CFR**. Every spot gets an exact exploitability
   number.

A small, fixed bet tree is what keeps step 2 tractable.

## Status

| Phase | What | Status |
|---|---|---|
| 0 | Remove the MCP server, `/agents` page and rate limiting | done (#14) |
| 1 | Fixed bet tree as config | done (#15) |
| 2 | Tabular postflop solver: numpy reference + native Rust port | done (#15, #16); flop speed below target |
| 3 | 6-max preflop solver + postflop spot export | done (#17); realization factors are placeholders |
| 4 | Precomputed spot library | next |
| 5 | Spot picker in trainer / range explorer | not started |

## Done

### Phase 1: bet tree

`solver/poker_solver/postflop/bet_tree.json`, read by both postflop solvers.

| Street | Bets | Raises |
|---|---|---|
| Flop | 33%, 75% | to 3× or all-in |
| Turn | 66% | to 3× or all-in |
| River | 75%, all-in | to 3× or all-in |

At most 2 raises per street. Rule for adding a size: it must give a measurable
drop in EV loss or exploitability.

### Phase 2: postflop solver

- `poker_solver/postflop/`: numpy reference. Range-vs-range Discounted CFR,
  exact best response, exact card removal and deal weights.
- `postflop-rs/`: Rust port with the same algorithm. Parity-tested against the
  reference, deterministic, multithreaded over chance nodes.
- DCFR schedule: the one `b-inary/postflop-solver` uses (α 1.5, β 0.5, γ 3,
  strategy average restarted at powers of 4). It converges 10–15% faster than
  the paper's defaults on our turn benchmark. Ideas come from that project;
  no code does (it is AGPL, this repo is MIT).
- Validation: brute-force terminal values, a closed-form polarized river
  equilibrium, Rust/Python parity, convergence tests.

Measured:

| Spot | Result |
|---|---|
| River, narrow ranges | 0.01% pot in 0.4 s (numpy) |
| Turn, 583 vs 460 combos | 0.44% pot after 200 iterations (numpy) |
| Flop, BB 583 vs BTN 460 combos, 1.2M decision nodes (native) | 1.97% pot after 150 iterations, 5.5–7 s/iteration, 11.5–14.7 GB |

The roadmap target was "a flop in minutes to under 0.5% pot". **Not met yet**,
see Phase 4 prerequisites.

### Phase 3: 6-max preflop

- `poker_solver/preflop/`: DCFR over 169 hand classes.
- **Tree:** open, 3-bet, squeeze, 4-bet, jam. Every flop is heads-up.
- **Equity:** all-in equity from `equity169`, with exact card removal between
  the two players in each pot.
- **Called pots:** valued by equity realization.
- **Result:** after 2000 iterations (~2 min), NashConv is 0.00002 bb.

  | | UTG | HJ | CO | BTN | SB |
  |---|---|---|---|---|---|
  | Opens | 16% | 20% | 26% | 37% | 45% |

- **Exported spots:** 66 heads-up postflop spots with both ranges, in
  `preflop_6max.json`.

Known limits:
- The realization factors (by pot type and position) are placeholders.
- Folded players' blockers are ignored.
- No limps, overcalls or cold 4-bets.
- With 3+ players CFR has no Nash guarantee. NashConv is the convergence
  measure.

## Next

### Phase 4: spot library

Prerequisites, in order:

1. **Flop solve speed.** Steps, in expected order of payoff:
   - allocation-free traversal (per-thread scratch buffers);
   - suit isomorphism at chance nodes. Saves ~25% on two-tone flops and more
     on monotone; nothing on rainbow;
   - 16-bit regret and strategy storage, which halves memory;
   - better thread scaling (parallelism stops improving at ~4 threads today).
2. **Fit realization factors** from postflop solves. This needs per-hand EV
   output from the native solver. Re-solve preflop with the fitted factors.

Then:
- **Coverage:** the exported spots × about 100 representative flops.
- **Storage:** precompute offline and store compressed static files. Flop
  and turn strategies are stored. River strategies are either solved on
  demand in a WASM build of the native solver, or stored only for common
  runouts.

### Phase 5: product

- Spot picker (positions, pot type, flop) in `/trainer` and `/ranges`.
- Grade decisions by EV loss against the tabular solution, reusing the
  existing EV-loss grading.
- Keep the Deep CFR network only as the `/play` opponent bot, or retire it.
