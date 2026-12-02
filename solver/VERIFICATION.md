# Solver Verification

The checked-in record of correctness and exploitability evidence. Every number
here is reproducible from the command or test named next to it. Update this
file when a solver changes.

## How to reproduce

```sh
cd solver
cargo build --release --manifest-path postflop-rs/Cargo.toml   # native solver
.venv/bin/python -m pytest -v          # all solver tests (native ones need the build)
.venv/bin/python scripts/solve_spot.py ...      # postflop convergence trace
.venv/bin/python scripts/solve_preflop.py ...   # preflop NashConv trace
cd ..
pnpm test                              # app unit tests, incl. the WASM solver
pnpm build && pnpm test:e2e            # study page end to end (Playwright)
```

Test status (2026-12-02): `solver/tests/` 62 passed, frontend `pnpm test` 39
passed, `pnpm test:e2e` 8 passed.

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

## Exact-equilibrium games (CFR machinery)

Computed with `TabularCFR` and exact `exploitability()`:

| Game | Method | Iterations | Result |
|---|---|---|---|
| Kuhn | Tabular CFR | 20,000 | game value −0.05646 (closed form −1/18 = −0.05556); exploitability 0.00322 |
| Leduc | Tabular CFR | 1,000 | exploitability 0.05378 |

The earlier heads-up model (Deep CFR, served via ONNX, checked only with LBR)
was retired on 2026-12-02. Its measurements and the reasons the project moved
to tabular solving are in this file's history before that date.

## CI

`.github/workflows/test.yml`:
- **Solver job:** builds the native postflop solver, then runs
  `solver/tests/`.
- **Frontend job:** lint, typecheck, `pnpm test`, `next build`, then the
  Playwright e2e suite against the production build.

## Known gaps

- **Postflop:** a full flop library for every pot needs rented compute; the
  browser solves the rest (see Speed and "In the browser").
- **Preflop:** the realization factors are placeholders, folded players'
  blockers are ignored, and limps, overcalls and cold 4-bets are not
  modelled. Without overcalls cold-calling almost vanishes; those pots use
  labelled typical ranges (`src/lib/gto/practical.ts`).
