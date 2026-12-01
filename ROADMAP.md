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
| 4 | Precomputed spot library | started: BTN vs BB single-raised pot on 6 flops, shown at `/postflop` |
| 5 | Product: show the solutions in the app | Study area (Preflop · Flop) redesigned per `docs/design/` |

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
  strategy average restarted at powers of 4). At equal iteration counts it
  gives 8–20% lower exploitability on our turn benchmark and ~14% on the
  flop. Ideas come from that project; no code does (it is AGPL, this repo is
  MIT).
- Validation: brute-force terminal values, a closed-form polarized river
  equilibrium, Rust/Python parity, convergence tests.

Flop speed: about 2% pot after 150 iterations at 5.5–7 s each. The target
("a flop in minutes to under 0.5% pot") is **not met yet**; see the Phase 4
prerequisites. Full measurements: `solver/VERIFICATION.md`.

### Phase 3: 6-max preflop

- `poker_solver/preflop/`: DCFR over 169 hand classes.
- **Tree:** open, 3-bet, squeeze, 4-bet, jam. Every flop is heads-up.
- **Equity:** all-in equity from `equity169`, with exact card removal between
  the two players in each pot.
- **Called pots:** valued by equity realization.
- **Result:** converges in ~2 min with realistic, position-ordered opening
  ranges (numbers in `solver/VERIFICATION.md`).
- **Exported spots:** every heads-up pot that reaches the flop (85; 66
  regular, 19 flagged `rare`) with both ranges, in `preflop_6max.json`.

Known limits:
- The realization factors (by pot type and position) are placeholders.
- Folded players' blockers are ignored.
- No limps, overcalls or cold 4-bets.
- With 3+ players CFR has no Nash guarantee. NashConv is the convergence
  measure.

## Next

### Phase 4: spot library

**Started.** `solver/scripts/build_postflop_library.py` solves spots × flops
natively and writes `public/data/postflop/`. It uses a leaner library tree,
`poker_solver/postflop/library_tree.json`:
- flop 33% / 75%, turn 66%, river 75%;
- one raise per street (3× or all-in).

That is about half the default tree. On K♥7♦2♣, BTN vs BB single-raised pot
(BB 893 combos vs BTN 440), it reached **0.43% pot in 8.3 minutes**, which
meets the original target.

The first batch is BTN vs BB single-raised pot on six flops of different
textures. More spots and flops are a matter of compute time.

**Turn and river: re-solved in the browser.**
- The native solver also builds to WebAssembly (`solver/postflop-rs`, `wasm`
  feature).
- When a street's action closes and the user deals a card, the next street
  is solved as a subgame in a Web Worker, from each player's reach in the
  previous solution.
- Measured on K♥7♦2♣ after bet-call:
  - 4♠ turn: 0.41% pot in under 15 s;
  - A♦ river: 0.38% pot in about 4 s.
- Caveat: re-solving with ranges fixed by the earlier street is the standard
  approach, but it isn't guaranteed to match a full-game solve. Each re-solve
  reports its own exploitability.

**Any flop.**
- Flops are grouped into 1,755 suit-canonical classes, using the same rule in
  Python and TypeScript (tested on all 22,100 flops).
- A class that's solved shows exactly, relabelled into the user's suits.
- Other flops show the nearest solved texture, labelled as an approximation.
- The library's 95-flop subset is chosen by frequency-weighted k-medoids over
  texture features. The BTN vs BB batch started 2026-11-30, at about 13 h on
  one laptop.
- Full coverage (all 1,755 classes for the main ~10 pots) needs rented CPUs.
  Use `--shard i/N`. Running it needs the user's go-ahead on cost.

Remaining prerequisites, in order:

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

- Done: `/preflop` shows the 6-max preflop solution. Pick a position, walk the
  line and see the acting player's range and strategy on the 13×13 grid.
- Practice and Play (heads-up Deep CFR model) were removed on 2026-11-30 to focus
  the product on Study.
- Next, without waiting for Phase 4: a preflop trainer mode graded against
  the solver, then turn and river spots (fast enough to solve already).
- Spot picker (positions, pot type, flop) in `/study`.
- Grade decisions by EV loss against the tabular solution, reusing the
  existing EV-loss grading.
- Retire the Deep CFR network (`/ranges`) once Study covers its use.
