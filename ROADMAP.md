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
  - While a street solves, the grid shows the first decision's strategy so
    far, updated every 1.5 s. It costs no extra solver time.
  - A flop solved in the browser is kept there (IndexedDB, the 200 most
    recently used) and loads instantly on later visits, in any suits.
- Deal turns and rivers: each street is re-solved from the previous street's
  reach.
- The action line keeps the rest of the hand when you go back. Undo removes
  actions.
- Per-hand strategy, EV and equity; range-vs-range equity chart.

### Preflop trainer (`/train`)

- Deals a spot and a hand from the solved preflop tree: spots by how often
  the line comes up (square-rooted, so 3-bet and 4-bet spots still appear),
  hands from the range that reaches the spot, leaning toward mixed or close
  answers. Filters by spot kind and position; keys 1–4 and Space.
- Grades each answer: Best (the solution's most frequent action), In the
  mix (taken at least 15% of the time) or Mistake, plus the bb lost against
  the solution's own play of the hand. The preflop export carries every
  action's EV per hand (`PreflopSolver.action_values`).
- After answering: the hand's action mix and EVs, and the whole range at
  the spot.

### Hand reviewer (`/review`)

- Paste or pick PokerStars hold'em cash histories; they stay in the browser
  (IndexedDB). Each hand is keyed by its hand number, so re-imports and
  overlapping exports never add a hand twice. Tournaments, other games and
  hands without hero cards are skipped with a reason.
- Results graph in bb (total, showdown, non-showdown), bb/100, and a table of
  recent hands with each preflop line.
- Preflop review: each hero decision graded against the solved strategy
  (Best / In the mix / Mistake, bb lost), with a link to that spot in the
  study page (`/study?line=...`). Raises map to the nearest solved size
  ("approx" when >15% off); limps and short-handed tables aren't graded.

### Measured in the browser (M5, 9 threads)

| Spot | Result |
|---|---|
| BTN vs BB SRP, K♦8♥3♣ | 0.40% pot in 66 s |
| SB vs BB SRP, K♥7♦2♣ (widest ranges) | 0.48% pot in 81 s |
| 4-bet pot | under 0.5% pot in ~3 s |
| Turn / river re-solve | seconds |

## Next

In priority order.

### 1. Precompute more of the flop library (needs a go-ahead on cost)

- Every pot × ~100–184 representative flops: about 15,600 solves, ~400
  machine-hours on rented CPUs (a few hundred dollars), ~2 GB of static
  files. All 1,755 flop classes is ~10× that.
- `build_postflop_library.py --shard i/N` already splits a batch across
  machines. Each needs ~12 GB RAM and 10+ cores.
- Turns and rivers stay solved in the browser.

### 2. A better preflop model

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

### 3. Training

- ~~A preflop trainer graded against the solved strategy.~~ Done (`/train`,
  see Built).
- Postflop decisions graded by EV loss against the solution. Browser-solved
  streets already carry per-hand EVs at every node, so the study line can
  grade a chosen action the same way.

### 4. Solution quality in the browser

- **Turn/river re-solves to ~0.1% pot** instead of 0.5%. It costs seconds per
  street, and frequencies of near-indifferent hands become more stable.
- **Turn and river raises in single-raised pots.** This needs less memory per
  river node, e.g. pruning near-zero-weight combos.

### 5. Hand reviewer (requested 2026-12-02)

A tracker for your own hands, in the style of
[PokerTracker](https://www.pokertracker.com/), checked against the solver:

- Done (see Built): idempotent PokerStars import, kept in the browser;
  results graph with showdown / non-showdown lines; preflop decisions graded
  with links into the study page. The open questions were settled with
  defaults that are easy to revisit: PokerStars text first, browser-only.
- Next:
  - Postflop review: open the hand at its flop in the study line (library
    or browser solve) and grade each postflop decision.
  - All-in adjusted EV line on the results graph (needs equity at the
    all-in).
  - More sites' formats (GG, Winamax, ...), one parser each.
  - Only 6-max ~100bb cash hands match the solved game; others are graphed
    but not graded.

### 6. More game formats: 8-max, antes, rake, stack depths (long-term)

Ambitious. Every solved spot is 6-max 100bb today, so a spot and a flop are
enough to name a solve. Once the format varies, a solve is named by the whole
game: table size × positions × stacks (per player, possibly unequal) ×
blinds / ante / straddle × rake (%, cap, no-flop-no-drop) × bet tree × the
preflop solve the ranges came from × side-game terms (§7) × flop × solver
version.

- **Solver:** 8-max preflop (two more seats in every range and pot), antes
  and straddles in the starting pot, unequal stacks (effective stack per
  pot, side pots preflop). The postflop solver already handles rake.
- **The library can't cover every format.** Stacks, antes and rake caps are
  continuous, so precompute common setups (e.g. 100bb 8-max with a BB ante
  and standard rake) and solve the rest on demand, in the browser or on a
  worker, caching each result so the next request loads instantly.
- **Storage:**
  - Strategies stay as immutable files, moved from `public/` to object
    storage (S3/R2) behind a CDN and named by a hash of the canonical game
    definition. A cached on-demand solve is an upload under its hash.
  - An index (Postgres, or SQLite / a manifest until a server is needed)
    with one row per solve: typed columns for table size, positions, stacks,
    ante, rake, flop, exploitability, solver version and file key, plus a
    `jsonb` column for variant terms. It answers "what's the nearest solved
    spot to this setup?", and could later hold accounts and saved solves.
  - Analysis across flops (e.g. BB's check-raise rate by texture): flatten
    to Parquet and query with DuckDB, no server.
  - Smaller files: uint8 frequencies instead of 3-decimal JSON floats, and
    drop the per-file `hands` list (it follows from the ranges and the
    board). With brotli, roughly a tenth of today's ~130 KB per flop.
- **First step, done:** every library file carries a `game` block (format,
  rake, pot, a hash of both players' class ranges, bet tree, side game) and
  `game_hash`; a solve is keyed by `(game_hash, flop)`, and the solver's
  version is recorded next to it (`solver/poker_solver/game.py`). The 101
  existing flops were backfilled after checking that the checked-in ranges
  reproduce each file's solved weights; all share one game.

### 7. Side games: squid, 7-2, nit game (long-term)

Ambitious. Solve for equilibrium when the players in a pot get different
extra amounts for winning it. In a single hand, each game amounts to a
per-player bonus for the winner on top of the chips:

```
u_i = chips_i + w_i · 1[i wins the pot] + b_i(hand) · 1[i wins]
```

- **Nit game:** w_i is the value of escaping the end-of-game payment. It's
  large for a player who hasn't won a pot yet and zero for one who has.
- **Squid, including progressive with multipliers:** w_i is the value of the
  next squid given everyone's squid counts and the multipliers. That needs
  its own model of the whole game (recursion or simulation over squid
  counts) that feeds w_i into each hand solve.
- **7-2:** b_i(hand) is the bounty for winning with 72. Usually it pays
  even when everyone folds, so bluffing with 72 is part of the strategy;
  whether the hand must be shown is a rule option.
- **Not zero-sum.** Bonuses are paid by players outside the hand, so the two
  players' payoffs no longer cancel. CFR is only guaranteed to reach a Nash
  equilibrium in two-player zero-sum games; here it's only guaranteed to
  reach a coarse correlated equilibrium. It usually lands close to Nash in
  practice, but that has to be measured:
  - Report each player's best-response gain separately (the current
    exploitability sums them and assumes zero-sum), and count a solve as
    converged only when both are small.
  - Apply the bonus on every path a player wins: fold wins, showdowns, and
    split pots (a rule decides whether a split counts for a squid).
- **Preflop needs the bonus too.** When any pot is worth extra, players open
  and defend much wider, so flop ranges must come from a preflop solve with
  the same bonuses.
- Needs §6's game definition, since the bonus terms are part of what names a
  solve.

## Known limits

- **Preflop ranks hands by raw equity.** One realization factor per position
  means suited connectors are folded where solvers open them, and weak
  offsuit high cards are opened instead (see Next §2).

- **Cold-calling is nearly absent preflop.** Without overcalls, and with the
  flat caller folded whenever the opener calls a squeeze, flatting is too
  costly. CO/HJ/BTN cold-calls of HJ/CO opens and HJ/CO cold-calls of UTG
  come out at 0 combos, and SB flats the button with ~5. Where cold-calls
  do survive they're leftovers: BTN flats UTG with 58 combos of A9s, KJs,
  ATo, KQo and 22–66, so UTG bets its whole range on JJT. Every
  cold-caller's flop (not the big blind's) therefore uses a labelled
  typical range (`src/lib/gto/practical.ts`).
- **Placeholder realization factors**; folded players' blockers are ignored;
  no limps or cold 4-bets. With 3+ players CFR has no Nash guarantee, so
  NashConv is the convergence measure.
- **Re-solving** later streets from the earlier street's ranges is standard
  practice but isn't guaranteed to match a full-game solve. Each re-solve
  reports its own exploitability.
- **Browser memory:** WebAssembly stops at 4 GB, which sets the richest
  single-raised-pot tree. Without cross-origin isolation the solver runs on
  one thread (~5× slower).
