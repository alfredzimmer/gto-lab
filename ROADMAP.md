# Roadmap

_Last updated 2026-12-02. Measured numbers and how they were produced:
[`solver/VERIFICATION.md`](solver/VERIFICATION.md)._

## Direction

GTO Lab is a study tool for 6-max 100bb cash, built the way commercial study
tools are:

1. **Preflop:** solved ranges for every position and line.
2. **Postflop:** every heads-up pot the preflop solution reaches, solved as
   its own game with **exact tabular CFR** on a small, fixed bet tree. Every
   solution reports its exact exploitability.

The site first served one Deep CFR network over heads-up NLHE. Its
exploitability stopped improving with training (LBR 0.7–1.6 bb/hand), LBR gave
no exact figure, and it covered two positions. It was retired on 2026-12-02;
see git history.

## Where it stands

| Area | Status |
|---|---|
| Preflop solver | Done. DCFR over 169 classes, ~2 min. Realization factors are placeholders; no overcalls (see Known limits). |
| Postflop solver | Done. numpy reference + Rust port (parity-tested), suit isomorphism, optional 16-bit storage, node locking, per-hand EV/equity, rake, checkpoints. |
| In-browser solver | Done. Multithreaded WebAssembly; any flop in any pot in ~1–3 min, turns/rivers in seconds. |
| Flop library | 101 flops for BTN vs BB single-raised pot (the 95-flop representative subset + 6). Other pots solve in the browser. |
| Study page | Done. All 85 heads-up pots (15 position pairs × SRP / 3-bet / 4-bet), any flop, preflop to river, spot picker, persistent action line. |
| Tests | Rust, pytest, Jest, Playwright e2e of the study page; all in CI. |

## Built

### Bet trees

- Default tree (`solver/poker_solver/postflop/bet_tree.json`): flop 33% / 75%,
  turn 66%, river 75% / all-in; raises to 3× or all-in; 2 raises per street.
- Library tree (`library_tree.json`): flop 33% / 75%, turn 66%, river 75%; one
  raise per street. About half the default tree.
- Browser trees (`src/lib/gto/trees.ts`): the solver estimates memory and
  takes the richest tree that fits ~1.7 GB. 3-bet and 4-bet pots get the
  library tree. Wide single-raised pots get `FLOP_LEAN`: library flop sizes
  and raise, but no turn or river raises.
- Rule for adding a size: it must measurably lower EV loss or
  exploitability.

### Postflop solver

- Range-vs-range Discounted CFR with exact best response, exact card removal
  and deal weights. DCFR schedule from `b-inary/postflop-solver` (α 1.5, β 0.5,
  γ 3, averages restarted at powers of 4); ideas only, no code (it's AGPL).
- `postflop-rs/`: native (rayon) and WebAssembly builds of the same code.
  - The threaded WASM build runs rayon on Web Workers over shared memory and
    needs the COOP/COEP headers.
  - A chunked, per-thread-caching allocator keeps it fast: 3-bet flop setup
    17.6 s → 0.2 s, 0.35 s/iteration on 9 threads.
- Validation: brute-force terminals, a closed-form river equilibrium,
  Rust/Python parity, reference-solver accuracy tests, convergence tests.

### Preflop solver

- DCFR over 169 hand classes: open, 3-bet, squeeze, 4-bet, jam. Every flop is
  heads-up. Exact card removal between the two players in a pot.
- Called pots are valued by equity realization.
- Exports every heads-up pot that reaches the flop (85) with both ranges.

### Study page (`/study`)

- Walk the preflop line or jump to any pot with the spot picker.
- Deal a flop: Build a flop, Common flops (representative textures,
  precomputed ones marked) or Random.
  - Library flops (and suit relabellings of them) load instantly.
  - Others solve in the browser, with live progress and Stop & show.
  - A flop solved in the browser is kept there (IndexedDB, the 200 most
    recently used) and loads instantly on later visits, in any suits.
- Deal turns and rivers: each street is re-solved from the previous street's
  reach.
- The action line keeps the rest of the hand when you go back. Undo removes
  actions.
- Per-hand strategy, EV and equity; range-vs-range equity chart.

### Measured in the browser (M5, 9 threads)

| Spot | Result |
|---|---|
| BTN vs BB SRP, K♦8♥3♣ | 0.40% pot in 66 s |
| SB vs BB SRP, K♥7♦2♣ (widest ranges) | 0.48% pot in 81 s |
| 4-bet pot | under 0.5% pot in ~3 s |
| Turn / river re-solve | seconds |

## Next

In priority order.

### 1. Make solves feel instant (no compute cost)

- **Show the strategy while solving.** The current iterate is usable after a
  few seconds and sharpens as it converges.

### 2. Precompute more of the flop library (needs a go-ahead on cost)

- Every pot × ~100–184 representative flops: about 15,600 solves, ~400
  machine-hours on rented CPUs (a few hundred dollars), ~2 GB of static
  files. All 1,755 flop classes is ~10× that.
- `build_postflop_library.py --shard i/N` already splits a batch across
  machines. Each needs ~12 GB RAM and 10+ cores.
- Turns and rivers stay solved in the browser.

### 3. A better preflop model

- **Per-hand realization factors, fitted from postflop solves.** Today one
  factor per pot type and position (`game.py`: SRP 1.08 in position, 0.88
  out) scales raw all-in equity, so preflop ranks hands by raw equity alone.
  That favours offsuit high cards over suited connectors. BTN opens 37% and
  folds 87s, 76s, 65s, 54s and 97s, but opens K6o and A2o–A9o. Against BB's
  calling range, K6o has 56.4% equity and 76s 45.4%. Solvers open the
  connectors, because they realize more than their equity (straights,
  flushes, rarely dominated) while weak offsuit hands realize less. Plan:
  1. For each hand class, compute the realized share of the pot from the
     per-hand EVs of the 101 BTN vs BB library flops, weighted by flop
     frequency. This gives one factor per class and position.
  2. In `_hu_matrices`, use `e·R_i / (e·R_i + (1−e)·R_j)` with the class
     factors instead of one constant.
  3. Re-solve preflop and export. Check that 76s and 65s come in and K6o
     drops out.
  4. Iterate. New ranges change the postflop results, so refit until the
     factors settle.

  Only BTN vs BB single-raised pots have solved flops. Other pots need a
  few native solves each, or borrow the BTN vs BB factors by position.
  Every range on the site comes from this preflop solution, so this goes
  first in this section.
- **Overcalls / 3-way pots**, so cold-calling has real value. This needs
  3-way equities. It would retire the typical ranges in
  `src/lib/gto/practical.ts`.

### 4. Training

- A preflop trainer graded against the solved strategy.
- Postflop decisions graded by EV loss against the solution.

### 5. Solution quality in the browser

- **Turn/river re-solves to ~0.1% pot** instead of 0.5%. It costs seconds per
  street, and frequencies of near-indifferent hands become more stable.
- **Turn and river raises in single-raised pots.** This needs less memory per
  river node, e.g. pruning near-zero-weight combos.

### 6. Hand reviewer (requested 2026-12-02)

A tracker for your own hands, in the style of
[PokerTracker](https://www.pokertracker.com/), checked against the solver:

- **Import hand histories idempotently.** Each hand is keyed by its site and
  hand ID, so importing the same file twice, or overlapping exports, never
  duplicates a hand. Start with one site's text format and add parsers per
  site.
- **Results graph.** A line of cumulative winnings (bb) over hands. Like
  PokerTracker, it could also draw all-in-adjusted EV and the showdown and
  non-showdown lines.
- **Review each hand against the solution.** Open an imported hand in the study
  line at its spot and flop, and see each decision's frequency and EV loss
  (this shares the grading with §4).
- **Open questions:**
  - Which sites' formats to import first.
  - Whether hands stay in the browser (IndexedDB, like stored solves) or need
    accounts and a server. Browser-only is private and needs no backend.
  - Only 6-max 100bb cash hands match the solved game. Other formats can be
    graphed but not reviewed.

## Known limits

- **Preflop ranks hands by raw equity.** One realization factor per position
  means suited connectors are folded where solvers open them, and weak
  offsuit high cards are opened instead (see Next §3).

- **Cold-calling is nearly absent preflop.** Without overcalls, and with the
  flat caller folded whenever the opener calls a squeeze, flatting is too
  costly. CO/HJ/BTN cold-calls of HJ/CO opens and HJ/CO cold-calls of UTG
  come out at 0 combos, and SB flats the button with ~5. Those 18 pots'
  flops use labelled typical ranges (`src/lib/gto/practical.ts`). BTN still
  flats UTG with 4.4%.
- **Placeholder realization factors**; folded players' blockers are ignored;
  no limps or cold 4-bets. With 3+ players CFR has no Nash guarantee, so
  NashConv is the convergence measure.
- **Re-solving** later streets from the earlier street's ranges is standard
  practice but isn't guaranteed to match a full-game solve. Each re-solve
  reports its own exploitability.
- **Browser memory:** WebAssembly stops at 4 GB, which sets the richest
  single-raised-pot tree. Without cross-origin isolation the solver runs on
  one thread (~5× slower).
