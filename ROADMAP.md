# Roadmap

_Last updated 2026-12-02. Measured numbers and how they were produced:
[`solver/VERIFICATION.md`](solver/VERIFICATION.md)._

## Direction

The site first served one Deep CFR network over heads-up 100bb NLHE. More
training stopped lowering its exploitability (LBR 0.7–1.6 bb/hand, limited by
the network's approximation error), LBR gave no exact figure, and it covered
only two positions. It was retired on 2026-12-02 (removed with its ONNX
runtime; see git history).

The design now is the one commercial study tools use:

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
| 4 | Precomputed spot library | started: BTN vs BB single-raised pot on 6 flops; every other flop is solved in the browser |
| 5 | Product: show the solutions in the app | Study covers every heads-up pot (85) and any flop, preflop to river |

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
- **Cold-calling is nearly absent.** With no overcalls, and the flat caller
  folded whenever the opener calls a squeeze, flatting is too costly: CO/HJ/BTN
  cold-calls of HJ/CO opens and HJ/CO cold-calls of UTG come out at 0 combos,
  and SB flats the button with ~5 (BTN still flats UTG 4.4%). Those 18 pots'
  flops use labelled typical ranges (`src/lib/gto/practical.ts`). The fix is
  a preflop tree with overcalls or 3-way pots, which needs 3-way equities.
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

**Any flop in any pot, solved in the browser (2026-12-01).**
- All 85 heads-up pots (15 position pairs × SRP / 3-bet / 4-bet) take any
  flop. The flop is solved in a Web Worker on a multithreaded WASM build
  (rayon over shared memory; needs the COOP/COEP headers).
- Memory sets the tree. The worker estimates storage and takes the richest
  tree in `src/lib/gto/trees.ts` that fits ~1.7 GB, using 16-bit regrets and
  strategy sums. 3-bet and 4-bet pots get the library tree. Wide
  single-raised pots get `FLOP_LEAN`: flop sizes and raise as the library,
  but no turn or river raises.
- Typical solve: 1–3 minutes to 0.5% pot on an M5 (numbers in
  `solver/VERIFICATION.md`). Users can stop early and see the solution so far.
- Library flops still load instantly and exactly. The nearest-texture
  approximation below is no longer used by the UI.

**Any flop (library approximation, superseded).**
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
- ~~Spot picker (positions, pot type, flop) in `/study`.~~ Done.
- Richer browser trees for single-raised pots (turn raises): needs less memory per
  river node, e.g. turn/river suit isomorphism or pruning near-zero-weight combos.
- Grade decisions by EV loss against the tabular solution, reusing the
  existing EV-loss grading.
- ~~Retire the Deep CFR network (`/ranges`).~~ Done 2026-12-02: removed with
  ONNX, torch and the training/LBR code.
