# Solver Verification

The checked-in record of correctness and exploitability evidence. Every number
here is reproducible from the command or test named next to it. Update this
file when a solver changes or a new model is shipped.

## How to reproduce

```sh
cd solver
cargo build --release --manifest-path postflop-rs/Cargo.toml   # native solver
.venv/bin/python -m pytest -v          # all solver tests (native ones need the build)
.venv/bin/python scripts/solve_spot.py ...      # postflop convergence trace
.venv/bin/python scripts/solve_preflop.py ...   # preflop NashConv trace
.venv/bin/python scripts/flush_probe.py
# Multi-seed LBR (v4 table: 2000 hands; v5 headline: 1000 hands)
for s in 0 1 2 3 4; do
  .venv/bin/python scripts/lbr_eval.py <ckpt> --hands 2000 --runouts 200 --seed $s
done
cd ..
pnpm test && pnpm run check:onnx      # app + ONNX runtime check
```

Test status (2026-11-30): `solver/tests/` 56 passed (including 6 native parity
tests), frontend `pnpm test` 77 passed.

---

## Postflop solver (`poker_solver/postflop/`, `postflop-rs/`)

Exploitability is the mean of the two players' best-response gains, in bb and
as a % of the starting pot. 0 is an exact Nash equilibrium of the subgame.

### Correctness (`tests/test_postflop.py`)

- **Terminal values:** fold and showdown values, including card removal,
  equal a brute-force O(H²) sum over hand pairs.
- **Closed-form equilibrium:** polarized river. OOP holds nuts or air, IP
  holds a bluff-catcher, with a pot-size bet. The solver converges to:
  - all value hands bet, and bluffs make up ⅓ of the betting range;
  - IP calls ½;
  - OOP EV +2.5 bb;
  - exploitability under 0.2% pot.
- **Zero-sum:** EVs sum to 0 on every solved spot.
- **Input validation:** bad range or board strings, and empty or fully
  blocked ranges, raise clear errors.

### Native port parity (`tests/test_postflop_native.py`)

- **River, 200 iterations:** every node's strategy, both EVs and the
  exploitability match the numpy reference (atol 2e-3, f32 vs f64).
- **Turn and an all-in-runout flop:** match over the first iterations. After
  that, regret matching amplifies f32 rounding on near-indifferent hands, so
  the native solver's convergence is tested separately (turn to ≤ 0.2% pot).
- **Deterministic:** two runs give identical output.
- **Bad input** is rejected with a clear message.

### DCFR schedule

We use the schedule from `b-inary/postflop-solver`:
- α 1.5, β 0.5, γ 3;
- accumulated values are discounted before the iteration's update;
- the strategy average restarts at t = 4^k.

Comparison on Kh9d5c2s with BB 583 combos vs BTN 460 combos, pot 6, stack 97
(numpy):

| Schedule | 50 it. | 100 it. | 200 it. |
|---|---|---|---|
| Paper (α 1.5, β 0, γ 2) | 6.72% | 1.77% | 0.48% |
| b-inary (adopted) | 5.40% | 1.57% | 0.44% |

### Speed

| Spot | Result |
|---|---|
| River, ~150 combos each (numpy) | 0.010% pot after 500 iterations, 0.4 s |
| Turn, ~150 combos each (numpy, paper DCFR schedule, before the switch) | 0.12% pot after 200 iterations, 27 s |
| Flop Kh9d5c, BB 583 vs BTN 460 combos, pot 6, stack 97 (native, 10 threads, Apple Silicon) | 3.55% pot @100, 1.97% @150 iterations (paper schedule: 4.12%, 2.28%); 5.5–7 s/iteration; peak RSS 11.5–14.7 GB |

The flop runs overlapped with other jobs, so the time and memory ranges are
loose. Peak RSS rose from 11.5 GB (10-iteration run) to 14.7 GB (150-iteration
run); the cause hasn't been profiled. The flop tree has 1,196,014 decision nodes under the default bet tree. Single
thread is about 15 s/iteration, and threads stop helping beyond about 4. The
roadmap target (a flop in minutes to < 0.5% pot) is **not met yet**; the planned
fixes are in `ROADMAP.md` (Phase 4 prerequisites).

### In the browser (WASM)

Measured 2026-12-01 on an Apple M5 (10 cores), headless Chrome, threaded
build with 9 pool threads, 16-bit storage, each pot's preflop ranges. Every
browser flop solve stops at 0.5% pot or when the user stops it.

| Spot | Tree picked | Result |
|---|---|---|
| BTN vs BB SRP, K♦8♥3♣ | `FLOP_LEAN` (1.36 GB) | 0.40% pot, 66 s |
| CO vs BB SRP, Q♥Q♣2♣ | `FLOP_LEAN` | 0.38% pot, 102 s* |
| SB vs BB SRP, K♥7♦2♣ (widest ranges) | `FLOP_LEAN` | 0.48% pot, 121 s* |
| BTN vs BB 3-bet pot, 4♥4♠3♥ | library tree | 0.59% pot, ~70 s* |
| UTG vs BB 4-bet pot, 9♠8♠4♦ | library tree | 0.46% pot, 3 s |
| HJ vs SB 3-bet pot, turn K♥ after x-x on A♠8♦3♣ | library tree | 0.28–0.48% pot, seconds |

\* measured before the solver's suit isomorphism and faster terminals
(#28, #30) were merged; expect less now.

What made it fit:

| Change | Effect (measured) |
|---|---|
| `wasm_alloc.rs`: grow memory in 64 MB steps | 3-bet flop setup 17.6 s → 0.2 s |
| `wasm_alloc.rs`: per-thread size-class free lists | without them 8 threads ran slower than 1 (6.0 vs 2.4 s/it, heap-lock contention); with them a 3-bet flop runs 0.35 s/it on 9 threads vs 2.0 s/it on 1 |
| 16-bit storage (`compress`, `store.rs`) | half the memory |
| Per-street raise options (`raise_all_in`, empty `raises`) | BTN vs BB SRP on K♦8♥3♣: library tree 4.46 GB → `FLOP_MID` 2.27 GB → `FLOP_LEAN` 1.36 GB (16-bit) |

`TreeStats.storage_bytes` is a u64: as a 32-bit `usize` in WASM it wrapped
(4.46 GB read as 0.16 GB), and the browser picked a tree that couldn't fit.

---

## Preflop solver (`poker_solver/preflop/`)

### Model

- **Hands:** 169 classes.
- **Tree:** open, 3-bet, squeeze, 4-bet, jam (see `game.py`). Every flop is
  heads-up.
- **Card removal:** exact between a named pair of players per terminal, using
  a 169×169 table of compatible combo pairs. All other players are treated as
  independent, so folded players' blockers are ignored.
- **2 players:** the model is exact.
- **Called pots:** valued by equity realization with placeholder factors.
- **All-in equity:** `postflop-rs` `equity169`, 100k samples per class pair
  (SE ≈ 0.0016), checked in as `equity_169.json`.

### Correctness (`tests/test_preflop.py`)

- **Equity table:**
  - AA vs KK = 0.82;
  - equity[i, j] + equity[j, i] = 1;
  - compatible pair counts (AA vs AA = 6, AKs vs AKs = 12);
  - every combo is compatible with exactly 1225 others.
- **Heads-up 10bb push/fold** (an exact model):
  - NashConv < 0.005 bb;
  - SB shoves 50–66% and BB calls 30–45% (known Nash bands);
  - AA always shoves and calls; 72o never calls.
- **6-max:**
  - opening ranges widen with position, and UTG is in a realistic band;
  - EVs sum to 0.
- **Integration:** the exported BTN-vs-BB single-raised pot feeds the postflop
  solver and solves to < 0.5% pot.

### Result (2000 iterations, ~2 min)

NashConv is 0.00002 bb (sum of all players' best-response gains). With 3+
players CFR has no Nash guarantee, so NashConv is the convergence measure.

| | UTG | HJ | CO | BTN | SB | BB |
|---|---|---|---|---|---|---|
| Open | 15.7% | 19.8% | 25.7% | 37.3% | 45.2% | — |
| EV (bb/hand) | +0.114 | +0.144 | +0.178 | +0.221 | −0.275 | −0.382 |

Two modelling bugs were found and fixed on the way:
- **Flat calls closed the action.** UTG opened 39% and HJ flatted 59%,
  collecting dead blinds with no squeeze risk. Squeezes were added.
- **Inconsistent terminal weights.** Folded players' payoffs used independent
  priors while the heads-up pair used exact joint probabilities. That broke
  zero-sum by 0.017 bb.

---

## Shipped heads-up model (Deep CFR, `public/models/holdem_strategy.onnx`)

### Currently shipped: `holdem_v5` iteration 75

The v5 game adds a 2×-pot overbet to v4's sizes. Selected by 5-seed,
1000-hand LBR (commit `cd98433`):

| Check | Result |
|---|---|
| LBR | −0.22 ± 0.23 bb/hand: the exploiter loses on net |
| Flush probe | PASS (TVD 0.222, suit rotation 0) |
| Limped-flop jam rate | 3.7% |

LBR is a lower bound with a limited exploiter, so a negative score means it
finds no leak. It does not mean the model is unexploitable.

**The v5 and v4 LBR numbers can't be compared.** v4's figures came from an
exploiter with no overbet, while v5's exploiter can overbet. The hand counts
also differ (1000 vs 2000 per seed). LBR noise is large: the seed-to-seed
spread is about ±1 bb/hand at 2000 hands. Only compare checkpoints that were
measured with the same exploiter and seeds, ideally on the same dealt hands.

### Why the project moved to tabular solving

The full v4 run (400 iterations, about 3 h) showed that **exploitability
does not fall with more Deep CFR training**. Multi-seed LBR wandered between
0.7 and 1.6 bb/hand, so the average strategy converges to a fixed point
limited by the network's approximation error. 5 seeds × 2000 hands each:

| Checkpoint | Mean LBR (± SE over 5 seeds) |
|---|---|
| `holdem_v4/ckpt_it50` | +0.93 ± 0.21 |
| `holdem_v4/ckpt_it100` | **+0.67 ± 0.20** (shipped before v5) |
| `holdem_v4/ckpt_it200` | +1.32 ± 0.17 |
| `holdem_v4/ckpt_it300` | +1.56 ± 0.31 |
| `holdem_v4/ckpt_it400` | +0.94 ± 0.17 |
| `holdem_v3/checkpoint` (it240) | +2.26 ± 0.20 |

Single-seed LBR is too noisy to rank checkpoints: the same checkpoint scored
+0.44, +1.44 and +0.62 on three seeds. Always average across seeds.

### Suit canonicalization (flush awareness)

**Problem.** The raw one-hot card encoding gave the network no suit
symmetry. Before the fix, flush draws played almost like same-rank bricks
(TVD 0.03–0.10), and the same nut flush in different suits differed by up
to 0.32 TVD.

**Fix.** `HoldemGame.infoset_features` and its TypeScript twin relabel suits
into a canonical order before encoding. This is the suit isomorphism
symmetry of NLHE.

**Guards:**
- `tests/test_holdem.py`: features are identical under all 24 suit
  permutations, and flush relevance is preserved.
- `src/lib/gto/holdem.test.ts`: the same two properties.
- The parity vectors still match bit for bit.

**Acceptance gate.** `scripts/flush_probe.py` requires flush-sensitivity TVD
≥ 0.15 and suit-rotation TVD = 0. Passing it is necessary but not sufficient;
LBR is the quality check.

---

## Exact-equilibrium games (CFR machinery)

Computed with `TabularCFR` / `DeepCFR` and exact `exploitability()`:

| Game | Method | Iterations | Result |
|---|---|---|---|
| Kuhn | Tabular CFR | 20,000 | game value −0.05646 (closed form −1/18 = −0.05556); exploitability 0.00322 |
| Leduc | Tabular CFR | 1,000 | exploitability 0.05378 |
| Kuhn | Deep CFR (64×2) | 20 × 200 traversals | exploitability 0.05199 |
| Leduc | Deep CFR (128×3) | 20 × 300 traversals | exploitability 0.91662 (small test budget; uniform random ≈ 4.7) |

**Micro Hold'em** (`games/holdem_micro.py`): heads-up 10bb shove/fold on a
fixed board, using the real `evaluate7`. Tabular CFR reaches exploitability
0.000734, against 0.781746 for uniform random.

## ONNX round-trip

- **Python** (`tests/test_export_onnx.py`): PyTorch and ONNX Runtime outputs
  match to 1e-5 on 256 infosets.
- **Runtime check** (`pnpm run check:onnx`): runs the shipped `.onnx` through
  `onnxruntime-node` on 20 real infosets and checks shape, finiteness and
  normalization. This is a plain Node script because Jest's per-file V8
  contexts break `onnxruntime-node`'s typed arrays.

## CI

`.github/workflows/test.yml`:
- **Solver job:** builds the native postflop solver, then runs
  `solver/tests/`.
- **Frontend job:** runs `pnpm test` and `pnpm run check:onnx`.

## Known gaps

- **Shipped model:** exact best response is out of reach for the full
  4-street game. LBR is the only signal, and it is a lower bound.
- **LBR calibration:** `test_lbr.py` checks LBR only against a uniform-random
  policy, never against an exact value. Calibrating it on micro Hold'em would
  first need LBR made generic: `LBRPolicy`/`RangeTracker` are tied to
  `HoldemGame`'s state.
- **Micro Hold'em coverage:** it checks the CFR and best-response code on
  Hold'em's real showdown logic, but with a fixed board and 10bb stacks. It
  does not cover the 100bb, 4-street dynamics.
- **Postflop:** flop solves take too long for a spot library (see Speed).
- **Preflop:** the realization factors are placeholders, folded players'
  blockers are ignored, and limps, overcalls and cold 4-bets are not
  modelled.
